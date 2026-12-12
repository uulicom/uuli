// The answer to "Same person?". Plain TypeScript, so a test can drive it without the page.

import { Refused, send } from '#lib/api.ts';
import { runSave } from '#lib/ui/undo.ts';

/** One side of a "Same person?" pair, as `/api/people` sends it in `same`. */
export type SamePerson = { id: string; name: string; where: string | null };
export type SamePair = { a: SamePerson; b: SamePerson };

/** The core answers 409 when Uuli's rules (a never-store rule, or the secret check) keep the yes out. */
export const SAME_PERSON_HELD = "Uuli's rules keep it from linking these two.";

/**
 * Sends a yes or a no, and gives the line to show once the pairs are read again: "Merged." with
 * its Undo, the held line, or null. Any other refusal is said through `fail` and answers null.
 */
export async function answerSame(
  pair: SamePair,
  yes: boolean,
  fail: (line: string) => void
): Promise<{ line: string; undo?: () => Promise<unknown> } | null> {
  const body = { same: [pair.a.id, pair.b.id], answer: yes ? 'yes' : 'no' };
  const saved = await runSave(async () => {
    try {
      return await send<{ event?: string | null }>('/api/people', 'POST', body);
    } catch (e) {
      if (e instanceof Refused && e.status === 409) return 'held' as const;
      throw e;
    }
  }, fail);
  if (saved?.value === 'held') return { line: SAME_PERSON_HELD };
  const event = yes ? saved?.value.event : null;
  return event
    ? { line: 'Merged.', undo: () => send('/api/people', 'POST', { undo: event }) }
    : null;
}
