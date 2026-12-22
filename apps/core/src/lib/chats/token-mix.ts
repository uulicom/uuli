import type { Details } from './workflow-activity.ts';
import { percent } from '../ui/format.ts';

type Counts = {
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

// Input already includes both cache reads and writes. Leave missing counts unattributed.
export function tokenMix({ tokens, input, output, cacheRead, cacheWrite }: Counts) {
  const parts = [
    { label: 'Cached', count: cacheRead, tone: 'bg-accent-label' },
    { label: 'Cache write', count: cacheWrite, tone: 'bg-status-busy' },
    { label: 'Fresh input', count: Math.max(0, input - cacheRead - cacheWrite), tone: 'bg-band-1' },
    { label: 'Output', count: output, tone: 'bg-band-2' }
  ];
  const missing = tokens - parts.reduce((sum, p) => sum + p.count, 0);
  if (missing > 0) parts.push({ label: 'Unspecified', count: missing, tone: 'bg-border-strong' });
  return { parts, hit: input ? percent(cacheRead, input) : null };
}

export function runTotals(steps: Details['steps']) {
  const initial = { tokens: 0, ms: 0 },
    rework = { tokens: 0, ms: 0 };
  const total = { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ms: 0 };
  for (const step of steps) {
    const group = step.attempt > 1 ? rework : initial;
    group.tokens += step.tokens;
    group.ms += step.ms;
    total.tokens += step.tokens;
    total.ms += step.ms;
    total.input += step.inputTokens ?? 0;
    total.output += step.outputTokens ?? 0;
    total.cacheRead += step.cacheReadTokens ?? 0;
    total.cacheWrite += step.cacheWriteTokens ?? 0;
  }
  return { ...total, ...tokenMix(total), initial, rework };
}
