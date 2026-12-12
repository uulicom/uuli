// What a correction says changed on the line it fixes. The chat's AI gives it as fields of the note
// tool (`live/note-tool.ts` `tagOf`: `fixes` and `changed`), never as a tag read back from the
// answer's prose (docs/decisions/2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md). Older
// stored changes keep the kinds a list item could take (`took-on`, `done`, `title`).
import type { Day } from '@uuli/contract';

/** What a fix says changed. `claim`: only that the line is wrong; the note says what is right. */
export const FIX_KINDS = [
  'claim',
  'time',
  'day',
  'not-going',
  'stopped',
  'took-on',
  'done',
  'title'
] as const;
export type FixKind = (typeof FIX_KINDS)[number];

/** A fix as code checked it. */
export interface FixTag {
  /** The numbered lines it names, counted from 1. */
  lines: number[];
  kind: FixKind;
  /** For `time`, and a `day` that moved to a new time too: the clock time, HH:MM on a 24-hour clock. */
  time?: string;
  /** For `day`: the day. */
  day?: Day;
  /** For `title`: a list item's new words (older stored changes only). */
  title?: string;
}
