// Workload efficiency: each ratio, what it covers, and what stays unknown. All work is invented.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import {
  combine,
  measure,
  measures,
  type Efficiency,
  type EfficiencyRow
} from '#lib/usage/efficiency.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('workload-efficiency', { scan: true });
const { byWorkflow } = await import('#lib/server/ai/usage.ts');

// The numbers are under test, not the controls beside them.
const blank = /\/(Segmented|Button|AgentFace)\.svelte$/;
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
const { default: Card } = await import('../src/lib/usage/WorkloadEfficiency.svelte');
hooks.deregister();

const row = (over: Partial<EfficiencyRow> = {}): EfficiencyRow => ({
  run: 'run',
  task: 'one',
  attempt: 1,
  tokens: 100,
  input: 80,
  cached: 40,
  ...over
});
const orchestrator = { task: null, attempt: null };
const read = (e: Efficiency) =>
  Object.fromEntries(measures(e).map((m) => [m.id, [m.value, m.coverage]]));
const group = (name: string, efficiency?: Efficiency) => ({
  name,
  key: name,
  tokens: 0,
  rework: 0,
  requests: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  efficiency
});
type Group = ReturnType<typeof group>;
const words = (workflows: Group[], agents: Group[] = []) => {
  const { body } = render(Card, {
    props: { usage: { 'By Workflow': workflows, 'By Agent': agents } }
  } as never);
  return Array.from(body.matchAll(/>([^<]+)</g), (match) => match[1])
    .join(' ')
    .replace(/\s+/g, ' ');
};

test('full counts give every ratio, and say they cover everything', () => {
  const e = measure([
    row(),
    row({ tokens: 50 }),
    row({ task: 'two', attempt: 2, tokens: 50 }),
    row({ ...orchestrator, tokens: 200 })
  ]);
  assert.deepEqual(read(e), {
    passes: ['50%', 'All 2 passes'],
    rework: ['13%', 'All 4 requests'],
    cache: ['50%', 'All 4 requests'],
    task: ['100', 'All 2 tasks']
  });
  assert.ok(measures(e).every((m) => !m.partial));
});

test('a second try counts once, whether it kept its task or got a new one', () => {
  const same = measure([row(), row({ attempt: 2 }), row({ attempt: 2 })]);
  const fresh = measure([row(), row({ task: 'two', attempt: 2 })]);
  for (const e of [same, fresh]) assert.deepEqual([e.passes, e.reworkPasses], [2, 1]);
  assert.deepEqual([same.tasks, fresh.tasks], [1, 2]);
});

test('a missing count leaves its ratio and lowers the coverage', () => {
  const e = measure([
    row(),
    row({ task: 'two', attempt: 2, tokens: 300, cached: null }),
    row({ task: 'two', attempt: 2, tokens: null, input: null, cached: null })
  ]);
  assert.deepEqual(read(e), {
    passes: ['50%', 'All 2 passes'],
    rework: ['75%', '2 of 3 requests'],
    // Input with no cache count is not fresh input.
    cache: ['50%', '1 of 3 requests'],
    // A task with an uncounted request would look cheaper than it was.
    task: ['100', '1 of 2 tasks']
  });
});

test('nothing reported is never zero, and a reported zero is', () => {
  const nothing = measure([row({ tokens: null, input: null, cached: null })]);
  assert.deepEqual(read(nothing), {
    passes: ['0%', '1 pass'],
    rework: [null, '0 of 1 request'],
    cache: [null, '0 of 1 request'],
    task: [null, '0 of 1 task']
  });
  const zero = measure([row({ cached: 0 })]);
  assert.deepEqual([read(zero).cache[0], read(zero).rework[0]], ['0%', '0%']);
  // Zero tokens have no share of anything.
  const empty = measure([row({ tokens: 0, input: 0, cached: 0 })]);
  assert.deepEqual(
    [read(empty).cache[0], read(empty).rework[0], read(empty).task[0]],
    [null, null, '0']
  );
});

test('uncounted rework is unknown, not 0%, and so is an uncounted first try', () => {
  const again = { task: 'two', attempt: 2 };
  const missing = { tokens: null };
  assert.equal(read(measure([row(), row({ ...again, ...missing })])).rework[0], null);
  assert.equal(read(measure([row(missing), row(again)])).rework[0], null);
});

test('a task with no saved pass is not taken for a first try', () => {
  const e = measure([row(), row({ task: 'old', attempt: null, tokens: 900 })]);
  assert.deepEqual(read(e).passes, ['0%', '1 of 2 passes']);
  assert.deepEqual(read(e).rework, ['0%', '1 of 2 requests']);
  assert.equal(read(measure([row({ attempt: null })])).passes[0], null);
});

test('groups add up by their counts, and one without measurements leaves the total out', () => {
  const big = [row({ input: 900, cached: 900 }), row({ task: 'two' })];
  const small = [row({ run: 'other', attempt: 2, input: 100, cached: 0 })];
  const all = combine([{ efficiency: measure(big) }, { efficiency: measure(small) }])!;
  assert.deepEqual(all, measure([...big, ...small]));
  assert.equal(combine([{ efficiency: measure(big) }, {}]), undefined);
  assert.equal(combine([]), undefined);
});

test('the report measures workflows and agents, and names no task or run', () => {
  const sent = (over: object) => ({
    ...row(),
    workflow: 'Orchard',
    workflow_id: 'orchard',
    stage: 'Build',
    provider: 'claude',
    purpose: 'chat',
    model: 'sample',
    at: new Date(),
    ok: true,
    output: 20,
    written: null,
    ms: 1,
    ...over
  });
  const usage = byWorkflow([
    sent({ agent: 'Ada', agent_id: 'ada', run: 'secret-run', task: 'secret-task' }),
    sent({ agent: 'Bo', agent_id: 'bo', run: 'secret-run', task: 'secret-two', attempt: 2 }),
    sent({ agent: null, run: null, task: null, attempt: null, workflow: null })
  ] as Parameters<typeof byWorkflow>[0]);
  const [flow] = usage['By Workflow'];
  assert.deepEqual(read(flow.efficiency).passes, ['50%', 'All 2 passes']);
  assert.deepEqual(
    usage['By Agent'].map((g) => [g.name, read(g.efficiency).rework[0]]),
    [
      ['Ada', '0%'],
      ['Bo', '100%']
    ]
  );
  assert.deepEqual(combine(usage['By Workflow']), combine(usage['By Agent']));
  assert.doesNotMatch(JSON.stringify(usage['By Workflow'].map((g) => g.efficiency)), /secret/);
});

test('the card shows coverage, dashes and older reports in words', () => {
  const some = measure([row(), row({ task: 'two', attempt: 2, tokens: null, cached: null })]);
  const text = words([group('Orchard', some)]);
  assert.match(text, /Rework passes 50% All 2 passes/);
  assert.match(text, /Rework tokens – Not measured 1 of 2 requests/);
  assert.match(text, /Input from cache 50% 1 of 2 requests/);
  assert.match(text, /Tokens per task 100 1 of 2 tasks/);
  const old = words([group('Orchard')]);
  assert.match(old, /no efficiency measurements/);
  assert.doesNotMatch(old, /%/);
});

test('a long list starts short and says how many there are', () => {
  const many = Array.from({ length: 8 }, (_, i) => group('Plot ' + i, measure([row()])));
  const text = words(many);
  assert.match(text, /Plot 5/);
  assert.doesNotMatch(text, /Plot 6/);
});
