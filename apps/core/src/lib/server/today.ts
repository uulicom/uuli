// The line a prompt to the AI opens with. Apart from ask.ts to avoid an import cycle.
import { here } from './words.ts';
import {
  addDays,
  dateWords,
  dayOf,
  daysBetween,
  longDateWords,
  longDayWords,
  WEEKDAYS,
  weekdayOf,
  type Day
} from '@uuli/contract';

/**
 * What `todayLine` says after the date: it is the user's own date and time, and it wins over any
 * other date the AI is given. The AI app adds a date line of its own before Uuli's prompt, from the
 * real clock in UTC, which can be another day (an eval copy's pinned clock, or late evening west of
 * London): an answer on 3 December once said "today is 7 Dec". The user's own word for the day or
 * the time of day gives way to it too, said plainly: at 3 AM on a Wednesday, "it's Wednesday night"
 * once dropped that morning's shift (eval 11, docs/decisions/2026-12-08_say-only-what-is-backed.md).
 */
export const TODAY_RULE = `This is the user's own date and local time, from their ${here.computer}'s clock. Use it over any other date you were given, including a line from the app you run in that says today's date: that one can be another day. When the user names a day or a time of day this line does not fit ("it's Wednesday night" in the small hours of a Wednesday), go by this line: say so in one short sentence first, and keep what is still ahead today.`;

/**
 * Today's date and time on this Mac's clock, so every time word in an answer rests on a real date.
 * The calendar's date, even after midnight. It overrides a date the AI's own tool adds. One line,
 * and it never names the time zone, which would say where the user is.
 */
export const todayLine = (now: Date): string => `Today: ${longDateWords(now)}. ${TODAY_RULE}`;

/** The day `todayLine` opens with ("Sunday, November 29, 2026"), for the eval's `{today}`. */
export const todayDate = (now: Date): string => longDayWords(now);

/** How many days `daysAhead` names one by one at least, today first, on to that week's Sunday. */
export const DAYS_NAMED = 35;
/** How many whole Monday-to-Sunday weeks it names after those days. */
export const WEEKS_NAMED = 4;

/**
 * The days `daysAhead` names one by one, each as the table writes it ("Thu 10 Dec") with its date:
 * today, then on to the Sunday after `DAYS_NAMED` days. A chat's fix tag copies a day from here.
 */
export function namedDays(now: Date): { said: string; day: Day }[] {
  const today = dayOf(now);
  const last = addDays(today, DAYS_NAMED - 1);
  const sunday = addDays(last, (7 - weekdayOf(last)) % 7);
  return Array.from({ length: daysBetween(today, sunday) + 1 }, (_, i) => {
    const day = addDays(today, i);
    return { said: sayDay(day, now), day };
  });
}

const sayDay = (d: Day, now: Date) => `${WEEKDAYS[weekdayOf(d)].slice(0, 3)} ${dateWords(d, now)}`;

/**
 * The coming days with their weekdays, worked out here so the AI never counts them: at least
 * `DAYS_NAMED` one by one, to a Sunday, then `WEEKS_NAMED` weeks, Monday to Sunday. One line.
 */
export function daysAhead(now: Date): string {
  const days = namedDays(now);
  const named = days.map(
    ({ said }, i) => `${said}${i === 0 ? ' (today)' : i === 1 ? ' (tomorrow)' : ''}`
  );
  const monday = addDays(days[days.length - 1].day, 1);
  const weeks = Array.from({ length: WEEKS_NAMED }, (_, i) => {
    const from = addDays(monday, 7 * i);
    return `${sayDay(from, now)} to ${sayDay(addDays(from, 6), now)}`;
  });
  return (
    `The calendar, to read every weekday and date from, never to count yourself: ${named.join(', ')}. ` +
    `Then week by week, Monday to Sunday: ${weeks.join('; ')}.`
  );
}
