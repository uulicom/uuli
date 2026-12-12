// What a pressed action or a toast's Undo says when the core refuses it. Plain TypeScript, so a
// test can drive it without rendering a card or the toast.

import { CORRECTION_NOT_SAVED } from '#lib/api.ts';

/** What the window says when Undo did not take back what was done. */
export const UNDO_FAILED = 'That did not undo.';

/** What a chat line says under it when the core refuses its send. */
export const NOT_SENT = 'That did not send. Try again.';

/**
 * What a refused Send now says when what waited still waits for the next turn. It sends on its
 * own, so the words must not ask for it again: a retyped line would send twice.
 */
export const SEND_NOW_WAITS = "Couldn't send now. It will send after this answer.";

/**
 * Runs `run` and, when it throws or rejects, gives `fail` the line to show and answers null, so a
 * refused request is never silent. A success answers `{ value }`.
 */
async function sayIfRefused<T>(
  run: () => T | Promise<T>,
  line: string,
  fail: (line: string) => void
): Promise<{ value: T } | null> {
  try {
    return { value: await run() };
  } catch {
    fail(line);
    return null;
  }
}

/**
 * Runs an Undo, so a slip the person tried to take back is never silently left in place. Like
 * `runSave` it never throws: null means it did not undo and `fail` said so; a success answers
 * `{ value }`, for an Undo whose answer the caller shows (Organize's restored and refused files).
 */
export function runUndo<T>(
  undo: () => T | Promise<T>,
  fail: (line: string) => void
): Promise<{ value: T } | null> {
  return sayIfRefused(undo, UNDO_FAILED, fail);
}

/** Runs a chat line's send; null means it did not send and `fail` said so. */
export function runSend<T>(
  run: () => Promise<T>,
  fail: (line: string) => void
): Promise<{ value: T } | null> {
  return sayIfRefused(run, NOT_SENT, fail);
}

/**
 * Runs an action the person pressed (a list action, a People answer or note). It never throws, so
 * the caller's busy state resets on the next line; null means it did not save and `fail` said so.
 */
export function runSave<T>(
  run: () => Promise<T>,
  fail: (line: string) => void
): Promise<{ value: T } | null> {
  return sayIfRefused(run, CORRECTION_NOT_SAVED, fail);
}
