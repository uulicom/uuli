// The stretch of time app time is read for, from typed days only: the AI's `app_time` call and the
// MCP server give ISO days, and nothing here reads words
// (docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md). Weeks start on Monday. A
// period counts calendar days from midnight and never reaches past now.
import { addDays, dateWords, dayOf, isDay, startOfDay, weekdayOf, type Day } from '@uuli/contract';

export interface Period {
  /** Inclusive start, local time. */
  from: Date;
  /** Exclusive end: the next day's start, or now for a period that is still going. */
  to: Date;
  /** How to say it: "23 Nov to 29 Nov", "Mondays, 1 Nov to 29 Nov". */
  label: string;
  /** Only these local weekdays count (0 is Sunday). */
  weekdays?: number[];
  /** Said month by month. */
  byMonth?: true;
}

/** The everything period's label. From the epoch; `appTimeFor` moves it to the first day. */
export const EVERYTHING = 'everything Uuli has';

/**
 * A stretch of app time as a caller asks for it, in typed fields: ISO days, never words. The AI
 * fills these in its `app_time` call (`live/read-day-tool.ts`); the MCP server's `app_time` takes
 * the same fields.
 */
export interface PeriodAsked {
  /** The first day, "2026-12-01". */
  from?: string;
  /** The last day, counted whole; `from` when left out, today with `everything`. */
  to?: string;
  /** Only these weekdays count, 0 for Sunday to 6 for Saturday. */
  weekdays?: number[];
  /** Said month by month. */
  byMonth?: boolean;
  /** All the app time Uuli has, up to `to`; `from` is not read. */
  everything?: boolean;
}

/** The day names a repeating period is said with, Sunday first. */
const WEEKDAY_LABELS = [
  'Sundays',
  'Mondays',
  'Tuesdays',
  'Wednesdays',
  'Thursdays',
  'Fridays',
  'Saturdays'
];

/**
 * The period typed fields name, or Uuli's own words for why they name none: a day not written
 * YYYY-MM-DD, a first day after the last or after today, or a weekday outside 0 to 6. App time
 * counts only the past, so a last day after today stops at now. Nothing here reads words.
 */
export function periodBetween(asked: PeriodAsked, now = new Date()): Period | string {
  const today = dayOf(now);
  const days = asked.weekdays ? [...new Set(asked.weekdays)] : undefined;
  if (days && (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)))
    return 'weekdays are numbers from 0 (Sunday) to 6 (Saturday).';
  const last = asked.to ?? (asked.everything ? today : asked.from);
  if (!isDay(last)) return 'to is a day written like 2026-12-01.';
  const end = earlier(startOfDay(addDays(last, 1)), now);
  let from: Date;
  let label: string;
  if (asked.everything) {
    from = new Date(0);
    label = EVERYTHING;
  } else {
    if (!isDay(asked.from)) return 'from is a day written like 2026-12-01.';
    if (asked.from > last) return 'from is after to.';
    if (asked.from > today) return 'App time counts only days gone by and today.';
    from = startOfDay(asked.from);
    const to = last > today ? today : last;
    label =
      asked.from === to
        ? dateWords(to, now)
        : `${dateWords(asked.from, now)} to ${dateWords(to, now)}`;
  }
  return {
    from,
    to: end,
    label: days ? `${days.map((d) => WEEKDAY_LABELS[d]).join(' and ')}, ${label}` : label,
    ...(days ? { weekdays: days } : {}),
    ...(asked.byMonth ? { byMonth: true as const } : {})
  };
}

const mondayOf = (day: Day) => addDays(day, -((weekdayOf(day) + 6) % 7));
const earlier = (a: Date, b: Date) => (a < b ? a : b);

/** The whole week before this one, Monday to Sunday: the person model's last week. */
export function lastWeek(now = new Date()): Period {
  const monday = mondayOf(dayOf(now));
  return { from: startOfDay(addDays(monday, -7)), to: startOfDay(monday), label: 'last week' };
}

/** The day `d` falls on, as Uuli writes a day: "23 Nov", with the year outside `now`'s. */
export function sayDay(d: Date, now: Date): string {
  return dateWords(dayOf(d), now);
}
