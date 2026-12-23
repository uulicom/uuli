// The Mirror: an insight keeps its id and correction across looks, by what it is about, and is
// found by meaning.
// Then a look and a Forget: a look waits on the user's AI with no lock held, so a Forget may
// finish in between, and then the look writes nothing and says to look again. A look never waits
// for a scan, only for a Forget's first deletes. Over a made-up home, a fake embedder and a
// stand-in for the user's AI. Every name is made up.
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AccessChoice, Reveal } from '@uuli/contract';
import type { Insight } from '../src/lib/server/mirror.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { byPlace, ownAxes } from './fake-embed.ts';

const dir = useThrowawayHome('mirror', { scan: true, tmp: true });
const home = join(dir, 'home');

// The stand-in AI answers one insight from the notes. While HOLD_AI exists it waits for
// RELEASE_AI first; while FAIL_AI exists it exits with an error instead, as a failed call does.
const HOLD_AI = join(dir, 'hold-ai');
const RELEASE_AI = join(dir, 'release-ai');
const FAIL_AI = join(dir, 'fail-ai');
const CLAIM = 'Grows pears along the north wall';
const INSIGHTS = {
  insights: [
    {
      claim: CLAIM,
      evidence: [{ source: 'files', detail: 'five notes on pears' }],
      because: 'Five notes on pears',
      confidence: 'high'
    }
  ]
};
const { standInAgent } = await import('./stand-in-agent.ts');
const { agent, sent } = standInAgent(
  dir,
  `(() => {
    if (fs.existsSync(${JSON.stringify(FAIL_AI)})) process.exit(1);
    if (fs.existsSync(${JSON.stringify(HOLD_AI)}))
      while (!fs.existsSync(${JSON.stringify(RELEASE_AI)}))
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    return ${JSON.stringify(INSIGHTS)};
  })()`
);

const { applyLook, askMirror, LOOK_AGAIN, mirrorPrompt, mirrorView } =
  await import('../src/lib/server/mirror.ts');
const { TOLD_HEADING } = await import('../src/lib/server/recall/prompt.ts');
const { POST: truthPost } = await import('../src/routes/api/truth/+server.ts');
const { forget } = await import('#lib/server/forget.ts');
const { forgetRuns, startRun } = await import('#lib/server/pipeline.ts');
const { Memory, memory } = await import('@uuli/memory');
const models = await import('@uuli/models');
const { holdMethod } = await import('./hold.ts');
const { standing } = await import('#lib/server/truth/now.ts');
const { nearestClaims } = await import('#lib/server/truth/near.ts');

// A stand-in for the embedding model: each new text gets its own direction, so a text is
// nearest itself and nothing else.
before(() => models.useEmbedder(ownAxes()));
after(() => models.useEmbedder(null));

/** An insight about one thing of its own by id, as the AI cites it: a look finds it again by it. */
const insight = (claim: string): Insight => ({
  claim,
  evidence: [{ source: 'apps', detail: `${claim}, from the apps they open` }],
  because: `Because of ${claim.toLowerCase()}`,
  confidence: 'medium',
  about: [`activity:${claim.toLowerCase().replace(/[^a-z]+/g, '-')}`]
});

/** The lines under a heading of the prompt, up to the next blank line. */
function section(prompt: string, heading: string): string {
  const at = prompt.indexOf(heading);
  assert.notEqual(at, -1, `the prompt has ${heading}`);
  return prompt.slice(at).split('\n\n')[0];
}

test('a Mirror insight keeps its id and its correction across looks', async () => {
  await (await memory()).setSetting('access', { aiReadsText: true, sources: {}, folders: [] });
  const [a, b, c, d] = [
    'You plan trips you never take',
    'You fix other people’s tools first',
    'Your evenings belong to drawing',
    'You read about sailing in winter'
  ].map(insight);

  const first = await applyLook([a, b], '2026-11-01T10:00:00.000Z');
  const aId = first.insights.find((i) => i.claim === a.claim)!.id;
  // "That's wrong" on the insight, as the card presses it: bound to its claim by id.
  const pressed = first.insights.find((i) => i.id === aId)!.claimId!;
  const r = await truthPost({
    request: new Request('http://127.0.0.1/api/truth', {
      method: 'POST',
      body: JSON.stringify({
        action: 'not-right',
        claim: pressed,
        words: 'I take them, just not by plane'
      })
    })
  } as unknown as Parameters<typeof truthPost>[0]);
  const { change } = (await r.json()) as { change: number };
  const second = await applyLook([c, d], '2026-11-02T10:00:00.000Z');

  const view = await mirrorView();
  assert.deepEqual(second, view);
  assert.deepEqual(
    view.insights.map((i) => i.claim),
    [c.claim, d.claim]
  );
  // The Mirror shows their words as they typed them ("You corrected").
  assert.deepEqual(view.corrected, [
    { id: aId, claim: a.claim, yourWords: 'I take them, just not by plane', change }
  ]);
  // An insight the user never corrected stays as history, so the next look finds new angles.
  const earlier = section((await mirrorPrompt()).request.prompt.text, 'Earlier insights');
  assert.match(earlier, new RegExp(b.claim));

  // The same insight lands on the same id in a later look, and stays corrected there.
  const again = await applyLook([a, c], '2026-11-03T10:00:00.000Z');
  assert.deepEqual(
    again.insights.map((i) => i.claim),
    [c.claim]
  );
  assert.equal(again.corrected[0].id, aId);

  // What the user told Uuli in its place is sent as theirs; the claim they replaced is not.
  const told = section((await mirrorPrompt()).request.prompt.text, TOLD_HEADING);
  assert.match(told, /^- They told Uuli: I take them, just not by plane$/m);
  assert.doesNotMatch(told, new RegExp(a.claim));
  assert.doesNotMatch(told, new RegExp(c.claim));
});

test("a Mirror look is found by meaning search over Uuli's claims", async () => {
  const claim = 'You keep a garden journal every spring';
  const look = await applyLook([insight(claim)], '2026-11-04T10:00:00.000Z');
  const id = look.insights.find((i) => i.claim === claim)!.id;
  const mirror = await standing({ sources: ['uuli.mirror'] });
  const [hit] = await nearestClaims(mirror, await models.embedOne(claim));
  assert.equal(hit?.claim.handle, id);
});

describe('a Mirror look and a Forget', () => {
  before(emptyMemory);
  // Each text its own direction by its place in the batch.
  before(() => models.useEmbedder(byPlace));

  const ACCESS: AccessChoice = {
    aiReadsText: true,
    sources: { files: true },
    folders: [],
    agent,
    deep: { documents: true, searches: false, aiPrompts: false, fullDisk: false, messages: false }
  };

  /** A memory with a reveal and a summary from the notes, as a run leaves it. */
  beforeEach(async () => {
    forgetRuns();
    const mem = await memory();
    await mem.resetGathered();
    for (const f of [HOLD_AI, RELEASE_AI, FAIL_AI]) rmSync(f, { force: true });
    await mem.setSetting('access', ACCESS);
    await mem.startRun('run1', {});
    await mem.saveReveal('r1', 'run1', {
      headline: 'Someone with a garden',
      observations: [],
      questions: [],
      withheld: [],
      createdAt: '2026-11-01T00:00:00.000Z'
    } as unknown as Reveal);
    await mem.setSetting('summary', 'Documents:\n- pear notes');
  });

  /** What a look leaves: the Mirror's claims and its saved look. */
  async function written() {
    const mem = await memory();
    return {
      claims: (await standing({ sources: ['uuli.mirror'] })).map((c) => c.text),
      look: await mem.getSetting('mirror')
    };
  }

  /**
   * Starts a look and settles once its prompt has reached the stand-in AI, which holds it. The look
   * comes back in an object: an async function returning it bare would wait for it to end.
   */
  async function lookHeldAtTheAI(): Promise<{ looking: ReturnType<typeof askMirror> }> {
    writeFileSync(HOLD_AI, '');
    const before = sent().length;
    const looking = askMirror();
    while (sent().length === before) await delay(20);
    return { looking };
  }

  test('a Forget that finishes while the AI answers leaves nothing of the look', async () => {
    const { looking } = await lookHeldAtTheAI();
    await forget('files');
    writeFileSync(RELEASE_AI, '');
    assert.deepEqual(await looking, { error: LOOK_AGAIN });
    assert.deepEqual(await written(), { claims: [], look: null });
  });

  test('a Forget of a source the look did not rest on also leaves nothing of it', async () => {
    const { looking } = await lookHeldAtTheAI();
    await forget('git');
    writeFileSync(RELEASE_AI, '');
    assert.deepEqual(await looking, { error: LOOK_AGAIN });
    assert.deepEqual(await written(), { claims: [], look: null });
  });

  test('a look started while a Forget deletes waits for it, then sends nothing', async () => {
    // Pause the deletion so the test can start a look while Forget holds the Mirror's turn.
    const mem = await memory();
    await mem.setSetting('ideas', { at: '2026-12-01', ideas: [{ title: 'Use the pear notes' }] });
    const db = mem.db as unknown as Record<'query', (sql: string) => Promise<unknown>>;
    const hold = holdMethod(db, 'query', (sql) =>
      /delete from settings where .*'summary'/.test(sql)
    );
    try {
      const forgetting = forget('files');
      assert.equal(
        await Promise.race([hold.held.then(() => 'held'), forgetting.then(() => 'finished')]),
        'held',
        'the test must pause the summary deletion before Forget finishes'
      );
      const before = sent().length;
      const looking = askMirror();
      // Time for a look that did not wait to read the summary and reach the AI.
      await delay(300);
      assert.equal(sent().length, before, 'nothing went to the AI while the Forget deleted');
      hold.release();
      await forgetting;
      assert.equal(await mem.getSetting('ideas'), null);
      assert.deepEqual(await looking, { error: 'Run Get to know me first.' });
      assert.equal(sent().length, before);
    } finally {
      hold.release();
      hold.restore();
    }
    assert.deepEqual(await written(), { claims: [], look: null });
  });

  test('a look with no Forget is kept', async () => {
    const view = await askMirror();
    assert.ok(!('error' in view));
    assert.deepEqual(
      view.insights.map((i) => i.claim),
      [CLAIM]
    );
    assert.deepEqual((await written()).claims, [CLAIM]);
  });

  test('a look during a scan does not wait for it', { timeout: 60_000 }, async () => {
    // The run is held inside the run's turn as it records its start.
    const hold = holdMethod(Memory.prototype, 'startRun', () => true);
    const run = startRun({ ...ACCESS, sources: {}, agent: undefined });
    const ended = new Promise<void>((resolve) =>
      run.listeners.add((e) => {
        if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') resolve();
      })
    );
    try {
      await hold.held;
      assert.equal(run.done, false);
      // The run's own choice has no AI; the look reads the user's, which has one.
      await (await memory()).setSetting('access', ACCESS);
      const view = await askMirror();
      assert.ok(!('error' in view));
      assert.equal(run.done, false, 'the look was kept while the run still held its turn');
      assert.deepEqual((await written()).claims, [CLAIM]);
    } finally {
      hold.release();
      hold.restore();
    }
    // The run ends before the next test resets memory under it.
    await ended;
  });

  test('full text off explains the limit and never attempts a new look', async () => {
    const mem = await memory();
    await mem.setSetting('access', { ...ACCESS, aiReadsText: false });
    const route = await import('../src/routes/api/mirror/+server.ts');
    assert.equal((await (await route.GET()).json()).limit, 'full-text');
    const before = await mem.egress({ limit: 10 });
    assert.deepEqual(await askMirror(), {
      error: 'The Mirror needs full text to look for patterns in your saved information.'
    });
    assert.deepEqual(await mem.egress({ limit: 10 }), before);
    assert.deepEqual(await written(), { claims: [], look: null });
  });

  test('a look whose AI call fails writes nothing', async () => {
    writeFileSync(FAIL_AI, '');
    assert.deepEqual(await askMirror(), { error: "Your AI didn't answer just now. Try again." });
    assert.deepEqual(await written(), { claims: [], look: null });
  });
});
