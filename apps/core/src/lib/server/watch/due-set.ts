// Who gave a list item its date, read from the `dueBy` field the list's one writer puts on each
// history line that sets a due (`applyChange`), so an answer never says the other person expects
// it then when the user picked the date themselves. Never read from the line's words.
import type { HistoryLine } from './keepers.ts';

/** True when the item's latest date came from the user (on the list, in Change, in a chat). */
export function dueSetByUser(history: readonly HistoryLine[] | null | undefined): boolean {
  const last = [...(history ?? [])].reverse().find((line) => line.dueBy);
  return last?.dueBy === 'you';
}

/**
 * What a list line adds after an item's date when the user set it and someone else is in it. A
 * day the message's own words name is the one it replaced, so an answer never gives it as the date.
 */
export const DUE_SET_MARK =
  " (a date they set on their list, not one anyone asked for; it replaces any day the message's words name)";

/** The mark for one item: only for an item with another person in it whose date the user set. */
export const dueSetMark = (k: { who: string | null; history: readonly HistoryLine[] | null }) =>
  k.who && dueSetByUser(k.history) ? DUE_SET_MARK : '';
