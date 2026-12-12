// Where Uuli stands on a care and how it reads, with no memory import, for the picture's pure
// rules. `store.ts` re-exports them.
import type { Care } from './store.ts';

/** Uuli asks about a care from this score. */
export const ASK_AT = 50;
/** Uuli uses a care from this score, without asking. */
export const USE_AT = 85;

/** How often Uuli asks about a guess on the user's time. Only a yes lets time hold work back. */
export const TIME_ASKS = 1;

/** Where Uuli stands on a care: it uses it, it asks about it, or it keeps watching. */
export type Level = 'sure' | 'asking' | 'watching';

export function levelOf(c: Pick<Care, 'status' | 'score' | 'area'>): Level {
  if (c.status === 'confirmed' || c.status === 'adjusted') return 'sure';
  // A guess about their time is asked, never sure: being sure would hold work back unasked.
  if (c.score >= USE_AT && c.area !== 'time') return 'sure';
  return c.score >= ASK_AT ? 'asking' : 'watching';
}

/** The care in the user's terms: their own words when they gave them. */
export function sayCare(c: Pick<Care, 'statement' | 'your_words' | 'answer'>): string {
  if (c.your_words) return c.your_words;
  return c.answer === 'most' ? `${c.statement}, most days` : c.statement;
}
