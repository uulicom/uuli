import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { startOfDay } from '@uuli/contract';
import { attributedText, handleKey } from '../src/messages/read.ts';
import { partOfDay } from '../src/scanners/messages.ts';
import { upcomingItem } from '../src/scanners/calendar.ts';
import { CALENDAR_DB, readCalendar, type CalEvent } from '../src/calendar/read.ts';
import { anyWording, noiseText, rng } from '../../../apps/core/test/property/gen.ts';
import { APPLE_EPOCH_OFFSET } from '../src/util/sqlite.ts';
import { inZone, notMac, sqlite, tempHome } from './helpers.ts';

/** A typedstream blob as Messages writes it: the class name, five header bytes, a length, the text. */
function blob(text: string): string {
  const body = Buffer.from(text, 'utf8');
  let len: Buffer;
  if (body.length < 0x80) len = Buffer.from([body.length]);
  else {
    len = Buffer.alloc(3);
    len[0] = 0x81;
    len.writeUInt16LE(body.length, 1);
  }
  return Buffer.concat([
    Buffer.from([0x04, 0x0b]),
    Buffer.from('streamtyped'),
    Buffer.from('NSString'),
    Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b]),
    len,
    body,
    Buffer.from([0x86, 0x84])
  ]).toString('hex');
}

test('attributedText reads a short message', () => {
  assert.equal(attributedText(blob('See you at 5')), 'See you at 5');
});

test('attributedText reads a long message with a two-byte length', () => {
  const long = 'a'.repeat(300) + ' é';
  assert.equal(attributedText(blob(long)), long);
});

test('attributedText refuses a blob without a string', () => {
  assert.equal(attributedText(Buffer.from('nothing here').toString('hex')), null);
  assert.equal(attributedText(''), null);
});

test('handleKey meets Contacts and chats halfway', () => {
  assert.equal(handleKey('+1 (555) 010-2030'), '5550102030');
  assert.equal(handleKey('15550102030'), '5550102030');
  assert.equal(handleKey('Pat@Example.com '), 'pat@example.com');
});

test('partOfDay names the busiest part of the day', () => {
  assert.equal(partOfDay([19, 20, 21, 9]), 'evenings');
  assert.equal(partOfDay([8, 9, 10]), 'mornings');
  assert.equal(partOfDay([23, 0, 1]), 'late at night');
});

/** A timed event of the user's own, at 9 in the morning Greenwich time. */
const ev = (title: string, extra: Partial<Omit<CalEvent, 'allDay' | 'day'>> = {}): CalEvent => ({
  id: '1:0',
  eventId: 1,
  title,
  start: '2026-11-20T09:00:00.000Z',
  end: '2026-11-20T10:00:00.000Z',
  allDay: false,
  calendar: 'Work',
  people: 0,
  repeats: false,
  call: false,
  cancelled: false,
  invited: false,
  ...extra
});

test('an event coming up keeps its title as it is: no wording changes what else it says', () => {
  const r = rng(20261209);
  const shape = upcomingItem(ev('x', { people: 3 }));
  for (let i = 0; i < 300; i++) {
    const title = r.chance(0.5) ? anyWording(r) : noiseText(r);
    const item = upcomingItem(ev(title, { people: 3 }));
    const why = `case ${i}: ${JSON.stringify(title)}`;
    assert.equal(item.label, title, why);
    assert.equal(
      item.text,
      shape.text.replace('"x"', () => `"${title}"`),
      why
    );
    assert.deepEqual(item.facts, shape.facts, why);
  }
});

test('an evening event west of Greenwich is coming up on its own day', () =>
  inZone('America/New_York', () => {
    // 8 PM on the 25th in New York is 1 AM on the 26th in Greenwich.
    const dinner = ev("Dinner at Mia's", {
      start: '2026-11-26T01:00:00.000Z',
      end: '2026-11-26T03:00:00.000Z'
    });
    assert.match(upcomingItem(dinner).text, /^Coming up on 2026-11-25: /);
  }));

test('a coming-up item says whether someone else wrote its title, so it leaves only fenced', () => {
  assert.equal(
    upcomingItem(ev('Quarterly review', { people: 5, invited: true })).facts?.invited,
    true
  );
  assert.equal(upcomingItem(ev('Gym')).facts?.invited, false);
});

const appleSeconds = (iso: string) => Date.parse(iso) / 1000 - APPLE_EPOCH_OFFSET;

/**
 * Calendar's own database, cut to what the reader asks for. Participant 1 is the user, as
 * organiser of event 2; participant 2 is someone else, organiser of event 1. Event 3 has no
 * organiser, as an event the user made alone; event 4 is all day on the 27th, its start stored
 * as Calendar stores it, Greenwich midnight.
 */
function calendarHome(home: string): void {
  const db = join(home, CALENDAR_DB);
  mkdirSync(dirname(db), { recursive: true });
  const at = (iso: string) => appleSeconds(iso);
  const rows: [number, string, string, number, number, number | null][] = [
    [1, 'Quarterly review', '2026-11-25T15:00:00.000Z', 3_600, 0, 2],
    [2, 'Team lunch', '2026-11-25T17:00:00.000Z', 3_600, 0, 1],
    [3, 'Gym', '2026-11-25T19:00:00.000Z', 3_600, 0, null],
    [4, 'Ana in town', '2026-11-27T00:00:00.000Z', 86_400, 1, null]
  ];
  sqlite(
    db,
    `create table Calendar (ROWID integer primary key, title text);
create table Location (ROWID integer primary key, title text);
create table Participant (ROWID integer primary key, owner_id integer, status integer, is_self integer);
create table CalendarItem (ROWID integer primary key, summary text, start_date real, end_date real, all_day integer,
  calendar_id integer, location_id integer, has_recurrences integer, status integer, last_modified real,
  conference_url text, conference_url_detected text, self_attendee_id integer, organizer_id integer);
create table OccurrenceCache (event_id integer, occurrence_date real, occurrence_start_date real);
insert into Calendar values (1, 'Home');
insert into Participant values (1, 2, 2, 1), (2, 1, 2, 0), (3, 1, 2, 1);
${rows
  .map(
    ([id, title, start, len, allDay, organiser]) =>
      `insert into CalendarItem (ROWID, summary, start_date, end_date, all_day, calendar_id, has_recurrences, status, self_attendee_id, organizer_id)
  values (${id}, '${title}', ${at(start)}, ${at(start) + len}, ${allDay}, 1, 0, 1, ${id === 1 ? 3 : 'null'}, ${organiser ?? 'null'});
insert into OccurrenceCache (event_id, occurrence_date) values (${id}, ${at(start)});`
  )
  .join('\n')}`
  );
}

test(
  'an event someone else organised is marked as their invite',
  { skip: notMac('the Mac Calendar store') },
  async () => {
    const { home, cleanup } = tempHome();
    try {
      calendarHome(home);
      const r = await readCalendar(home, new Date('2026-11-24'), new Date('2026-11-29'));
      assert.ok(r.ok);
      assert.deepEqual(
        r.events.map((e) => [e.title, e.invited]),
        [
          ['Quarterly review', true],
          ['Team lunch', false],
          ['Gym', false],
          ['Ana in town', false]
        ]
      );
    } finally {
      cleanup();
    }
  }
);

test(
  'a calendar without the organiser columns still reads, every event fenced as an invite',
  { skip: notMac('the Mac Calendar store') },
  async () => {
    const drops = {
      'no organiser column': 'alter table CalendarItem drop column organizer_id;',
      'no is_self column': 'alter table Participant drop column is_self;',
      'neither column':
        'alter table CalendarItem drop column organizer_id; alter table Participant drop column is_self;'
    };
    for (const [shape, drop] of Object.entries(drops)) {
      const { home, cleanup } = tempHome();
      try {
        calendarHome(home);
        sqlite(join(home, CALENDAR_DB), drop);
        const r = await readCalendar(home, new Date('2026-11-24'), new Date('2026-11-29'));
        assert.ok(r.ok, `${shape}: the read failed`);
        assert.deepEqual(
          r.events.map((e) => [e.title, e.invited]),
          [
            ['Quarterly review', true],
            ['Team lunch', true],
            ['Gym', true],
            ['Ana in town', true]
          ],
          shape
        );
      } finally {
        cleanup();
      }
    }
  }
);

test(
  'an all-day event is its own day, from local midnight, west of Greenwich too',
  { skip: notMac('the Mac Calendar store') },
  () =>
    inZone('America/New_York', async () => {
      const { home, cleanup } = tempHome();
      try {
        calendarHome(home);
        const r = await readCalendar(home, new Date('2026-11-24'), new Date('2026-11-29'));
        assert.ok(r.ok);
        const allDay = r.events.find((e) => e.allDay);
        assert.ok(allDay?.allDay);
        assert.equal(allDay.day, '2026-11-27');
        assert.equal(allDay.start, startOfDay('2026-11-27').toISOString());
        assert.equal(allDay.end, startOfDay('2026-11-28').toISOString());
        assert.match(upcomingItem(allDay).text, /^Coming up on 2026-11-27: /);
      } finally {
        cleanup();
      }
    })
);
