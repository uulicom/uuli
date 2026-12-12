// The reveal lines the user replaced, read through the truth layer for See what I know and kept as
// they change, so every view of a line shows their correction over it (`/api/reveal`'s `lines`).
import type { Observation } from '@uuli/contract';
import { undoTruth } from '#lib/truth/fix.ts';

/** A replaced line, as the core reads it now (`LineNow` in `lib/server/reveal/now.ts`). */
export interface ClaimFix {
  claim: string;
  /** What the user told Uuli in its place, said back to them, or null when they gave no words. */
  words: string | null;
  /** What Uuli kept of it, when they ticked only some sentences. */
  kept: string | null;
  /** The change that replaced it, for Undo. */
  change: number | null;
}

/** One headline sentence as it shows: Uuli's, or what the user told Uuli in its place. */
export interface HeadlinePart {
  text: string;
  told: boolean;
}

export const fixes = $state<{ by: Record<string, ClaimFix>; headline: HeadlinePart[] }>({
  by: {},
  headline: []
});

/** Reads what the user replaced. A failed read leaves the lines as they are. */
export async function loadFixes(): Promise<void> {
  const r = await fetch('/api/reveal').catch(() => null);
  if (!r?.ok) return;
  const j = (await r.json()) as {
    lines?: Record<string, ClaimFix>;
    headline?: HeadlinePart[];
  };
  fixes.by = j.lines ?? {};
  fixes.headline = j.headline ?? [];
}

/** A line as it shows: what the user told Uuli in its place, else what they kept, else Uuli's. */
export function lineText(o: Pick<Observation, 'id' | 'claim'>): string {
  const fix = fixes.by[o.id];
  return fix?.words ?? fix?.kept ?? o.claim;
}

/** Undo: the line stands as Uuli said it again. False when it did not save. */
export async function reopen(o: Pick<Observation, 'id'>): Promise<boolean> {
  const fix = fixes.by[o.id];
  if (!fix) return true;
  if (!fix.change || !(await undoTruth(fix.change))) return false;
  await loadFixes();
  return true;
}
