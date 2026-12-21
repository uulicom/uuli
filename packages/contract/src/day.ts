// The user's local day: the one rule for every date Uuli stores, reads or shows.
//
// "Local" is this process's time zone (TZ when set, else the system's). A day is a calendar date,
// YYYY-MM-DD, never an instant: an instant falls on different dates in different zones, and an
// all-day date has no time. Day steps count calendar days, never 24 hours (clock changes).
//
// Never cut a date out of `toISOString()` or read one with the `getUTC` getters: both give the
// Greenwich date. The Greenwich reads below are zone-free calendar arithmetic (`isDay`,
// `addDays`, `weekdayOf`) and `floatingDay`, which is Greenwich on purpose. Never
// `new Date(aDay)` (Greenwich midnight): use `startOfDay`.
//
// Date words are built by hand, never from the locale, so every screen says a date the same way.
// Never create a date formatter at module load: it keeps the zone it was made in.

/** A calendar date, YYYY-MM-DD. */
export type Day = `${number}-${number}-${number}`;
/** A calendar month, YYYY-MM. */
export type Month = `${number}-${number}`;
/** When something is due: an all-day date, or an instant written as ISO ending in Z. */
export type Due = { day: Day } | { at: string };
// All-day items follow the calendar at the destination. Timed items stay
// attached to the same instant everywhere.
export function isPastDue(due: Due | null, now: Date, timeZone?: string) {
  if (!due) return false;
  if (timeZone && 'day' in due) return due.day < zonedClockParts(now, timeZone).day;
  return now.getTime() >= dueEnd(due).getTime();
}

/** Where a due falls from now, counted in calendar days. */
export type DueBucket = 'overdue' | 'today' | 'tomorrow' | 'week' | 'later' | 'none';

/**
 * The hour the user's day starts, for grouping only: Your day's notes and "Up late" keep the small
 * hours with the evening before. Every date a person reads, and every day word, is the calendar's.
 */
export const DAY_START_HOUR = 4;

/** The weekday "this week" runs through: Sunday, as `Date.getDay` counts. */
export const WEEK_ENDS = 0;

/** What a reader puts before a past due's `dueWords`: "Was due Tue". */
export const WAS_DUE = 'Was due';

/** An hour and 24 hours in ms. Step over dates with `addDays`: a day can be 23 or 25 hours. */
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** The months by name, January first, as `Date.getMonth` counts them. */
export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
] as const;
/** The weekdays by name, Sunday first, as `Date.getDay` and `weekdayOf` count them. */
export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
] as const;

const DAY_SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (n: number) => String(n).padStart(2, '0');

/** Year, month (1 to 12) and date of a Day. */
function parts(day: Day): [number, number, number] {
  const m = DAY_SHAPE.exec(day);
  if (!m) throw new Error(`Not a day (YYYY-MM-DD): ${day}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** True for a real calendar date written YYYY-MM-DD (so not 2026-02-30). */
export function isDay(value: unknown): value is Day {
  if (typeof value !== 'string') return false;
  const m = DAY_SHAPE.exec(value);
  if (!m) return false;
  // Calendar arithmetic, with no zone in it: Date.UTC only rolls an impossible date over.
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCDate() === Number(m[3]);
}

// The shell may outlive the time zone it started in. Read a fresh formatter
// for explicit zones. Keep ordinary local clock reads cheap.
export function zonedClockParts(at: number | Date, timeZone?: string) {
  const d = new Date(at);
  if (!timeZone)
    return { day: dayOf(d), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() };
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
  const p = Object.fromEntries(fmt.formatToParts(d).map(({ type, value }) => [type, value]));
  return {
    day: (p.year + '-' + p.month + '-' + p.day) as Day,
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    second: Number(p.second)
  };
}

export function zonedClock(at: number | Date, timeZone?: string) {
  const { hour, minute } = zonedClockParts(at, timeZone);
  return clockWords(hour, minute);
}

/** The local day an instant falls on. */
export function dayOf(at: Date | number): Day {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` as Day;
}

/** The local month an instant falls in. */
export function monthOf(at: Date | number): Month {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` as Month;
}

/** True for a calendar month written YYYY-MM. */
export function isMonth(value: unknown): value is Month {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** The instants a local month covers, `from` included and `to` not. */
export function monthBounds(month: Month): { from: Date; to: Date } {
  if (!isMonth(month)) throw new Error(`Not a month (YYYY-MM): ${month}`);
  const [y, m] = month.split('-').map(Number);
  return { from: new Date(y, m - 1, 1), to: new Date(y, m, 1) };
}

/** The instant a local day starts: its midnight on this computer's clock (1 AM if skipped). */
export function startOfDay(day: Day | Date | number): Date {
  const [y, m, d] = parts(typeof day === 'string' ? day : dayOf(day));
  return new Date(y, m - 1, d);
}

/**
 * The instants a calendar day covers, midnight to midnight, `from` included and `to` not: 23 to
 * 25 hours. The user's day, which runs past midnight, is `userDayBounds`.
 */
export function dayBounds(day: Day): { from: Date; to: Date } {
  return { from: startOfDay(day), to: startOfDay(addDays(day, 1)) };
}

/** The day `n` calendar days after `day` (before it when `n` is negative). */
export function addDays(day: Day, n: number): Day {
  const [y, m, d] = parts(day);
  // Calendar arithmetic, with no zone in it.
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}` as Day;
}

/** Calendar days from `from` to `to`: 1 for tomorrow, -1 for yesterday. */
export function daysBetween(from: Day, to: Day): number {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/** The weekday of a day, 0 for Sunday to 6 for Saturday, as `Date.getDay` counts. */
export function weekdayOf(day: Day): number {
  const [y, m, d] = parts(day);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** When the user day `d` falls in began: `DAY_START_HOUR` o'clock, the day before if earlier. */
export function userDayStart(d: Date): Date {
  const start = new Date(d);
  if (d.getHours() < DAY_START_HOUR) start.setDate(start.getDate() - 1);
  start.setHours(DAY_START_HOUR, 0, 0, 0);
  return start;
}

/** Whether two times fall in the same user day (`DAY_START_HOUR` to `DAY_START_HOUR`). */
export function sameUserDay(a: Date, b: Date): boolean {
  return userDayStart(a).getTime() === userDayStart(b).getTime();
}

/**
 * `hour` o'clock on a day's wall clock, read from the date, so a clock change that day moves no
 * other hour (an hour the change skips becomes the one after it).
 */
export function atHour(day: Day, hour: number): Date {
  const [y, m, d] = parts(day);
  return new Date(y, m - 1, d, hour);
}

/**
 * The instants a user day covers, `from` included and `to` not: `DAY_START_HOUR` on its date to
 * `DAY_START_HOUR` on the next. Each end is read from the date, never as `userDayStart` of its
 * midnight, which falls in the user day before. `dayBounds` is the calendar day.
 */
export function userDayBounds(day: Day): { from: Date; to: Date } {
  return { from: atHour(day, DAY_START_HOUR), to: atHour(addDays(day, 1), DAY_START_HOUR) };
}

const NO_DUE = /^(none|null|no date|clear)$/i;
const TIME_SHAPE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * A due written for a machine (an AI or a form): `none`, `null`, `no date` or `clear` is `'none'`;
 * YYYY-MM-DD is a day; YYYY-MM-DDTHH:MM[:SS[.fff]] is a time, local without a zone, an instant
 * with Z or an offset. A midnight time stays a time. Anything else is null: Uuli never reads a day from words.
 */
export function readDue(text: string): Due | 'none' | null {
  const t = text.trim();
  if (NO_DUE.test(t)) return 'none';
  if (isDay(t)) return { day: t };
  const m = TIME_SHAPE.exec(t);
  if (!m) return null;
  const date = m[1];
  const [h, min, s] = [Number(m[2]), Number(m[3]), Number(m[4] ?? 0)];
  if (!isDay(date) || h > 23 || min > 59 || s > 59) return null;
  if (m[6]) return { at: new Date(t).toISOString() };
  // Milliseconds from the fraction's first three digits, as Date reads a zoned time's.
  const ms = Number((m[5] ?? '').slice(0, 3).padEnd(3, '0'));
  const [y, mo, d] = parts(date);
  return { at: new Date(y, mo - 1, d, h, min, s, ms).toISOString() };
}

/** A stored row's two columns, `due` (an instant) and `due_day` (a date), as one due. */
export function dueFrom(at: string | Date | null, day: string | null): Due | null {
  if (day !== null) {
    if (!isDay(day)) throw new Error(`Not a day (YYYY-MM-DD): ${day}`);
    return { day };
  }
  return at === null ? null : { at: new Date(at).toISOString() };
}

/** The local date a due falls on. */
export function dueDay(due: Due): Day {
  return 'day' in due ? due.day : dayOf(new Date(due.at));
}

/** When a due begins: its day's local midnight, or its time. */
export function dueStart(due: Due): Date {
  return 'day' in due ? startOfDay(due.day) : new Date(due.at);
}

/**
 * The instant a due is past: its time, or for a day the midnight that ends it. Every reader of
 * "due" asks this one end; it is never stored.
 */
export function dueEnd(due: Due): Date {
  return 'day' in due ? dayBounds(due.day).to : new Date(due.at);
}

/** Where a due falls from `now`: overdue once `dueEnd` has come, else by calendar days ahead. */
export function dueBucket(due: Due | null, now: Date): DueBucket {
  if (!due) return 'none';
  if (isPastDue(due, now)) return 'overdue';
  const today = dayOf(now);
  const ahead = daysBetween(today, dueDay(due));
  if (ahead <= 0) return 'today';
  if (ahead === 1) return 'tomorrow';
  if (ahead <= (WEEK_ENDS - weekdayOf(today) + 7) % 7) return 'week';
  return 'later';
}

/** The Greenwich date of a floating instant: an all-day start stored as Greenwich midnight. */
export function floatingDay(at: string | Date): Day {
  const d = new Date(at);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` as Day;
}

/** The hour on a 12-hour clock, and whether it is AM or PM. */
function twelveHour(h: number): { hour: number; half: 'AM' | 'PM' } {
  return { hour: h % 12 || 12, half: h < 12 ? 'AM' : 'PM' };
}

/** A time of day alone, in the one date style: "9:12 PM", "5 PM" on the hour. */
export function clock(d: Date): string {
  return clockWords(d.getHours(), d.getMinutes());
}

function clockWords(h: number, m: number) {
  const { hour, half } = twelveHour(h);
  return String(hour) + (m ? ':' + pad(m) : '') + ' ' + half;
}

// A chat can have several messages in the same minute.
export function messageTime(d: Date, now = new Date()): string {
  const { hour, half } = twelveHour(d.getHours());
  const day = dayOf(d);
  const prefix = day === dayOf(now) ? '' : dayWords(day, now) + ', ';
  return prefix + `${hour}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${half}`;
}

/** "23 Nov", with the year after the month only outside the year `now` is in. */
function dayWords(day: Day, now: Date): string {
  const [y, m, d] = parts(day);
  return `${d} ${MONTHS[m - 1].slice(0, 3)}${y === now.getFullYear() ? '' : ` ${y}`}`;
}

/**
 * The one date style: "23 Nov, 9:12 PM", "23 Nov, 5 PM" on the hour, "23 Nov" for a day alone (a
 * `{ day }` due or a YYYY-MM-DD string), and "23 Nov 2025, 9:12 PM" outside the current year.
 */
export function dateWords(at: Date | string | Due, now = new Date()): string {
  if (typeof at === 'string' && isDay(at)) return dayWords(at, now);
  if (typeof at === 'object' && 'day' in at) return dayWords(at.day, now);
  const d = new Date(typeof at === 'object' && 'at' in at ? at.at : at);
  if (Number.isNaN(d.getTime())) throw new Error(`Not a date: ${String(at)}`);
  return `${dayWords(dayOf(d), now)}, ${clock(d)}`;
}

const NEAR_WORDS: Record<number, string> = { [-1]: 'Yesterday', 0: 'Today', 1: 'Tomorrow' };

/**
 * A due as people say it, in calendar days from `now`: "Today, 6 PM", "Tomorrow"; a short weekday
 * 2 to 6 days either way ("Tue, 9 AM"); else `dateWords`. A past due's reader adds `WAS_DUE`.
 */
export function dueWords(due: Due, now: Date): string {
  const ahead = daysBetween(dayOf(now), dueDay(due));
  const time = 'day' in due ? '' : `, ${clock(new Date(due.at))}`;
  if (Math.abs(ahead) <= 1) return `${NEAR_WORDS[ahead]}${time}`;
  if (Math.abs(ahead) < 7) return `${WEEKDAYS[weekdayOf(dueDay(due))].slice(0, 3)}${time}`;
  return dateWords(due, now);
}

/** A month as Uuli says it: "November 2026". */
export function monthWords(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** A day with its short month first and its year: "Sep 1, 2026", as the Memory map shows a fact. */
export function shortDayWords(day: Day): string {
  const [y, m, d] = parts(day);
  return `${MONTHS[m - 1].slice(0, 3)} ${d}, ${y}`;
}

/** The local date of an instant in full: "Sunday, November 29, 2026". */
export function longDayWords(at: Date): string {
  return `${WEEKDAYS[at.getDay()]}, ${MONTHS[at.getMonth()]} ${at.getDate()}, ${at.getFullYear()}`;
}

/**
 * "Sunday, November 29, 2026 at 8:04 PM". Minutes show on the hour too, unlike `clock`, so the
 * eval's mask of it (`TODAY_TIME`) always matches.
 */
export function longDateWords(at: Date): string {
  const { hour, half } = twelveHour(at.getHours());
  return `${longDayWords(at)} at ${hour}:${pad(at.getMinutes())} ${half}`;
}

/** The instant a clock time on a day stands for in a named zone, or null for no such zone. */
export function inZone(day: Day, h: number, m: number, zone: string): Date | null {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return null;
  }
  const [y, mo, d] = day.split('-').map(Number);
  const wanted = Date.UTC(y, mo - 1, d, h, m);
  // The zone's offset at a guess, twice, so a change of clocks between the guess and the answer
  // still lands on the clock time asked for.
  let at = wanted;
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(fmt.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
    const shown = Date.UTC(
      Number(p.year),
      Number(p.month) - 1,
      Number(p.day),
      Number(p.hour),
      Number(p.minute)
    );
    at += wanted - shown;
  }
  return new Date(at);
}
