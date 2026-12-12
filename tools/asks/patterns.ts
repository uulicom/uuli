// What Uuli flags in a line, for the user: someone's ask of them, their own promise, and a move or
// a call-off from either. The reader's kinds are the reading, as the app reads them
// (`readOnMac` in processors/commitments.ts): an ask counts only from someone else, a promise only
// from the user.
//
// The patterns the reader was measured against are gone from the app
// (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md). What they flagged stands
// as recorded on 2026-12-08: on every generated line in `data/patterns-lines.json` (train.py's
// budget), and on the hand tests below (evaluate.ts's bar).
import type { AskRead } from '@uuli/models';

export type From = 'me' | 'them';
export type UserKind = 'ask' | 'promise' | 'moved' | 'called_off';
export const USER_KINDS: UserKind[] = ['ask', 'promise', 'moved', 'called_off'];

/** What a line holds for the user, from its text-level kinds and who wrote it. */
export function forUser(from: From, kinds: string[]): Set<UserKind> {
  const out = new Set<UserKind>();
  if (from === 'them' && kinds.includes('ask')) out.add('ask');
  if (from === 'me' && kinds.includes('promise')) out.add('promise');
  if (kinds.includes('moved')) out.add('moved');
  if (kinds.includes('called_off')) out.add('called_off');
  return out;
}

/** What Uuli flags in a line from the reader's read of it. */
export const flags = (from: From, read: AskRead): Set<UserKind> => forUser(from, read.kinds);

/** A count on the hand tests: how many of how many. */
export type Rate = [number, number];

/**
 * The patterns on the hand tests (`data/tests.json`), by language, as recorded on 2026-12-08:
 * found (of the lines that hold something for the user) and wrong (of the lines that hold none),
 * and wrong on other people's lines alone.
 */
export const PATTERNS_ON_TESTS: Record<string, { found: Rate; wrong: Rate }> = {
  en: { found: [21, 31], wrong: [5, 29] },
  es: { found: [7, 19], wrong: [2, 11] },
  fr: { found: [8, 19], wrong: [2, 11] },
  de: { found: [7, 19], wrong: [2, 11] },
  pt: { found: [2, 19], wrong: [0, 11] },
  it: { found: [3, 19], wrong: [0, 11] },
  ja: { found: [0, 19], wrong: [0, 11] },
  zh: { found: [0, 19], wrong: [0, 11] },
  all: { found: [48, 164], wrong: [11, 106] }
};

/** The patterns on the hand tests by kind, found, as recorded on 2026-12-08. */
export const PATTERNS_BY_KIND: Record<UserKind, Rate> = {
  ask: [17, 72],
  promise: [10, 34],
  moved: [14, 33],
  called_off: [7, 25]
};
