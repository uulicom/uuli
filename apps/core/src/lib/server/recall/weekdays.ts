// Every date a line gives the AI carries its weekday, worked out here on the Mac, so the AI never
// counts one itself (eval 11 gap 3.4, docs/decisions/2026-12-08_say-only-what-is-backed.md). Uuli's
// own lines write a day as 2026-12-10 in places ("noted 2026-12-04", "Coming up on 2026-12-12"):
// each such day gets its short weekday after it, so the words before it read as they did. Other
// people's words are never in these lines (they go fenced, apart), so nobody's words change.
import { isDay, weekdayOf, WEEKDAYS } from '@uuli/contract';

/** A day written as 2026-12-10, not part of a longer date and time or of another number. */
const ISO_DAY = /(?<![\w-])(\d{4}-\d{2}-\d{2})(?![\w-]|T\d)/g;
/** A weekday already beside it: "Thu 2026-12-10", "Thursday, 2026-12-10", "2026-12-10 (Thu)". */
const WEEKDAY_BEFORE = /\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s*$/i;
const WEEKDAY_AFTER = /^,?\s*\(?(?:mon|tue|wed|thu|fri|sat|sun)/i;

/** The text with each 2026-12-10 that has no weekday beside it written "2026-12-10 Thu". */
export function withWeekdays(text: string): string {
  return text.replace(ISO_DAY, (whole: string, day: string, at: number) =>
    isDay(day) &&
    !WEEKDAY_BEFORE.test(text.slice(Math.max(0, at - 12), at)) &&
    !WEEKDAY_AFTER.test(text.slice(at + whole.length, at + whole.length + 12))
      ? `${day} ${WEEKDAYS[weekdayOf(day)].slice(0, 3)}`
      : whole
  );
}
