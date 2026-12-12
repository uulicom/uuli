// The due picker's checks at the moment something is pressed, for its quick choices and its
// calendar control, and the line that says why a press set nothing. The control writes a date and
// time ("2026-11-24T13:06"), which `customDue` sets; a time already past sets nothing. No words are
// read for a day (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md). A quick
// choice was worked out when the picker opened, so it is asked again with `choiceStands` when
// pressed. `dueChoices` offers only the choices `choiceStands` lets through, so the offer and the
// press use one rule. A day with no time is kept as a day, never taken for Greenwich midnight.

import { dayOf, dueEnd, isDay, readDue, type Due } from '@uuli/contract';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The line under the picker while Set is disabled for a time already past, or after a quick
 * choice that had passed when it was pressed.
 */
export const PAST_TIME = 'Pick a time after now.';

/**
 * The next whole minute after `now`, the earliest time the picker may set. A time in the current
 * minute has already begun, so it counts as past.
 */
function nextMinute(now: Date): Date {
  const d = new Date(now);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  return d;
}

/** Whether `at` is before the earliest time the picker may set at `now`. */
function tooEarly(at: Date, now: Date): boolean {
  return at < nextMinute(now);
}

/** What a date and time field holds for `at`: its local date and minute, "2026-11-24T13:06". */
export function fieldValue(at: Date): string {
  return `${dayOf(at)}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/**
 * The time a date and time field's value names, read as the contract reads a due a form gives;
 * null for an empty field, a day with no time, or a value that does not read as a time.
 */
export function fieldTime(value: string): Date | null {
  const due = readDue(value);
  return due && due !== 'none' && 'at' in due ? new Date(due.at) : null;
}

/** The field's `min`: the next whole minute after `now`, as the field writes a time. */
export function customMin(now: Date): string {
  return fieldValue(nextMinute(now));
}

/**
 * What Set sets for the field's value at `now`: its ISO time, or null for an empty field, a value
 * that does not read as a time, or a time before the next whole minute. Set is disabled while
 * this is null, and asks again when pressed, since a time ahead when typed may have passed.
 */
export function customDue(value: string, now: Date): string | null {
  const at = fieldTime(value);
  return at && !tooEarly(at, now) ? at.toISOString() : null;
}

/**
 * Whether a quick choice may still be set when pressed at `now`. The choices are worked out when
 * the picker opens, so "Today, 5 PM" can pass while it is open. "No date" always stands. A day
 * (the asker's own, YYYY-MM-DD) stands until its day ends: read as a time it would be
 * Greenwich midnight, and refused on its own day.
 */
export function choiceStands(iso: string | null, now: Date): boolean {
  if (iso === null) return true;
  if (isDay(iso)) return now < dueEnd({ day: iso });
  return !tooEarly(new Date(iso), now);
}

/**
 * The line under the picker: `PAST_TIME` after a refused quick choice, or while the field holds a
 * time Set would refuse; else null. An empty field reads as no time, so it says nothing.
 */
export function customNote(value: string, now: Date, refused = false): string | null {
  if (refused) return PAST_TIME;
  const at = fieldTime(value);
  return at && tooEarly(at, now) ? PAST_TIME : null;
}

/** Keep a local day intact. A clock change can skip a minute that looks valid on paper. */
export function calendarDue(day: string, time: string | null, now: Date): string | null {
  if (!isDay(day)) return null;
  if (time === null) return choiceStands(day, now) ? day : null;
  const local = day + 'T' + time;
  const instant = customDue(local, now);
  return instant && fieldValue(new Date(instant)) === local ? instant : null;
}
