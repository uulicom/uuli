import type { PageVisit } from '#lib/chats/progress.ts';
// What a chat's read tool gives back before the gate: lines in the shape recall's are, so the
// turn numbers them after the prompt's and the chat check reads them like any other line.

import type { PassagePart } from '../gate/types.ts';
import type { Cite, Fenced } from '../recall/prompt.ts';

/** One line a tool read, not yet numbered. */
export interface LiveLine {
  /**
   * `file:~/a.md#L1-60`, `folder:~/a`, `repo:~/a`, `history:<time>`, `change:~/a.md`,
   * `command:<label>`, `calendar:event:<id>`, `list:<id>`, `passage:<id>`. Typed, so a new prefix
   * fails the type check until recall gives it a section (`recall/prompt.ts`).
   */
  cite: Cite;
  /** The line as the AI reads it; a passage's own words go in `passage`. */
  text: string;
  /** The line with stored words, for the gate, when `text` has slots. */
  whole?: string;
  /** What the answer shows as its source. */
  label?: string;
  /** Text not the user's own (a file, a listing, a message): fenced when it leaves. */
  passage?: PassagePart;
  theirs?: Fenced[];
  /** The events and items the line states, for the chat's working set. */
  refs?: string[];
  at?: string;
  mine?: true;
}

/** What one tool call read: its lines under a heading, and Uuli's own words about them. */
export interface LiveRead {
  attachmentPng?: Uint8Array;
  commandSucceeded?: boolean;
  /** Non-file actions can succeed without creating a source line. */
  actionOutcome?: 'changed' | 'read';
  failed?: true;
  refused?: true;
  /** The preview request failed checks before approval or any process changes. */
  launchPrecondition?: true;
  webFailure?: 'timeout' | 'limit' | 'unverified' | 'cancelled';
  /** This call created an approval the user can act on. */
  waiting?: true;
  review?: () => Promise<LiveRead | undefined>;
  appliedFile?: true;
  page?: PageVisit;
  heading: string;
  lines: LiveLine[];
  /** Uuli's own words (a refusal, "more follows"): never data, never judged. */
  notes: string[];
}

/** A read that found nothing to send, with Uuli's own words saying why. */
export const said = (note: string): LiveRead => ({ heading: '', lines: [], notes: [note] });

export const actionResult = (note: string, actionOutcome: 'changed' | 'read'): LiveRead => ({
  ...said(note),
  actionOutcome
});

export const waitingFor = (note: string): LiveRead => ({ ...said(note), waiting: true });

/** "1 line", "3 lines". */
export const lineCount = (n: number): string => `${n} ${n === 1 ? 'line' : 'lines'}`;

/** A line cut to `max` characters, saying it was cut. */
export const cutLine = (l: string, max: number): string =>
  l.length > max ? `${l.slice(0, max - 1)}…` : l;
