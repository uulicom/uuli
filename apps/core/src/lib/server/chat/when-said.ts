// When something was said, as a line sent to the AI says it, so lines of one day read in the order
// they were said and the newest word wins (docs/decisions/2026-12-08_what-is-settled-in-one-chat-counts-in-every-chat.md).
import { WEEKDAYS, clock, dateWords, dayOf, daysBetween, weekdayOf } from '@uuli/contract';

/**
 * "today, 7:15 PM", "yesterday, 9 AM", "Mon 30 Nov, 9 AM" within the week, "Mon 16 Nov" before.
 * Read in the user's own clock and zone.
 */
export function whenSaid(at: Date, now: Date): string {
  const day = dayOf(at);
  const back = daysBetween(day, dayOf(now));
  if (back <= 0) return `today, ${clock(at)}`;
  if (back === 1) return `yesterday, ${clock(at)}`;
  const weekday = WEEKDAYS[weekdayOf(day)].slice(0, 3);
  return back < 7 ? `${weekday} ${dateWords(at, now)}` : `${weekday} ${dateWords(day, now)}`;
}
