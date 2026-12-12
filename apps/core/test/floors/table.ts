// The shape of a floor's table: invented pairs, each labelled match or no match, and the result
// each floor gave on them, recorded beside its value. `floors.calibration.test.ts` reads every
// table with the bundled English model and fails when a value or a result moves without the other
// (docs/decisions/2026-12-09_every-threshold-has-its-table.md). Every pair is invented (rule 7).

/** What a pair tests. */
export type PairKind =
  /** The same thing said again in other words: a match. */
  | 'again'
  /** The same thing in another language: a match. */
  | 'language'
  /** The same thing with typos or slang: a match. */
  | 'typo'
  /** The same person, an unrelated thing: no match. */
  | 'same-person'
  /** A nearby topic, another thing: no match. */
  | 'near-miss';

export interface Pair {
  /** Short and unique across every table. */
  id: string;
  kind: PairKind;
  a: string;
  b: string;
  /** Whether the floor should let this pair through: the two are the one thing it looks for. */
  match: boolean;
}

/** A pair, labelled by its kind: said again, in another language or with typos is a match. */
export const pair = (id: string, kind: PairKind, a: string, b: string): Pair => ({
  id,
  kind,
  a,
  b,
  match: kind === 'again' || kind === 'language' || kind === 'typo'
});

/**
 * How a pair is scored, as the floor's own code compares the two:
 * - `passage`: both sides embedded as stored text;
 * - `query`: `a` embedded as a question, `b` as stored text.
 */
export type Compare = 'passage' | 'query';

/** One floor read on a table, with its value and its result at that value. */
export interface FloorRecord {
  /** The constant's name, as written in its file. */
  name: string;
  /** Its file under `apps/core/src/lib/server/`. */
  file: string;
  /** Its value when the result below was recorded. */
  value: number;
  /** What crossing it does, in plain words. */
  does: string;
  /**
   * Only for a privacy floor: which way it holds more, and the pairs it holds at `value` (for
   * `lower`, the matches at or over it; for `higher`, the non-matches under it, each kept as its
   * own rule). A change that stops holding any of them fails, whatever else is recorded.
   */
  privacy?: { holdsMore: 'lower' | 'higher'; held: string[] };
  /** The result at `value`: the ids of matches under it, and of non-matches at or over it. */
  recorded: { missed: string[]; passed: string[] };
}

export interface FloorTable {
  /** The table's file name, without `.ts`. */
  table: string;
  /** What `a` is, and what `b` is. */
  a: string;
  b: string;
  compare: Compare;
  pairs: Pair[];
  floors: FloorRecord[];
}
