// Built text made again when what it rests on changed (truth layer, piece 3a): a stale rendering
// queues one rebuild, held so corrections batch; the rebuild asks the user's AI through the
// writer's gate, keeps only parts that cite what stands, and gives a rewritten sentence its own
// claim; with no AI picked nothing is asked. A Mirror insight that cites a replaced reveal line
// hides until it is written again. Every person and word here is invented.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AccessChoice, ClaimId } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { ownAxes } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('truth-rebuild', { tmp: true });

// The stand-in AI writes part 1 again, resting on line 1 and a line that does not exist.
const { standInAgent } = await import('./stand-in-agent.ts');
const { agent, sent } = standInAgent(
  join(dir, 'ai'),
  `({ parts: [{ part: 1, text: 'You hand the oars to Pippa now.', rests_on: [1, 9] }] })`
);

const { memory } = await import('@uuli/memory');
const { apply } = await import('#lib/server/truth/apply.ts');
const { notRight } = await import('#lib/server/truth/bind.ts');
const { formHeadline, HEADLINE } = await import('#lib/server/truth/formed.ts');
const { rendering } = await import('#lib/server/truth/now.ts');
const rebuild = await import('#lib/server/truth/rebuild.ts');
const { applyLook, mirrorView } = await import('#lib/server/mirror.ts');

before(() => useEmbedder(ownAxes()));
after(() => {
  useEmbedder(null);
  rebuild.clearRebuilds();
  rebuild.rebuildHold();
});
beforeEach(async () => {
  await emptyMemory();
  rebuild.clearRebuilds();
  rebuild.rebuildHold(3_600_000);
});

const ACCESS: AccessChoice = {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent,
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, messages: false }
};

/** One of the reveal's lines, as a claim. */
async function line(text: string): Promise<ClaimId> {
  return (
    await apply('test', [
      {
        op: 'add',
        claim: { subject: 'self', text, source: 'uuli.reveal', force: 'states', bound: 'sure' }
      }
    ])
  ).added[0];
}

test('a stale rendering queues one rebuild, held, so corrections batch', async () => {
  const runs: string[] = [];
  rebuild.rebuildWith('test:', async (key) => void runs.push(key));
  rebuild.rebuildHold(30);
  const a = await line('You row on the estuary at dawn.');
  const b = await line('You coach the juniors on Saturdays.');
  await (
    await memory()
  ).setRendering({
    key: 'test:card',
    parts: [{ text: 'You live on the water.', rests_on: [a, b] }],
    builtSeq: 0,
    builtAt: new Date().toISOString()
  });
  assert.equal((await rendering('test:card'))?.fresh, true);
  assert.deepEqual(rebuild.queuedRebuilds(), []);
  await notRight(a, { words: 'I only row in summer.' });
  await notRight(b, { words: 'Pippa coaches them.' });
  // Read twice while held: one rebuild waits.
  assert.equal((await rendering('test:card'))?.fresh, false);
  await rendering('test:card');
  assert.deepEqual(rebuild.queuedRebuilds(), ['test:card']);
  await delay(120);
  assert.deepEqual(runs, ['test:card']);
  // Tried at this state of the truth, it is not tried again until something changes.
  assert.equal(await rebuild.rebuildNow('test:card'), false);
  rebuild.rebuildWith('test:', null);
});

test('with no AI picked, a stale headline stays hidden and its replacement shows', async () => {
  const oars = await line('You keep the club oars varnished.');
  await formHeadline({ headline: 'You hold the boathouse together.' }, new Date(), [[oars]]);
  await notRight(oars, { words: 'Pippa varnishes them now.' });
  assert.equal(await rebuild.rebuildNow(HEADLINE), true);
  assert.equal(sent().length, 0, 'nothing was asked');
  const r = await rendering(HEADLINE);
  assert.deepEqual(r?.shown, []);
  assert.deepEqual(
    r?.parts[0].replacedBy.map((x) => [x.text, x.mine]),
    [['Pippa varnishes them now.', true]]
  );
});

test('with an AI picked, a stale sentence is written again from what stands, citing it', async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  const oars = await line('You keep the club oars varnished.');
  await formHeadline({ headline: 'You hold the boathouse together.' }, new Date(), [[oars]]);
  const [own] = await mem.claims({ handles: ['headline:0'], statuses: ['standing'] });
  await notRight(oars, { words: 'Pippa varnishes them now.' });
  assert.equal(await rebuild.rebuildNow(HEADLINE), true);
  const prompt = sent().at(-1) ?? '';
  // The AI is given what replaced the line, never the sentence's own stale words.
  assert.match(prompt, /\[1\] You told Uuli: Pippa varnishes them now\./);
  assert.doesNotMatch(prompt, /hold the boathouse together/);
  const r = await rendering(HEADLINE);
  assert.equal(r?.fresh, true);
  assert.deepEqual(r?.shown, ['You hand the oars to Pippa now.']);
  // The new sentence is its own claim under the old handle; the old one is retired. A cite that
  // names no line is dropped.
  const [now] = await mem.claims({ handles: ['headline:0'], statuses: ['standing'] });
  assert.notEqual(now.id, own.id);
  assert.equal((await mem.claims({ ids: [own.id] }))[0].status, 'retired');
  assert.equal(r?.parts[0].rests_on.length, 2);
  assert.equal(r?.parts[0].rests_on[0], now.id);
});

test('a Mirror insight that cites a replaced reveal line hides until it is written again', async () => {
  const oars = await line('You keep the club oars varnished.');
  await applyLook(
    [
      {
        claim: 'The boathouse runs on your quiet jobs.',
        evidence: [{ source: 'files', detail: 'a varnish log' }],
        because: 'The log is yours.',
        confidence: 'medium',
        restsOn: [oars]
      }
    ],
    new Date().toISOString()
  );
  assert.deepEqual(
    (await mirrorView()).insights.map((i) => i.claim),
    ['The boathouse runs on your quiet jobs.']
  );
  await notRight(oars, { words: 'Pippa varnishes them now.' });
  assert.deepEqual((await mirrorView()).insights, []);
  assert.deepEqual(rebuild.queuedRebuilds(), ['mirror:look']);
});
