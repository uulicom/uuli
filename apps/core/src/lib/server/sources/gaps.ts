// What the last read of each scan kind left unread, one key per kind in `read-gaps`. A part may
// name a path or a person, so `gapLine`, the words a prompt may carry, never says it.
import type { Missed, MissedWhy } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { SOURCES } from './index.ts';

/** What one kind's last read missed, and when that read finished. */
export type ReadGap = { kind: string; at: string; missed: Missed[] };

const SETTING = 'read-gaps';

/** Each reason a part went unread, in words that follow "some". */
const WHY_WORDS: Record<MissedWhy, string> = {
  timeout: 'took too long to read',
  cap: 'was past the most Uuli reads at once',
  unreadable: 'could not be opened',
  denied: 'needs your permission'
};

/**
 * Notes what a read of `kind` left unread; an empty list clears it. One statement per kind, so
 * concurrent readers never write over each other.
 */
export async function noteGaps(kind: string, at: string, missed: Missed[]): Promise<void> {
  await (
    await memory()
  ).mergeSetting(SETTING, { [kind]: missed.length ? { kind, at, missed } : null });
}

/** The kinds whose last read was partial, each with what it missed. */
export async function readGaps(): Promise<ReadGap[]> {
  const stored = await (await memory()).getSetting<Record<string, ReadGap | null>>(SETTING);
  return Object.values(stored ?? {}).filter((g) => g !== null);
}

/** One line for a gap: the source and why, never the part, which can name a path or a person. */
export function gapLine(g: ReadGap): string {
  const source = SOURCES.find((s) => s.id === g.kind)?.label ?? g.kind;
  const why = [...new Set(g.missed.map((m) => m.why))].map((w) => `some ${WHY_WORDS[w]}`);
  return `${source}, read in part: ${why.join('; ')}.`;
}
