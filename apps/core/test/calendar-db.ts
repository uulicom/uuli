// Calendar's own database in a made-up home, cut to the tables and columns the calendar reader
// asks for. One builder for every test, so a change to what the reader asks for is made once.
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { APPLE_EPOCH_OFFSET } from '@uuli/funnel';

export interface CalendarRow {
  title: string;
  at: Date;
  /** The calendar it is on: Home unless named. */
  calendar?: string;
  place?: string;
  /** A repeating event: this many weekly occurrences, the first at `at`. */
  weeks?: number;
}

export const calendarDbPath = (home: string) =>
  join(home, 'Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb');

/** Replaces the database in `home` whole: one hour-long event per row. Quotes are not escaped. */
export function calendarDb(home: string, rows: CalendarRow[]): void {
  const db = calendarDbPath(home);
  rmSync(db, { force: true });
  mkdirSync(dirname(db), { recursive: true });
  const calendars = [...new Set(['Home', ...rows.map((r) => r.calendar ?? 'Home')])];
  const places = [...new Set(rows.flatMap((r) => (r.place ? [r.place] : [])))];
  const start = (r: CalendarRow) => Math.floor(r.at.getTime() / 1000) - APPLE_EPOCH_OFFSET;
  const item = (r: CalendarRow, i: number) => {
    const place = r.place ? places.indexOf(r.place) + 1 : 'null';
    const calendar = calendars.indexOf(r.calendar ?? 'Home') + 1;
    return `(${i + 1}, '${r.title}', ${start(r)}, ${start(r) + 3_600}, 0, ${calendar}, ${place}, ${r.weeks ? 1 : 0}, 1)`;
  };
  // Calendar's own occurrence cache: one row per occurrence, a repeating event's every week.
  const occurrences = rows.flatMap((r, i) =>
    Array.from({ length: r.weeks ?? 1 }, (_, w) => `(${i + 1}, ${start(r) + w * 7 * 86_400})`)
  );
  const calendar = new DatabaseSync(db);
  try {
    calendar.exec(`create table Calendar (ROWID integer primary key, title text);
create table Location (ROWID integer primary key, title text);
create table Participant (ROWID integer primary key, owner_id integer, status integer, is_self integer);
create table CalendarItem (ROWID integer primary key, summary text, start_date real, end_date real, all_day integer,
  calendar_id integer, location_id integer, has_recurrences integer, status integer, last_modified real,
  conference_url text, conference_url_detected text, self_attendee_id integer, organizer_id integer);
create table OccurrenceCache (event_id integer, occurrence_date real, occurrence_start_date real);
${calendars.map((c, i) => `insert into Calendar values (${i + 1}, '${c}');`).join('\n')}
${places.map((p, i) => `insert into Location values (${i + 1}, '${p}');`).join('\n')}
${rows.length ? `insert into CalendarItem (ROWID, summary, start_date, end_date, all_day, calendar_id, location_id, has_recurrences, status) values\n  ${rows.map(item).join(',\n  ')};` : ''}
${rows.length ? `insert into OccurrenceCache (event_id, occurrence_date) values ${occurrences.join(', ')};` : ''}`);
  } finally {
    calendar.close();
  }
}
