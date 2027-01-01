// Workload efficiency: what workflow requests went to rework, the cache and each task. A ratio uses
// only the requests that reported every count it needs, and says how many that was.
import { formatCompactTokens, formatShare } from '../ui/format.ts';

interface Side {
  requests: number;
  counted: number;
  tokens: number;
}

/** Numbers only, so groups add up. No task, run or chat is named. */
export interface Efficiency {
  requests: number;
  /** Requests on a first pass, and on a later one. A request whose pass was not saved is in neither. */
  first: Side;
  rework: Side;
  /** A task's first try is one pass, and each try after it is another. */
  passes: number;
  reworkPasses: number;
  unknownPasses: number;
  /** Requests that reported both their input and how much of it came from the cache. */
  cacheRequests: number;
  cacheInput: number;
  cacheRead: number;
  tasks: number;
  /** Tasks whose every request in the period reported its tokens. */
  countedTasks: number;
  countedTaskTokens: number;
}

/** The ledger fields this reads. */
export interface EfficiencyRow {
  run: string | null;
  task: string | null;
  attempt: number | null;
  tokens: number | null;
  input: number | null;
  cached: number | null;
}

const side = (): Side => ({ requests: 0, counted: 0, tokens: 0 });
const none = (): Efficiency => ({
  requests: 0,
  first: side(),
  rework: side(),
  passes: 0,
  reworkPasses: 0,
  unknownPasses: 0,
  cacheRequests: 0,
  cacheInput: 0,
  cacheRead: 0,
  tasks: 0,
  countedTasks: 0,
  countedTaskTokens: 0
});

export function measure(rows: EfficiencyRow[]): Efficiency {
  const e = none();
  const passes = new Map<string, number | null>();
  // Null once one of the task's requests has no count.
  const tasks = new Map<string, number | null>();
  for (const { run, task, attempt, tokens, input, cached } of rows) {
    e.requests++;
    if (task) {
      const id = JSON.stringify([run, task]);
      passes.set(JSON.stringify([id, attempt]), attempt);
      const sum = tasks.get(id);
      tasks.set(id, sum === null || tokens === null ? null : (sum ?? 0) + tokens);
    }
    // The orchestrator has no task and never reruns. A task without a pass is unknown.
    if (!task || attempt !== null) {
      const at = (attempt ?? 1) > 1 ? e.rework : e.first;
      at.requests++;
      if (tokens !== null) {
        at.counted++;
        at.tokens += tokens;
      }
    }
    if (tokens !== null && input !== null && cached !== null && cached <= input) {
      e.cacheRequests++;
      e.cacheInput += input;
      e.cacheRead += cached;
    }
  }
  for (const attempt of passes.values()) {
    if (attempt === null) e.unknownPasses++;
    else e.passes++;
    if ((attempt ?? 1) > 1) e.reworkPasses++;
  }
  e.tasks = tasks.size;
  for (const sum of tasks.values()) {
    if (sum === null) continue;
    e.countedTasks++;
    e.countedTaskTokens += sum;
  }
  return e;
}

const NUMBERS = [
  'requests',
  'passes',
  'reworkPasses',
  'unknownPasses',
  'cacheRequests',
  'cacheInput',
  'cacheRead',
  'tasks',
  'countedTasks',
  'countedTaskTokens'
] as const;

/** Every group together. Nothing when one has no measurements, as in an older report. */
export function combine(groups: { efficiency?: Efficiency }[]): Efficiency | undefined {
  const all = none();
  for (const { efficiency: e } of groups) {
    if (!e) return;
    for (const key of NUMBERS) all[key] += e[key];
    for (const key of ['first', 'rework'] as const) {
      all[key].requests += e[key].requests;
      all[key].counted += e[key].counted;
      all[key].tokens += e[key].tokens;
    }
  }
  return groups.length ? all : undefined;
}

export interface Measure {
  id: 'passes' | 'rework' | 'cache' | 'task';
  label: string;
  /** Null when it could not be measured. */
  value: string | null;
  /** How much of the work the value rests on. */
  coverage: string;
  partial: boolean;
}

function covered(n: number, of: number, one: string, many: string) {
  const unit = of === 1 ? one : many;
  if (!of) return 'No ' + many;
  if (n >= of) return (of === 1 ? '' : 'All ') + of.toLocaleString() + ' ' + unit;
  return n.toLocaleString() + ' of ' + of.toLocaleString() + ' ' + unit;
}

export function measures(e: Efficiency): Measure[] {
  const passes = e.passes + e.unknownPasses;
  const counted = e.first.counted + e.rework.counted;
  const tokens = e.first.tokens + e.rework.tokens;
  // With no counts from one side, the share would read 0% or 100% for work nobody measured.
  const bothSides = [e.first, e.rework].every((s) => !s.requests || s.counted);
  const row = (
    id: Measure['id'],
    label: string,
    value: string | null,
    [n, of, one, many]: [number, number, string, string]
  ): Measure => ({
    id,
    label,
    value,
    coverage: covered(n, of, one, many),
    partial: n < of
  });
  return [
    row('passes', 'Rework passes', e.passes ? formatShare(e.reworkPasses, e.passes) : null, [
      e.passes,
      passes,
      'pass',
      'passes'
    ]),
    row(
      'rework',
      'Rework tokens',
      bothSides && tokens ? formatShare(e.rework.tokens, tokens) : null,
      [counted, e.requests, 'request', 'requests']
    ),
    row('cache', 'Input from cache', e.cacheInput ? formatShare(e.cacheRead, e.cacheInput) : null, [
      e.cacheRequests,
      e.requests,
      'request',
      'requests'
    ]),
    row(
      'task',
      'Tokens per task',
      e.countedTasks ? formatCompactTokens(Math.round(e.countedTaskTokens / e.countedTasks)) : null,
      [e.countedTasks, e.tasks, 'task', 'tasks']
    )
  ];
}
