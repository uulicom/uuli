import type { ContextReport } from '../chats/context.ts';
import { availableTextBytes } from './attachment-limits.ts';
import type { AgentChoice } from '@uuli/contract';
import type { AskInput } from './ask.ts';

export function historyBudget(agent: AgentChoice, input: AskInput) {
  const files = input.attachments ?? [];
  const remaining =
    availableTextBytes(
      agent,
      files.flatMap((f) => (f.picture ? [f.picture] : []))
    ) -
    Buffer.byteLength(input.question ?? '') -
    files.reduce((n, f) => n + Buffer.byteLength(f.text ?? ''), 0);
  // A cold start also needs the sealed background, tool definitions and room for
  // generation. This estimate is never presented as provider telemetry.
  return Math.max(0, Math.floor(remaining / 2));
}

type Line = { role: string; text: string; id?: string; steps?: readonly string[] };
export const historySize = (line: Line) =>
  96 + Buffer.byteLength(line.text) + Buffer.byteLength(JSON.stringify(line.steps ?? []));
export function fitHistory<T extends Line>(history: T[], budget: number) {
  const costs = history.map(historySize);
  if (costs.reduce((a, b) => a + b, 0) <= budget) return history;
  // Keep whole messages. Slicing a number, a permission or a correction can
  // reverse its meaning. Leave space for the original goal and older decisions.
  const keep = new Set<number>();
  const take = (i: number) => {
    if (i < 0 || keep.has(i) || costs[i] > budget) return false;
    keep.add(i);
    budget -= costs[i];
    return true;
  };
  const goal = history[0]?.id?.endsWith(':summary')
    ? 0
    : history.findIndex((t) => t.role === 'you');
  const reserve = Math.floor(budget / 5);
  const newest = history.length - 1;
  if (costs[goal] <= reserve && costs[goal] + costs[newest] <= budget) take(goal);
  for (let i = history.length - 1; i >= 0 && budget > reserve; i--) {
    if (!take(i)) break;
  }
  for (let i = history.length - 1; i >= 0; i--) if (history[i].role === 'you') take(i);
  for (let i = history.length - 1; i >= 0; i--) take(i);
  return history.filter((_, i) => keep.has(i));
}

// Consecutive runs keep per-answer storage small even in very long chats.
export function coverage(
  history: Line[],
  turns: Line[]
): Pick<ContextReport, 'earlier' | 'included' | 'ranges' | 'through'> {
  const counts = { through: history.at(-1)?.id, earlier: history.length, included: turns.length };
  if (history.length === turns.length) return counts;
  const included = new Set(turns);
  const ranges: NonNullable<ContextReport['ranges']> = [];
  let run: (typeof ranges)[number] | undefined;
  for (const line of history) {
    if (!line.id || !included.has(line)) run = undefined;
    else if (run) run.last = line.id;
    else {
      run = { first: line.id, last: line.id };
      ranges.push(run);
    }
  }
  return { ...counts, ranges };
}
