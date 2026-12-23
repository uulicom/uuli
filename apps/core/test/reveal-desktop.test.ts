import assert from 'node:assert/strict';
import { mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('desktop-reveal', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { startRun } = await import('#lib/server/pipeline.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');

test('the packaged app investigates the scan and saves the broader script', async () => {
  const now = new Date();
  const docs = join(process.env.UULI_SCAN_HOME!, 'Documents');
  mkdirSync(docs, { recursive: true });
  const subjects = [
    'Firing the ceramics kiln with another glaze recipe and testing clay tiles for the studio',
    'Rebuilding the bicycle drivetrain and fitting a chain for the touring bike',
    'Planting tomato seedlings in raised garden beds and spreading fresh compost'
  ];
  for (const [n, subject] of subjects.entries()) {
    for (let i = 0; i < 4; i++) {
      const f = join(docs, 'notes-' + n + '-' + i + '.md');
      writeFileSync(f, subject + '. Results for batch number ' + i + ' are ready to review.');
      const d = new Date(+now - (7 * i + 1) * 86400000);
      utimesSync(f, d, d);
      // The scan excludes files born after its cutoff. Linux utimes cannot
      // backdate birth time, and the filesystem clock has sub-ms precision.
      now.setTime(Math.max(+now, Math.ceil(statSync(f).birthtimeMs)));
    }
  }
  useEmbedder(async (texts) =>
    texts.map((t) => {
      const v = Array(384).fill(0);
      v[t.includes('kiln') ? 0 : t.includes('bicycle') ? 1 : 2] = 1;
      return v;
    })
  );
  const mem = await memory();
  const fake = fakeCli(() => ({
    value: {
      open: 'You keep detailed notes.',
      lead: 1,
      ask: 'Which next?',
      suggestions: [],
      close: "I'm here to help with the next batch.",
      headline: [],
      chapters: [
        {
          id: 'love',
          title: 'Experiments',
          opener: '',
          truths: [
            {
              subject: 'Notes',
              spoken: 'Your notes trace one experiment across several weeks.',
              confidence: 'high',
              because: [1, 2, 3, 4].map((ref) => ({
                ref,
                source: 'files',
                when: 'today',
                detail: 'draft notes'
              }))
            }
          ]
        }
      ]
    }
  }));
  const previous = process.env.UULI_APP;
  process.env.UULI_APP = '1';
  useCliRunner(fake.runner);
  try {
    const run = startRun(
      {
        aiReadsText: true,
        sources: { files: true },
        folders: [docs],
        deep: { documents: true, searches: false, aiPrompts: false, fullDisk: false },
        agent: { cli: 'claude' }
      },
      { now, holdAfterRun: true }
    );
    let atFirstFrame: ReturnType<typeof mem.latestRevealRow> | undefined;
    await new Promise<void>((resolve) => {
      if (run.done) return resolve();
      run.listeners.add((e) => {
        if (e.type === 'reveal') atFirstFrame = mem.latestRevealRow();
        if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') resolve();
      });
    });
    assert.ok(!run.events.some((e) => e.type === 'error'), JSON.stringify(run.events.at(-1)));
    const call = fake.runs.find((r) => r.input.includes('example 2, subject 1'));
    assert.ok(call, 'the writer received investigated examples');
    const prompt = [...call.args, call.input].join(' ');
    assert.match(prompt, /500 to 700 spoken words/);
    assert.match(prompt, /12 to 18 distinct observations/);
    assert.doesNotMatch(prompt, /130 to 190/);
    const shown = run.events.find((e) => e.type === 'reveal');
    assert.ok(shown?.type === 'reveal');
    const saved = await atFirstFrame;
    assert.equal(saved?.run_id, run.id);
    assert.equal(saved?.onboarding_beat, '');
    assert.deepEqual(saved?.payload.script, JSON.parse(JSON.stringify(shown.reveal.script)));
    assert.equal((await mem.db.query('select id from reveals')).rows.length, 1);
    assert.equal(
      shown.reveal.observations[0]?.claim,
      'Your notes trace one experiment across several weeks.'
    );
    assert.deepEqual(
      (await mem.latestReveal())?.script,
      JSON.parse(JSON.stringify(shown.reveal.script))
    );
  } finally {
    if (previous === undefined) delete process.env.UULI_APP;
    else process.env.UULI_APP = previous;
    useCliRunner(null);
  }
});

test(
  'Home opens on the saved local result while a Codex story is still running',
  { timeout: 20_000 },
  async () => {
    const mem = await memory();
    await mem.resetGathered();
    const route = await import('../src/routes/api/reveal/+server.ts');
    const pending = Promise.withResolvers<void>();
    const fake = fakeCli(async () => {
      await pending.promise;
      return { timedOut: true };
    });
    useCliRunner(fake.runner);
    try {
      const run = startRun(
        { aiReadsText: true, sources: {}, folders: [], agent: { cli: 'codex' } },
        { holdAfterRun: true }
      );
      await new Promise<void>((resolve, reject) => {
        run.listeners.add((e) => {
          if (e.type === 'stage' && e.stage === 'think') resolve();
          if (e.type === 'error') reject(new Error(e.message));
        });
      });
      assert.equal(run.done, false);
      assert.equal((await mem.latestReveal())?.generatedBy, 'local');
      const choice = await route.POST({
        request: new Request('http://localhost/api/reveal', {
          method: 'POST',
          body: JSON.stringify({ run: run.id, action: 'home' })
        })
      });
      assert.equal(choice.status, 200);
      const waiting = await (
        await route.GET({ url: new URL('http://localhost/api/reveal?findings') })
      ).json();
      assert.equal(waiting.home.ready, false);
      assert.ok(Array.isArray(waiting.home.findings));
      assert.equal(waiting.resume, undefined);
      assert.equal(waiting.reveal, null);
      assert.equal(run.after(), 'waiting for the reveal');
      pending.resolve();
      while (!run.done || run.after() === 'running')
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(run.after(), 'done');
      const ready = await (await route.GET()).json();
      assert.equal(ready.reveal.generatedBy, 'local');
      assert.equal(ready.resume, undefined);
      assert.deepEqual(ready.home, { run: run.id, ready: true });
      assert.equal((await mem.db.query('select id from reveals')).rows.length, 1);
    } finally {
      pending.resolve();
      useCliRunner(null);
    }
  }
);
