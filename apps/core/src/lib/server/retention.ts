// How long Uuli keeps other people's words, and the measure of what it holds of them. Nothing
// here deletes.

import { DAY_MS } from '@uuli/contract';

/** Days a message or alert stays part of the day; an older one makes no moment, only a log row. */
export const THEIR_WORDS_DAYS = 2;

/** One stored row holding someone else's words: where it sits, where it came from, and when. */
export interface TheirWordsRow {
  table: string;
  source: string;
  at: string;
  words: string;
}

/** What one table holds of one source's words: rows, bytes, and the oldest row's age. */
export interface TheirWordsLine {
  table: string;
  source: string;
  rows: number;
  bytes: number;
  /** Days from the oldest row to `now`, to one decimal place. */
  oldestDays: number;
}

/** Rows of other people's words counted per table and source, sorted by table, then source. */
export function theirWordsReport(rows: TheirWordsRow[], now: Date): TheirWordsLine[] {
  const groups = new Map<
    string,
    { table: string; source: string; rows: number; bytes: number; oldest: number }
  >();
  for (const r of rows) {
    const key = `${r.table}\u0000${r.source}`;
    const at = new Date(r.at).getTime();
    const g = groups.get(key) ?? {
      table: r.table,
      source: r.source,
      rows: 0,
      bytes: 0,
      oldest: at
    };
    g.rows += 1;
    g.bytes += Buffer.byteLength(r.words, 'utf8');
    g.oldest = Math.min(g.oldest, at);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map(({ oldest, ...g }) => ({
      ...g,
      oldestDays: Math.round(((now.getTime() - oldest) / DAY_MS) * 10) / 10
    }))
    .sort((a, b) => a.table.localeCompare(b.table) || a.source.localeCompare(b.source));
}
