// A run and a Forget never overlap. A Forget clicked during a run waits for the run to end, then
// forgets, so it leaves the same state as the same Forget made after the run; and the run lets
// go on every way it ends: done, a thrown error, or its AI call killed as a timeout kills it.
// Over a made-up home with a made-up notes folder, a fake embedder and a stand-in for the user's
// AI. Every name is made up.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AccessChoice, RunEvent } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('run-lock', { scan: true, tmp: true });
const home = join(dir, 'home');

// The stand-in AI answers with a short reveal. While AI_KILLED exists it is killed instead, as
// the call's timeout kills it, once RELEASE_AI exists, so a test can land a Forget during the call.
const AI_KILLED = join(dir, 'ai-killed');
const RELEASE_AI = join(dir, 'release-ai');
const REVEAL = { headline: 'Someone with a full week', observations: [], questions: [] };
const { standInAgent } = await import('./stand-in-agent.ts');
const { agent, sent } = standInAgent(
  dir,
  `fs.existsSync(${JSON.stringify(AI_KILLED)})
    ? (() => {
        while (!fs.existsSync(${JSON.stringify(RELEASE_AI)}))
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        process.kill(process.pid, 'SIGTERM');
      })()
    : ${JSON.stringify(REVEAL)}`
);

const { Memory, memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { forgetRuns, startRun, useFastReveal } = await import('#lib/server/pipeline.ts');
// These tests read the summary-based reveal, the one a run falls back to; the fast reveal is off.
useFastReveal(false);
type RunState = import('#lib/server/pipeline.ts').RunState;
const { forget } = await import('#lib/server/forget.ts');
const { holdMethod } = await import('./hold.ts');
const forgetRoute = await import('../src/routes/api/forget/+server.ts');

/** Whether the Forget rows hear that a run is under way. */
const running = async () =>
  ((await (await forgetRoute.GET()).json()) as { running: boolean }).running;

/** Each theme's notes share one direction, so they form one topic; every other text its own. */
const THEMES = ['pear', 'kayak'];
useEmbedder(async (texts) =>
  texts.map((t) => {
    const theme = THEMES.findIndex((w) => t.toLowerCase().includes(w));
    const d = theme >= 0 ? theme : 2 + ([...t].reduce((n, c) => n + c.charCodeAt(0), 0) % 380);
    return Array.from({ length: 384 }, (_, i) => (i === d ? 1 : 0));
  })
);

const NOTES = join(home, 'Notes');
const NOTES_TEXT = [
  'We planted the pear trees along the north wall this spring, five in a row.',
  'The pear blossom came early this year and the frost took half of it.',
  'Pruning the young pear trees: cut back to an outward bud, never in wet weather.',
  'A pear picked a week early ripens better indoors than one left on the tree.',
  'The old pear by the shed needs a hard prune in winter, or it drops small fruit.',
  'The kayak needs a new seat before the lake trip in June.',
  'We took the kayak round the point at low tide and saw the seals on the sandbar.',
  'Kayak paddles: the carbon one is lighter but the wooden one feels better in the water.',
  'Store the kayak upside down on the rack so the rain does not pool in it.',
  'The kayak club meets on Thursdays at the boathouse, and the first trip is free.'
];

/** Files with their documents over the notes folder, when chosen; the stand-in AI when asked. */
const access = (opts: { files: boolean; ai: boolean }): AccessChoice => ({
  aiReadsText: true,
  sources: { files: opts.files },
  folders: [NOTES],
  agent: opts.ai ? agent : undefined,
  deep: {
    documents: opts.files,
    searches: false,
    aiPrompts: false,
    fullDisk: false,
    messages: false
  }
});

// Linux preserves the files' real creation time even when utimes moves the modified date.
const NOW =
  process.platform === 'linux'
    ? new Date(Date.now() + 5 * 60_000)
    : new Date('2026-11-20T10:00:00.000Z');

/** Starts a run and settles when it ends, with its stages and any error. */
function runOnce(choice: AccessChoice): { run: RunState; ended: Promise<RunEvent[]> } {
  const run = startRun(choice, { now: NOW });
  const ended = new Promise<RunEvent[]>((resolve) => {
    const end = () => resolve(run.events);
    if (run.done) return end();
    run.listeners.add((e) => {
      if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') end();
    });
  });
  return { run, ended };
}

const stages = (events: RunEvent[]) =>
  events.flatMap((e) => (e.type === 'stage' ? [e.stage] : e.type === 'error' ? ['error'] : []));

/**
 * Holds the run after its scan wrote the notes to the log, before topics, findings or the reveal
 * are written: at the write of the topics the stage before the door found.
 */
const holdBeforeTopics = () =>
  holdMethod(Memory.prototype, 'upsertNodes', (nodes) => nodes.some((n) => n.type === 'topic'));

/** Everything Forget clears or the next run builds from, read back with no clock in it. */
async function state() {
  const mem = await memory();
  const reveal = await mem.latestReveal();
  // Each fresh memory assigns new claim UUIDs to the same observations. Compare
  // which lines share a claim, as well as their words, evidence and order.
  const ids = new Map<string, number>();
  const observations = reveal?.observations.map(({ claimId, ...line }) => {
    if (!claimId) return line;
    if (!ids.has(claimId)) ids.set(claimId, ids.size);
    return { ...line, claimId: ids.get(claimId) };
  });
  return {
    log: (await mem.events({})).map((e) => `${e.source}:${e.kind}:${String(e.body.itemId ?? '')}`),
    nodes: (await mem.nodes({ includeHidden: true })).map((n) => `${n.type}:${n.id}`).sort(),
    topics: (await mem.nodes({ type: 'topic', includeHidden: true })).map((n) => ({
      label: n.label,
      sources: n.facts.sources
    })),
    // Uuli's own lines as the truth layer keeps them, retired history left out.
    claims: (await mem.claims({ sources: ['uuli.reveal', 'uuli.mirror', 'uuli.topics'] }))
      .filter((c) => c.status !== 'retired' && c.status !== 'undone')
      .map((c) => ({
        statement: c.text,
        status: c.status,
        by: c.source,
        sources: c.receipts.map((r) => r.source)
      })),
    summary: await mem.getSetting('summary'),
    reveal: reveal && {
      ...reveal,
      observations,
      createdAt: undefined,
      stats: { ...reveal.stats, ms: 0 }
    }
  };
}

/** What the next run sends the AI, with the notes no longer chosen, so only memory feeds it. */
async function nextPrompt(): Promise<string> {
  const before = sent().length;
  const { ended } = runOnce(access({ files: false, ai: true }));
  assert.equal(stages(await ended).at(-1), 'done');
  assert.equal(sent().length, before + 1);
  return sent().at(-1)!;
}

/** A fresh memory and the notes folder, as each test and each of its scenarios starts. */
async function fresh(): Promise<void> {
  forgetRuns();
  await (await memory()).resetGathered();
  rmSync(AI_KILLED, { force: true });
  rmSync(RELEASE_AI, { force: true });
  rmSync(NOTES, { recursive: true, force: true });
  mkdirSync(NOTES, { recursive: true });
  // Written an hour before the run's clock, as the scan reads only what is older than it.
  const written = new Date(NOW.getTime() - 3_600_000);
  NOTES_TEXT.forEach((text, i) => {
    const file = join(NOTES, `note-${i + 1}.md`);
    writeFileSync(file, `${text}\n`);
    utimesSync(file, written, written);
  });
}
beforeEach(fresh);

/** Starts a Forget of the notes' source and tells whether it was still waiting after a second. */
async function forgetLanding() {
  let done = false;
  const forgetting = forget('files').then((r) => {
    done = true;
    return r;
  });
  await Promise.race([forgetting, delay(1_000)]);
  return { forgetting, waited: !done };
}

/** Nothing from the notes is in the log, topics, Uuli's claims or the saved summary of `s`. */
function nothingFromNotes(s: Awaited<ReturnType<typeof state>>): void {
  assert.deepEqual(
    {
      log: s.log.filter((e) => e.startsWith('files:')),
      topics: s.topics,
      claims: s.claims.filter((c) => c.sources.includes('files')),
      summary: s.summary
    },
    { log: [], topics: [], claims: [], summary: null }
  );
}

/** A run that ends: its stages end in `done`, and it is not the run before. */
async function nextRunStarts(before: RunState): Promise<void> {
  const { run, ended } = runOnce(access({ files: true, ai: false }));
  assert.notEqual(run.id, before.id);
  assert.equal(stages(await ended).at(-1), 'done');
}

test(
  'a Forget clicked during a run waits for it, and leaves what the same Forget leaves after it',
  { timeout: 60_000 },
  async () => {
    // The Forget lands while the run is held after its scan wrote the notes.
    const hold = holdBeforeTopics();
    let waited: boolean;
    try {
      const { ended } = runOnce(access({ files: true, ai: false }));
      await hold.held;
      const logged = await (await memory()).events({ sources: ['files'] });
      assert.ok(logged.length > 0, 'the scan wrote the notes before the hold');
      assert.equal(await running(), true);
      const landing = await forgetLanding();
      waited = landing.waited;
      hold.release();
      await Promise.all([ended, landing.forgetting]);
    } finally {
      // Let go even when an assertion failed, so the held run ends and the file can exit.
      hold.release();
      hold.restore();
    }
    assert.equal(await running(), false);
    const forgotten = await state();
    nothingFromNotes(forgotten);
    const midRun = { ...forgotten, next: await nextPrompt() };

    await fresh();
    const { ended } = runOnce(access({ files: true, ai: false }));
    await ended;
    await forget('files');
    const afterRun = { ...(await state()), next: await nextPrompt() };

    assert.deepEqual(midRun, afterRun);
    assert.doesNotMatch(midRun.next, /pear|kayak/i);
    assert.ok(waited, 'the Forget waited for the run to end');
  }
);

test(
  'a run that throws lets a waiting Forget finish, and the next run starts',
  { timeout: 60_000 },
  async () => {
    const hold = holdBeforeTopics();
    const saveReveal = Memory.prototype.saveReveal;
    Memory.prototype.saveReveal = async () => {
      throw new Error('The disk is full');
    };
    let first: RunState;
    let waited: boolean;
    try {
      const { run, ended } = runOnce(access({ files: true, ai: false }));
      first = run;
      await hold.held;
      const landing = await forgetLanding();
      waited = landing.waited;
      hold.release();
      assert.equal(stages(await ended).at(-1), 'error');
      await landing.forgetting;
    } finally {
      // Let go even when an assertion failed, so the held run ends and the file can exit.
      hold.release();
      hold.restore();
      Memory.prototype.saveReveal = saveReveal;
    }
    nothingFromNotes(await state());
    assert.ok(waited, 'the Forget waited for the run to end');
    await nextRunStarts(first);
  }
);

test(
  'a run whose AI call is killed, as its timeout kills it, lets a waiting Forget finish',
  { timeout: 60_000 },
  async () => {
    writeFileSync(AI_KILLED, '');
    const before = sent().length;
    const { run, ended } = runOnce(access({ files: true, ai: true }));
    // The Forget lands while the AI call is under way.
    while (sent().length === before) await delay(20);
    const landing = await forgetLanding();
    writeFileSync(RELEASE_AI, '');
    assert.equal(stages(await ended).at(-1), 'done');
    await landing.forgetting;
    assert.equal((await (await memory()).latestReveal())?.generatedBy, 'local');
    nothingFromNotes(await state());
    // What was sent before the Forget was clicked cannot be unsent.
    assert.match(sent().at(-1)!, /pear/);
    assert.ok(landing.waited, 'the Forget waited for the run to end');
    await nextRunStarts(run);
  }
);
