// What the user told Uuli, as the reveal and the Mirror send it to their AI: their lines as the
// truth layer holds them, each once, through each call's gate, read when the prompt is sent. A line
// they only said is not right sends nothing about it (owner decision 7, 2026-12-09). Read from what a stand-in for the user's AI was
// sent, over an empty made-up home and a fake embedder. Every name is made up.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { AccessChoice, RunEvent } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { claimFor, seedBeliefs, type SeedLine } from './claims-seed.ts';
import { byPlace } from './fake-embed.ts';

const dir = useThrowawayHome('told-section', { scan: true, tmp: true });
const home = join(dir, 'home');

const { standInAgent } = await import('./stand-in-agent.ts');
// The stand-in AI answers a look with no insights and a reveal with a headline.
const { agent, sent } = standInAgent(
  dir,
  `input.includes('Five insights.')
    ? { insights: [] }
    : { headline: 'Someone with a quiet Mac', observations: [], questions: [] }`
);

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
useEmbedder(byPlace);
const { agentReveal, revealPrompt } = await import('#lib/server/think.ts');
const { askMirror, mirrorPrompt } = await import('#lib/server/mirror.ts');
const { forgetRuns, startRun, useFastReveal } = await import('#lib/server/pipeline.ts');
// These tests read the summary-based reveal, the one a run falls back to; the fast reveal is off.
useFastReveal(false);
const { notRight, undoChange } = await import('#lib/server/truth/bind.ts');
const { TOLD_HEADING } = await import('#lib/server/recall/prompt.ts');
const { keepTelling } = await import('#lib/server/learned.ts');
const { topicsDefault, topicsOn } = await import('./topics-on.ts');

const ACCESS: AccessChoice = {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent,
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, messages: false }
};
const SUMMARY = '## This Mac\n- A made-up Mac';

function belief(over: Partial<SeedLine> & Pick<SeedLine, 'id' | 'statement'>): SeedLine {
  return {
    about: [],
    kind: 'trait',
    confidence: 'medium',
    status: 'heard',
    evidence: [],
    since: '2026-11-01T00:00:00.000Z',
    lastConfirmed: '2026-11-01T00:00:00.000Z',
    receipts: [],
    by: 'uuli.reveal',
    ...over
  };
}

/** Runs once with the stand-in AI and settles when the run ends, with its last stage. */
async function runOnce(): Promise<string | undefined> {
  const run = startRun(ACCESS, { now: new Date('2026-11-20T10:00:00.000Z') });
  const events = await new Promise<RunEvent[]>((resolve) => {
    const end = () => resolve(run.events);
    if (run.done) return end();
    run.listeners.add((e) => {
      if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') end();
    });
  });
  return events
    .flatMap((e) => (e.type === 'stage' ? [e.stage] : e.type === 'error' ? ['error'] : []))
    .at(-1);
}

/** What the reveal's call and a Mirror look send the AI now. */
async function sentNow(): Promise<{ reveal: string; mirror: string }> {
  const before = sent().length;
  await agentReveal(agent, SUMMARY, { withheld: [] });
  const look = await askMirror();
  assert.ok(!('error' in look), JSON.stringify(look));
  const [reveal, mirror] = sent().slice(before);
  assert.ok(reveal && mirror, 'both calls reached the AI');
  return { reveal, mirror };
}

/** The lines under the told heading, or null when the prompt has no such section. */
function told(prompt: string): string[] | null {
  const at = prompt.indexOf(`${TOLD_HEADING}:\n`);
  if (at === -1) return null;
  return prompt.slice(at).split('\n\n')[0].split('\n').slice(1);
}

/** Each prompt's told lines. */
async function toldLines(): Promise<{ reveal: string[] | null; mirror: string[] | null }> {
  const { reveal, mirror } = await sentNow();
  return { reveal: told(reveal), mirror: told(mirror) };
}

before(async () => {
  await (await memory()).setSetting('access', ACCESS);
  // A run with nothing told leaves the summary and the reveal a Mirror look needs.
  assert.equal(await runOnce(), 'done');
});

beforeEach(async () => {
  forgetRuns();
  const mem = await memory();
  await mem.db.query(`delete from claims`);
  for (const g of await mem.guardrails()) if (!g.builtin) await mem.deleteGuardrail(g.id);
});

test('the reveal and a Mirror look send exactly what their prompt builders make', async (t) => {
  // The reveal's prompt opens with today's date to the second, and the two are built moments apart.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T10:00:00.000Z') });
  await seedBeliefs([
    belief({ id: 'obs:owl', statement: 'Codes after midnight', status: 'corrected' })
  ]);
  const { reveal, mirror } = await sentNow();
  assert.equal(reveal, await revealPrompt(SUMMARY));
  assert.equal(mirror, (await mirrorPrompt()).request.prompt.text);
});

test('a line the user replaced goes once, as their words; one they only said is wrong sends nothing', async () => {
  await seedBeliefs([belief({ id: 'obs:owl', statement: 'Codes after midnight' })]);
  await notRight(claimFor('obs:owl')!, { words: 'I work early' });
  const { reveal, mirror } = await sentNow();
  assert.deepEqual(told(reveal), ['- They told Uuli: I work early']);
  assert.deepEqual(told(mirror), ['- They told Uuli: I work early']);
  for (const prompt of [reveal, mirror])
    assert.doesNotMatch(prompt, /Codes after midnight/, 'the claim they replaced is not sent');

  await (await memory()).db.query(`delete from claims`);
  await seedBeliefs([belief({ id: 'obs:owl', statement: 'Codes after midnight' })]);
  await notRight(claimFor('obs:owl')!);
  // Nothing about the rejected line goes, not even that it was wrong (owner decision 7).
  assert.deepEqual(await toldLines(), { reveal: null, mirror: null });
  const { reveal: r2, mirror: m2 } = await sentNow();
  for (const prompt of [r2, m2]) assert.doesNotMatch(prompt, /Codes after midnight|Not true/);
});

test('with nothing told, neither prompt has the section', async () => {
  assert.deepEqual(await toldLines(), { reveal: null, mirror: null });
});

test('a correction undone after a run is not in the next Mirror look, nor the next reveal', async () => {
  const mem = await memory();
  await seedBeliefs([
    belief({ id: 'mirror:sails', statement: 'Reads about sailing in winter', by: 'uuli.mirror' })
  ]);
  const { change } = await notRight(claimFor('mirror:sails')!, { words: 'Only in summer' });
  const before = sent().length;
  assert.equal(await runOnce(), 'done');
  assert.deepEqual(told(sent()[before]), ['- They told Uuli: Only in summer']);

  assert.ok(change);
  await undoChange(change);
  const { reveal, mirror } = await sentNow();
  for (const prompt of [reveal, mirror]) {
    assert.equal(told(prompt), null);
    assert.doesNotMatch(prompt, /Only in summer|Not true/);
  }
  // The run's own summary, which the look sends, holds none of it.
  assert.doesNotMatch((await mem.getSetting<string>('summary')) ?? '', /Only in summer|sailing/);
});

test('a line a chat taught goes to both prompts as Uuli’s statement, marked a guess, never as their quote', async () => {
  const quote = 'I keep bees on the roof';
  const kept = await keepTelling(
    { statement: 'You keep bees on the roof', kind: 'habit', quote },
    { chat: 'c:bees', message: 'c:bees:m' }
  );
  assert.ok(kept, 'the line is learned');
  // No code decides the quote says no more than the statement, so the statement goes, as a guess.
  const line = ["- They told Uuli: You keep bees on the roof (Uuli's guess)"];
  assert.deepEqual(await toldLines(), { reveal: line, mirror: line });
});

test('what the user told Uuli reaches both prompts through a built-in category; a claim they corrected does not', async () => {
  // Health switched on, so the category holds what Uuli worked out and never their own words.
  await topicsOn(await memory(), ['health']);
  await seedBeliefs([
    belief({
      id: 'you:bloods',
      statement: 'My blood test is on Friday',
      status: 'confirmed',
      by: 'you'
    }),
    belief({ id: 'obs:clinic', statement: 'Goes to the clinic a lot' })
  ]);
  // Said not right with no words: the claim goes as Uuli's, which the category holds.
  await notRight(claimFor('obs:clinic')!);
  const { reveal, mirror } = await toldLines();
  for (const lines of [reveal, mirror]) {
    assert.ok(lines?.includes('- They told Uuli: My blood test is on Friday'), String(lines));
    assert.ok(!lines?.some((l) => l.includes('clinic')), String(lines));
  }
  await topicsDefault(await memory());
});
