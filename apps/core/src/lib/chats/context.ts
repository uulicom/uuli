import type { AgentCli } from '@uuli/contract';

export const contextLabels = {
  messages: 'Conversation',
  instructions: 'Instructions',
  tools: 'Tool definitions',
  background: 'Uuli background',
  memory: 'Uuli memory lookups',
  results: 'Other Uuli tool results',
  files: 'Claude memory files',
  skills: 'Skills',
  agents: 'Agents',
  other: 'Unattributed context'
};
export type ContextCounts = Partial<Record<keyof typeof contextLabels, number>>;

// Counts and local references only. Messages are read again under the current rules.
export type ContextReport = {
  provider: AgentCli;
  window?: { used: number; limit: number; categories?: ContextCounts; reserve?: number };
  compacted?: boolean;
  reused?: boolean;
  through?: string;
  earlier: number;
  included: number;
  ranges?: { first: string; last: string }[];
  limited?: boolean;
};

export function remaining({ used, limit }: NonNullable<ContextReport['window']>) {
  return Math.max(0, Math.round(100 * (1 - used / limit)));
}

export type ContextLine = {
  id: string;
  role: string;
  failed?: boolean | string;
  trail?: { carry?: string[] } | null;
};

// A checkpoint changes conversation history only. Keep every later message and
// resolve earlier IDs in this chat, never from a copy of their text.
export function carried<T extends ContextLine>(past: T[]): T[] {
  const boundary = past.findLastIndex((m) => m.trail?.carry !== undefined);
  const ids = new Set(past[boundary]?.trail?.carry);
  return past.filter(
    (m, i) => !m.failed && (i > boundary || (i === boundary && m.role === 'you') || ids.has(m.id))
  );
}

export function contextLines<T extends ContextLine>(lines: T[], report: ContextReport) {
  if (!report.included || !report.through) return [];
  const end = lines.findIndex((line) => line.id === report.through);
  const available = carried(lines.slice(0, end + 1));
  // A retry can carry the checkpoint on the request itself.
  if (lines[end]?.role === 'you' && lines[end]?.trail?.carry) available.pop();
  if (!report.ranges) return available;
  const indexes = new Map(available.map((m, i) => [m.id, i]));
  return report.ranges.flatMap(({ first, last }) => {
    const start = indexes.get(first),
      stop = indexes.get(last);
    return start === undefined || stop === undefined ? [] : available.slice(start, stop + 1);
  });
}
