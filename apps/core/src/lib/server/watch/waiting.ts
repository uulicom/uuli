// Waiting on them: a state of an item, not a kind. The user has done their part for now and waits
// on someone else (an answer, a scope, a part). The item stays on the list, in its own section, and
// never competes for the user's attention until it is theirs again.
// The list's one writer (`applyChange` in `item-state.ts`) moves an item in and out, as its holder.
// docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md

/** The longest name kept for who an item waits on. */
const WHO_MAX = 80;

/** Who an item waits on, as kept: trimmed and short, '' when no one was named. */
export const waiterOf = (who: string | null | undefined): string =>
  (who ?? '').replace(/\s+/g, ' ').trim().slice(0, WHO_MAX);

/** The history line for a move into Waiting on them, or back to the user. */
export function waitLine(who: string | null, how: string): string {
  if (who === null) return `Yours again: ${how}`;
  return `Waiting on ${who || 'them'}: ${how}`;
}
