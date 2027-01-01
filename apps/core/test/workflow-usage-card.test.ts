// The Workflow usage card says the same as the breakdown above it. Every workflow here is invented.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { workflowCard, type CardGroup } from '#lib/usage/workflow-card.ts';

// The counts are under test, not the menu, icon or face beside them.
const blank = /\/(Dropdown|Icon|AgentFace)\.svelte$/;
const hooks = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.svelte')) return next(url, context);
    const filename = fileURLToPath(url);
    const text = blank.test(url) ? '' : readFileSync(filename, 'utf8');
    return {
      shortCircuit: true,
      format: 'module',
      source: compile(text, { filename, generate: 'server' }).js.code
    };
  }
});
const { default: Card } = await import('../src/lib/chats/WorkflowUsage.svelte');
hooks.deregister();

const full = {
  name: 'Orchard',
  key: '["orchard"]',
  requests: 3,
  reported: 3,
  tokens: 500,
  input: 450,
  inputReports: 3,
  output: 50,
  outputReports: 3,
  cacheRead: 90,
  cacheReadReports: 3,
  cacheWrite: 10,
  cacheWriteReports: 3,
  rework: 100,
  runs: 1,
  tasks: 2,
  taskTokens: 400,
  duration: 9000,
  reworkMs: 2000,
  models: ['Claude · sample-large'],
  top: 'Build'
} satisfies CardGroup & { models: string[]; top: string };
type Group = Omit<typeof full, 'reported'> & { reported?: number };
const zeros = { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const noWork = { rework: 0, taskTokens: 0 };
const none = {
  ...full,
  ...zeros,
  ...noWork,
  reported: 0,
  inputReports: 0,
  outputReports: 0,
  cacheReadReports: 0,
  cacheWriteReports: 0
};
/** An older report, with no numbers of reports. */
const old = (g: Group): Group => {
  const copy: Partial<Group> = { ...g };
  for (const k of [
    'reported',
    'inputReports',
    'outputReports',
    'cacheReadReports',
    'cacheWriteReports'
  ] as const)
    delete copy[k];
  return copy as Group;
};
const mix = (g: Group) => workflowCard(g).parts.map((p) => [p.label, p.value]);
/** The card's words, with what only a screen reader hears left in. */
const words = (g: Group) => {
  const { body } = render(Card, { props: { usage: { 'By Workflow': [g] } } as never });
  return Array.from(body.matchAll(/>([^<]+)</g), (match) => match[1])
    .join(' ')
    .replace(/\s+/g, ' ');
};

test('a workflow that reported nothing shows no zeros', () => {
  const card = workflowCard(none);
  assert.deepEqual(
    [card.row.tokens, card.rework, card.initial, card.perRun, card.perTask, card.hit],
    [null, null, null, null, null, null]
  );
  assert.deepEqual(
    card.parts.map((p) => p.value),
    [null, null, null, null]
  );
  assert.equal(card.counted, '0 of 3 counted');
  const text = words(none);
  assert.match(text, /0 of 3 counted/);
  assert.match(text, /None reported/);
  assert.doesNotMatch(text, /\b0 (tokens|per|cached|output)|0% rework|Most tokens in/);
});

test('a workflow that reported zero keeps its zeros', () => {
  const zero = { ...full, ...zeros, ...noWork };
  const card = workflowCard(zero);
  assert.deepEqual(
    [card.row.tokens, card.rework, card.initial, card.perRun, card.perTask],
    [0, 0, 0, 0, 0]
  );
  assert.deepEqual(
    card.parts.map((p) => p.value),
    [0, 0, 0, 0]
  );
  assert.equal(card.counted, undefined);
  const text = words(zero);
  assert.match(text, /\b0 tokens/);
  assert.match(text, /0% rework/);
  assert.doesNotMatch(text, /None reported|counted/);
});

test('a full report reads as it did before', () => {
  const card = workflowCard(full);
  assert.deepEqual(
    [card.row.tokens, card.rework, card.initial, card.perRun, card.perTask, card.hit],
    [500, 100, 400, 500, 200, 20]
  );
  assert.deepEqual(mix(full), [
    ['Cached', 90],
    ['Cache write', 10],
    ['Fresh input', 350],
    ['Output', 50]
  ]);
  const text = words(full);
  assert.match(text, /500 tokens/);
  assert.match(text, /20% rework/);
  assert.match(text, /20% cached/);
  assert.match(text, /Most tokens in Build/);
  assert.doesNotMatch(text, /None reported|At least|counted/);
});

test('counts only some requests reported are marked, and give no cached share', () => {
  const some = { ...full, requests: 4, outputReports: 2, cacheReadReports: 1 };
  const card = workflowCard(some);
  assert.equal(card.counted, '3 of 4 counted');
  assert.equal(card.hit, null);
  const text = words(some);
  assert.match(text, /3 of 4 counted/);
  assert.match(text, /At least 50 \+ output/);
  assert.match(text, /At least 90 \+ cached/);
  // What is left of input may have been cached too.
  assert.match(text, /350 other input/);
  assert.doesNotMatch(text, /At least 350|% cached/);
});

test('a count nobody gave is a dash beside the ones they did', () => {
  const g = { ...full, output: 0, outputReports: 0, cacheWrite: 0, cacheWriteReports: 0 };
  assert.deepEqual(mix(g), [
    ['Cached', 90],
    ['Cache write', null],
    ['Fresh input', 360],
    ['Output', null],
    ['Unspecified', 50]
  ]);
  assert.match(words(g), /– None reported output/);
});

test('zero rework, first tries or tasks stay unknown when a request went uncounted', () => {
  const some = { ...full, reported: 2, inputReports: 2, outputReports: 2 };
  assert.equal(workflowCard({ ...some, rework: 0 }).rework, null);
  assert.equal(workflowCard({ ...some, rework: 500 }).initial, null);
  assert.equal(workflowCard({ ...some, taskTokens: 0 }).perTask, null);
  // Every request counted, or no rework ran, so zero is true.
  assert.equal(workflowCard({ ...full, rework: 0 }).rework, 0);
  assert.equal(workflowCard({ ...some, rework: 0, reworkMs: 0 }).rework, 0);
});

test('an older report keeps its counts and never claims an uncertain zero', () => {
  const card = workflowCard(old(full));
  assert.deepEqual([card.row.tokens, card.rework, card.perTask, card.hit], [500, 100, 200, 20]);
  assert.equal(card.counted, undefined);
  const empty = workflowCard(old(none));
  assert.deepEqual([empty.row.tokens, empty.perRun, empty.rework], [null, null, null]);
  assert.doesNotMatch(words(old(none)), /\b0 tokens|0% rework/);
});
