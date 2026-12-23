// What is coming on the calendar: a repeating event of the user's own is an item for each time in
// the next two weeks, so a week's plan holds it; later times are not.
import '../../platform/test/mac-fixtures.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
const { APPLE_EPOCH_OFFSET } = await import('../src/index.ts');
const { calendarScanner } = await import('../src/scanners/calendar.ts');
import { ctxFor, tempHome } from './helpers.ts';

const DAY = 86_400;

test('a weekly event of their own is coming up each time in the next two weeks; a one-off too', async () => {
  const { home, cleanup } = tempHome();
  try {
    const now = new Date(2026, 11, 6, 12);
    const apple = (d: Date) => Math.floor(d.getTime() / 1000) - APPLE_EPOCH_OFFSET;
    // Thursday 10 December, 7 pm, then weekly for eight weeks; a one-off on Tuesday at 11.
    const first = apple(new Date(2026, 11, 10, 19));
    const once = apple(new Date(2026, 11, 8, 11));
    const db = join(home, 'Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb');
    mkdirSync(dirname(db), { recursive: true });
    const weeks = Array.from({ length: 8 }, (_, i) => `(1, ${first + i * 7 * DAY})`).join(', ');
    execFileSync('/usr/bin/sqlite3', [
      db,
      `create table Calendar (ROWID integer primary key, title text);
create table Location (ROWID integer primary key, title text);
create table Participant (ROWID integer primary key, owner_id integer, status integer, is_self integer);
create table CalendarItem (ROWID integer primary key, summary text, start_date real, end_date real, all_day integer,
  calendar_id integer, location_id integer, has_recurrences integer, status integer, last_modified real,
  conference_url text, conference_url_detected text, self_attendee_id integer, organizer_id integer);
create table OccurrenceCache (event_id integer, occurrence_date real, occurrence_start_date real);
insert into Calendar values (1, 'Home');
insert into CalendarItem (ROWID, summary, start_date, end_date, all_day, calendar_id, has_recurrences, status) values
  (1, 'Futsal league', ${first}, ${first + 5_400}, 0, 1, 1, 0),
  (2, 'Pension call', ${once}, ${once + 1_800}, 0, 1, 0, 0);
insert into OccurrenceCache (event_id, occurrence_date) values ${weeks}, (2, ${once});`
    ]);
    const items = await calendarScanner.run(ctxFor(home, [], now, { calendar: true }));
    const coming = items.filter((i) => i.kind === 'upcoming');
    const futsal = coming.filter((i) => i.label === 'Futsal league').map((i) => i.at);
    assert.deepEqual(
      futsal,
      [new Date(2026, 11, 10, 19).toISOString(), new Date(2026, 11, 17, 19).toISOString()],
      'the two times in the next two weeks, no later one'
    );
    assert.ok(coming.some((i) => i.label === 'Pension call'));
    assert.equal(new Set(coming.map((i) => i.key)).size, coming.length, 'one key per time');
  } finally {
    cleanup();
  }
});
