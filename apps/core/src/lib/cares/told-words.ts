import type { ToldRow } from '#lib/server/learned.ts';
import type { Source, Standing } from '#lib/server/picture/types.ts';
import type { Care } from './cares.ts';

/** The words for what the user told Uuli, shared by What matters, Settings and a chat. */
export const TOLD = {
  /** The section on What matters, and where a chat's Delete says a line stays. */
  heading: 'What you told Uuli',
  /** What a chat says when it kept a line, and how a lesson's toast starts: "Learned: …". */
  learned: 'Learned',
  /** The button on a learned line not yet marked; the switch's line names it. */
  thatsMe: "That's me",
  /** A line marked That's me, on its row, and a care the user confirmed or reworded, on its. */
  saidSo: 'You said so',
  /** A care the user added themselves, on its row. */
  added: 'You added this',
  /** A preference their answers to Uuli's questions formed, on its row. */
  fromAnswers: 'From your answers',
  /** A line the user said is wrong, on its row. */
  saidWrong: "You said this isn't right",
  /** A told line that replaced one of Uuli's, on its row, before what it replaced. */
  corrected: 'Previous wording',
  /** The toast after Remove. */
  removed: "Removed. Uuli won't go by it.",
  /** The toast after Edit. */
  edited: 'Saved. Uuli goes by your new words.'
} as const;

/**
 * Where a care or preference came from, by where its line stands: the one table of origin labels.
 * A line Uuli only guessed has none: its row shows how sure Uuli is instead.
 */
const ORIGINS: Record<Extract<Source, 'care' | 'preference'>, Partial<Record<Standing, string>>> = {
  care: { said: TOLD.added, confirmed: TOLD.saidSo },
  preference: { said: TOLD.fromAnswers, confirmed: TOLD.saidSo }
};

/** Where a picture line came from, as `how_i_work` gives it to the user's AI, or null. */
export function originOf(source: Source, standing: Standing): string | null {
  return source === 'care' || source === 'preference' ? (ORIGINS[source][standing] ?? null) : null;
}

/**
 * Where a care came from, as its row on What matters says it, read the way the picture reads a
 * standing: added or answered is said, reworded or confirmed is confirmed.
 */
export function careOrigin(c: Pick<Care, 'by' | 'status'>): string | null {
  const source = c.by === 'questions' ? 'preference' : 'care';
  if (c.by === 'you' || (c.by === 'questions' && c.status !== 'adjusted'))
    return originOf(source, 'said');
  return c.status === 'confirmed' || c.status === 'adjusted' ? originOf(source, 'confirmed') : null;
}

/**
 * The mark beside Remove on a What you told Uuli row: That's me on an unmarked learned line, else
 * how the user marked it. A corrected line always says so, even the user's own, so it never reads
 * as something they said is true. A row a rule holds has no mark.
 */
export function toldMark(
  r: Pick<ToldRow, 'by' | 'status' | 'held'>
): 'thatsMe' | 'saidSo' | 'saidWrong' | null {
  if (r.held) return null;
  if (r.status === 'corrected') return 'saidWrong';
  if (r.by !== 'chat') return null;
  return r.status === 'confirmed' ? 'saidSo' : 'thatsMe';
}
