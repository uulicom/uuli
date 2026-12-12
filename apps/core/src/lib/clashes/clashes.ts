import type { Day } from '@uuli/contract';
import type { SlotAsk } from '#lib/truth/fix.ts';

/** One side of a clash, as `/api/clashes` sends it. */
export interface ClashSide {
  /** The truth layer's id for it: `event:<id>` or `item:<id>`. */
  ref: string;
  title: string;
  at: string;
  source: 'calendar' | 'list';
  /** Its slots left open (two times given), for the card to ask about. */
  asks?: SlotAsk[];
}

/** Two timed things that overlap on one day, and the line that says so. */
export interface ClashView {
  day: Day;
  a: ClashSide;
  b: ClashSide;
  line: string;
}

/** A clash is named by its day and both sides. */
export const clashKey = (c: Pick<ClashView, 'day' | 'a' | 'b'>): string =>
  `${c.day}|${c.a.ref}|${c.b.ref}`;

/**
 * The coming week's clashes as the truth layer holds them, or none when the core cannot say. One
 * the user said is Sorted, or a side they are not going to, is not among them.
 */
export async function loadClashes(): Promise<ClashView[]> {
  try {
    const r = await fetch('/api/clashes');
    return r.ok ? ((await r.json()) as { clashes: ClashView[] }).clashes : [];
  } catch {
    return [];
  }
}
