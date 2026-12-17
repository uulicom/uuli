// The local day, row by row. Every row that names a zone runs in each of them inside this one
// process: Node reads TZ again whenever it is set, so a row sets the zone first and only then
// builds its instants. No row starts a process per zone.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  addDays,
  atHour,
  DAY_START_HOUR,
  dateWords,
  dayBounds,
  dayOf,
  daysBetween,
  dueBucket,
  dueDay,
  dueEnd,
  dueFrom,
  dueStart,
  dueWords,
  floatingDay,
  isDay,
  isMonth,
  longDateWords,
  longDayWords,
  messageTime,
  monthBounds,
  monthOf,
  MONTHS,
  monthWords,
  readDue,
  sameUserDay,
  shortDayWords,
  startOfDay,
  userDayBounds,
  userDayStart,
  WAS_DUE,
  weekdayOf,
  WEEK_ENDS
} from '../src/index.ts';

/** Greenwich, the far east (UTC+14), the far west (UTC-11), and two zones with clock changes. */
const ZONES = [
  'UTC',
  'Pacific/Kiritimati',
  'Pacific/Pago_Pago',
  'America/New_York',
  'America/Santiago'
];

/** Days whose length is not 24 hours. Santiago skips its midnight on 6 September 2026. */
const CLOCK_CHANGES = [
  { zone: 'America/New_York', day: '2026-03-08', hours: 23 },
  { zone: 'America/New_York', day: '2026-11-01', hours: 25 },
  { zone: 'America/Santiago', day: '2026-09-06', hours: 23 }
] as const;

const zoneBefore = process.env.TZ;
afterEach(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

/** Runs a row once in each zone, with the zone set before the row builds anything. */
function inEachZone(row: (zone: string) => void) {
  for (const zone of ZONES) {
    process.env.TZ = zone;
    row(zone);
  }
}

/** A wall-clock time in the zone now set. */
const local = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0, ms = 0) =>
  new Date(y, mo - 1, d, h, mi, s, ms);

test('an instant falls on the local date it shows, to the last millisecond before midnight', () => {
  inEachZone((zone) => {
    assert.equal(dayOf(local(2026, 11, 23, 23, 59, 59, 999)), '2026-11-23', zone);
    assert.equal(dayOf(local(2026, 11, 24)), '2026-11-24', zone);
  });
  process.env.TZ = 'Pacific/Kiritimati';
  assert.equal(dayOf(Date.parse('2026-11-17T22:00:00Z')), '2026-11-18');
  process.env.TZ = 'Pacific/Pago_Pago';
  assert.equal(dayOf(Date.parse('2026-11-18T05:00:00Z')), '2026-11-17');
});

test('messages use local seconds and date earlier days even across midnight', () => {
  inEachZone(() => {
    const now = new Date(2026, 0, 1, 0, 0, 7);
    assert.equal(messageTime(now, now), '12:00:07 AM');
    assert.equal(messageTime(new Date(2025, 11, 31, 23, 59, 58), now), '31 Dec 2025, 11:59:58 PM');
  });
});

test('the last half hour of July is July on the local clock, whatever Greenwich says', () => {
  inEachZone((zone) => {
    assert.equal(monthOf(local(2026, 7, 31, 23, 30)), '2026-07', zone);
    assert.equal(monthOf(local(2026, 8, 1)), '2026-08', zone);
  });
  process.env.TZ = 'Pacific/Pago_Pago';
  const july = monthBounds('2026-07');
  assert.equal(july.from.toISOString(), '2026-07-01T11:00:00.000Z');
  assert.equal(july.to.toISOString(), '2026-08-01T11:00:00.000Z');
  assert.equal(isMonth('2026-07'), true);
  assert.equal(isMonth('2026-13'), false);
  assert.equal(isMonth('2026-07-01'), false);
  assert.throws(() => monthBounds('2026-7' as never), /Not a month/);
});

test('a clock-change day is 23 or 25 hours long, so no hour lands on the wrong day', () => {
  for (const { zone, day, hours } of CLOCK_CHANGES) {
    process.env.TZ = zone;
    const { from, to } = dayBounds(day);
    assert.equal(to.getTime() - from.getTime(), hours * 3_600_000, `${zone} ${day}`);
    assert.equal(dayOf(from), day, `${zone} ${day}`);
    assert.equal(dayOf(new Date(to.getTime() - 1)), day, `${zone} ${day}`);
  }
  process.env.TZ = 'America/Santiago';
  assert.equal(startOfDay('2026-09-06').getHours(), 1, 'the skipped midnight starts the day at 1');
});

test('day steps and gaps count calendar days, across a clock change and a year end', () => {
  for (const { zone, day } of CLOCK_CHANGES) {
    process.env.TZ = zone;
    const before = addDays(day, -1);
    const after = addDays(day, 1);
    assert.equal(addDays(before, 1), day, zone);
    assert.equal(daysBetween(before, after), 2, zone);
    assert.equal(daysBetween(after, before), -2, zone);
  }
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.throws(() => addDays('2026-1-7' as never, 1), /Not a day/);
});

test('the weekday of a date is the same in every zone', () => {
  inEachZone((zone) => {
    assert.equal(weekdayOf('2026-11-24'), 2, zone);
    assert.equal(weekdayOf('2026-11-29'), WEEK_ENDS, zone);
  });
});

test('only a real date written YYYY-MM-DD is a day', () => {
  assert.equal(isDay('2026-11-17'), true);
  assert.equal(isDay('2028-02-29'), true);
  assert.equal(isDay('2026-02-29'), false);
  assert.equal(isDay('2026-02-30'), false);
  assert.equal(isDay('2026-11-17T00:00:00Z'), false);
  assert.equal(isDay('17/11/2026'), false);
  assert.equal(isDay(null), false);
});

test('readDue reads a day, a local time, a zoned time or none, and nothing else', () => {
  inEachZone((zone) => {
    assert.deepEqual(readDue('2026-11-28'), { day: '2026-11-28' }, zone);
    assert.deepEqual(readDue(' 2026-11-28T17:00 '), { at: local(2026, 11, 28, 17).toISOString() });
    assert.deepEqual(readDue('2026-11-28T17:00:30'), {
      at: local(2026, 11, 28, 17, 0, 30).toISOString()
    });
    assert.deepEqual(readDue('2026-11-28T17:00Z'), { at: '2026-11-28T17:00:00.000Z' }, zone);
    assert.deepEqual(readDue('2026-11-28T12:00:00-05:00'), { at: '2026-11-28T17:00:00.000Z' });
    // A midnight time stays a time, never an all-day date.
    assert.deepEqual(readDue('2026-11-28T00:00'), { at: local(2026, 11, 28).toISOString() });
  });
  for (const none of ['none', 'None', 'null', 'no date', 'clear']) {
    assert.equal(readDue(none), 'none', none);
  }
  for (const unread of [
    '2026-02-30',
    '2026-02-30T10:00',
    '2026-11-28T24:00',
    '2026-11-28T17:60',
    '2026-11-28 17:00',
    'Tuesday',
    'tomorrow',
    '28 Nov',
    ''
  ]) {
    assert.equal(readDue(unread), null, unread);
  }
});

test('readDue reads a time with fractions of a second as the instant it names', () => {
  inEachZone((zone) => {
    // What JavaScript's toISOString gives, and what an AI often sends.
    assert.deepEqual(readDue('2026-11-27T17:00:00.000Z'), { at: '2026-11-27T17:00:00.000Z' }, zone);
    assert.deepEqual(
      readDue('2026-11-28T12:00:00.250-05:00'),
      { at: '2026-11-28T17:00:00.250Z' },
      zone
    );
    assert.deepEqual(
      readDue('2026-11-28T17:00:30.5'),
      { at: local(2026, 11, 28, 17, 0, 30, 500).toISOString() },
      zone
    );
  });
  // A fraction belongs to the seconds: with none written, or no digit after the point, it is unread.
  for (const unread of ['2026-11-28T17:00.000Z', '2026-11-28T17:00:00.Z']) {
    assert.equal(readDue(unread), null, unread);
  }
});

test('a stored row gives one due from its two columns', () => {
  assert.deepEqual(dueFrom(new Date('2026-11-28T17:00:00Z'), null), {
    at: '2026-11-28T17:00:00.000Z'
  });
  assert.deepEqual(dueFrom('2026-11-28T12:00:00-05:00', null), { at: '2026-11-28T17:00:00.000Z' });
  assert.deepEqual(dueFrom(null, '2026-11-28'), { day: '2026-11-28' });
  assert.equal(dueFrom(null, null), null);
  assert.throws(() => dueFrom(null, '2026-02-30'), /Not a day/);
});

test("a due's day and start are its local date and that date's midnight, or its instant", () => {
  inEachZone((zone) => {
    assert.equal(dueDay({ day: '2026-11-28' }), '2026-11-28', zone);
    assert.equal(dueDay({ at: local(2026, 11, 28, 23, 30).toISOString() }), '2026-11-28', zone);
    assert.equal(dueStart({ day: '2026-11-28' }).getTime(), startOfDay('2026-11-28').getTime());
    assert.equal(
      dueStart({ at: '2026-11-28T17:00:00.000Z' }).toISOString(),
      '2026-11-28T17:00:00.000Z'
    );
  });
});

test('the user day runs from 4 AM to 4 AM', () => {
  assert.equal(DAY_START_HOUR, 4);
  inEachZone((zone) => {
    assert.equal(sameUserDay(local(2026, 11, 23, 23), local(2026, 11, 24, 1)), true, zone);
    assert.equal(sameUserDay(local(2026, 11, 24, 3, 59), local(2026, 11, 24, 4)), false, zone);
    assert.equal(userDayStart(local(2026, 11, 24, 1)).getTime(), local(2026, 11, 23, 4).getTime());
    assert.equal(userDayStart(local(2026, 11, 24, 4)).getTime(), local(2026, 11, 24, 4).getTime());
  });
});

test("a user day covers its date from 4 AM to 4 AM the next morning, so 00:45 is the day before's", () => {
  inEachZone((zone) => {
    const { from, to } = userDayBounds('2026-11-23');
    assert.equal(from.getTime(), local(2026, 11, 23, DAY_START_HOUR).getTime(), zone);
    assert.equal(to.getTime(), local(2026, 11, 24, DAY_START_HOUR).getTime(), zone);
    // A quarter to one on the 24th is still the 23rd's user day, though not its calendar day.
    const late = local(2026, 11, 24, 0, 45);
    assert.equal(late >= from && late < to, true, zone);
    assert.equal(late < dayBounds('2026-11-23').to, false, zone);
    assert.equal(userDayStart(late).getTime(), from.getTime(), zone);
    assert.equal(userDayStart(new Date(to.getTime() - 1)).getTime(), from.getTime(), zone);
    assert.equal(userDayStart(to).getTime(), to.getTime(), zone);
  });
});

test('a user day across a clock change is 23 or 25 hours, from 4 AM to 4 AM on the wall clock', () => {
  // A change at 2 AM, or Santiago's at midnight, falls in the user day of the date before.
  for (const { zone, day, hours } of CLOCK_CHANGES) {
    process.env.TZ = zone;
    const night = addDays(day, -1);
    const { from, to } = userDayBounds(night);
    assert.equal(to.getTime() - from.getTime(), hours * 3_600_000, `${zone} ${night}`);
    assert.equal(dayOf(from), night, `${zone} ${night}`);
    assert.equal(from.getHours(), DAY_START_HOUR, `${zone} ${night}`);
    assert.equal(dayOf(to), day, `${zone} ${night}`);
    assert.equal(to.getHours(), DAY_START_HOUR, `${zone} ${night}`);
    assert.equal(sameUserDay(from, new Date(to.getTime() - 1)), true, `${zone} ${night}`);
  }
});

test("an hour on a day is that hour on the date's wall clock, on a clock-change day too", () => {
  inEachZone((zone) => {
    assert.equal(atHour('2026-11-26', 17).getTime(), local(2026, 11, 26, 17).getTime(), zone);
  });
  for (const { zone, day } of CLOCK_CHANGES) {
    process.env.TZ = zone;
    const [y, m, d] = day.split('-').map(Number);
    assert.equal(atHour(day, 21).getTime(), local(y, m, d, 21).getTime(), zone);
    assert.equal(atHour(day, 21).getHours(), 21, zone);
  }
});

test('an all-day due is due all of its day and overdue from midnight, in every zone', () => {
  inEachZone((zone) => {
    const thursday = { day: '2026-11-26' } as const;
    assert.equal(dueBucket(thursday, local(2026, 11, 26, 10)), 'today', zone);
    assert.equal(dueBucket(thursday, local(2026, 11, 26, 23, 59, 59, 999)), 'today', zone);
    assert.equal(dueBucket(thursday, local(2026, 11, 27)), 'overdue', zone);
  });
  // The morning after a clock change: the end is that date's first moment on the wall clock.
  for (const { zone, day } of CLOCK_CHANGES) {
    process.env.TZ = zone;
    const end = dueEnd({ day: addDays(day, -1) });
    assert.equal(dayOf(end), day, `${zone} ${day}`);
    assert.equal(end.getTime(), startOfDay(day).getTime(), `${zone} ${day}`);
  }
});

test("a day's due ends at its midnight, read from the date, whatever the hour the user day turns", () => {
  process.env.TZ = 'America/New_York';
  const thursday = { day: '2026-11-26' } as const;
  assert.equal(
    dueEnd(thursday).toISOString(),
    '2026-11-27T05:00:00.000Z',
    'Fri 27 Nov 00:00 local'
  );
  assert.equal(dueBucket(thursday, local(2026, 11, 26, 10)), 'today');
  assert.equal(dueBucket(thursday, local(2026, 11, 27, 3, 59)), 'overdue');
  // At 03:59 on Thursday the calendar says Thursday, so a Thursday due is today's.
  assert.equal(dueBucket(thursday, local(2026, 11, 26, 3, 59)), 'today');
  assert.equal(dueBucket({ day: '2026-11-27' }, local(2026, 11, 26, 3, 59)), 'tomorrow');
});

test('a timed due is overdue the moment its time passes', () => {
  inEachZone((zone) => {
    const six = local(2026, 11, 26, 18);
    const due = { at: six.toISOString() };
    assert.equal(dueEnd(due).getTime(), six.getTime(), zone);
    assert.equal(dueBucket(due, new Date(six.getTime() - 1)), 'today', zone);
    assert.equal(dueBucket(due, new Date(six.getTime() + 1)), 'overdue', zone);
  });
  assert.equal(dueBucket(null, new Date()), 'none');
});

test('this week runs through Sunday, so on Saturday and Sunday nothing after tomorrow is this week', () => {
  inEachZone((zone) => {
    const thursday = local(2026, 11, 26, 10);
    assert.equal(dueBucket({ day: '2026-11-27' }, thursday), 'tomorrow', zone);
    assert.equal(dueBucket({ day: '2026-11-28' }, thursday), 'week', zone);
    assert.equal(dueBucket({ day: '2026-11-29' }, thursday), 'week', zone);
    assert.equal(dueBucket({ day: '2026-11-30' }, thursday), 'later', zone);
    const saturday = local(2026, 11, 28, 10);
    assert.equal(dueBucket({ day: '2026-11-29' }, saturday), 'tomorrow', zone);
    assert.equal(dueBucket({ day: '2026-11-30' }, saturday), 'later', zone);
    const sunday = local(2026, 11, 29, 10);
    assert.equal(dueBucket({ day: '2026-11-30' }, sunday), 'tomorrow', zone);
    assert.equal(dueBucket({ day: '2026-12-01' }, sunday), 'later', zone);
  });
});

test('a floating instant gives the same day in every zone', () => {
  inEachZone((zone) => {
    assert.equal(floatingDay('2026-11-27T00:00:00Z'), '2026-11-27', zone);
    assert.equal(floatingDay(new Date('2026-11-27T00:00:00Z')), '2026-11-27', zone);
  });
});

test('a date reads in one style in every zone and locale: the day, the short month, then the time with AM or PM', () => {
  inEachZone((zone) => {
    const now = local(2026, 11, 26, 10);
    assert.equal(dateWords(local(2026, 11, 23, 21, 12), now), '23 Nov, 9:12 PM', zone);
    assert.equal(dateWords(local(2026, 11, 23, 17).toISOString(), now), '23 Nov, 5 PM', zone);
    assert.equal(dateWords({ day: '2026-11-23' }, now), '23 Nov', zone);
    assert.equal(dateWords('2026-11-23', now), '23 Nov', zone);
    assert.equal(dateWords(local(2025, 11, 23, 21, 12), now), '23 Nov 2025, 9:12 PM', zone);
    assert.equal(dateWords(local(2026, 11, 23, 0, 5), now), '23 Nov, 12:05 AM', zone);
    assert.equal(dateWords(local(2026, 9, 3, 12), now), '3 Sep, 12 PM', zone);

    assert.equal(dueWords({ at: local(2026, 11, 26, 18).toISOString() }, now), 'Today, 6 PM', zone);
    assert.equal(dueWords({ day: '2026-11-26' }, now), 'Today', zone);
    assert.equal(dueWords({ day: '2026-11-27' }, now), 'Tomorrow', zone);
    assert.equal(dueWords({ day: '2026-11-25' }, now), 'Yesterday', zone);
    assert.equal(dueWords({ day: '2026-11-24' }, now), 'Tue', zone);
    assert.equal(dueWords({ day: '2026-11-19' }, now), '19 Nov', zone);
    assert.equal(dueWords({ day: '2026-12-01' }, now), 'Tue', zone);
    assert.equal(dueWords({ at: local(2026, 12, 1, 9).toISOString() }, now), 'Tue, 9 AM', zone);
    assert.equal(dueWords({ day: '2026-12-03' }, now), '3 Dec', zone);
    assert.equal(dueWords({ day: '2027-01-05' }, now), '5 Jan 2027', zone);
    assert.equal(`${WAS_DUE} ${dueWords({ day: '2026-11-24' }, now)}`, 'Was due Tue', zone);
  });
  assert.throws(() => dateWords('not a date'), /Not a date/);
});

test('due words count calendar days, so at 1 AM the day just ended reads Yesterday', () => {
  inEachZone((zone) => {
    const late = local(2026, 11, 26, 1); // Thursday 01:00
    assert.equal(dueWords({ day: '2026-11-25' }, late), 'Yesterday', zone);
    assert.equal(dueWords({ day: '2026-11-26' }, late), 'Today', zone);
    assert.equal(dueWords({ at: local(2026, 11, 26, 9).toISOString() }, late), 'Today, 9 AM');
    assert.equal(dueWords({ day: '2026-11-27' }, late), 'Tomorrow', zone);
  });
});

test('a month reads as its full name and year', () => {
  inEachZone((zone) => {
    assert.equal(monthWords(local(2026, 11, 3)), 'November 2026', zone);
    assert.equal(monthWords(local(2026, 7, 31, 23, 30)), 'July 2026', zone);
  });
});

test('the month names are the twelve, January first, as Date.getMonth counts them', () => {
  assert.deepEqual(MONTHS, [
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
  ]);
});

test('a short day reads its month, date and year from the date it names, in every zone', () => {
  inEachZone((zone) => {
    assert.equal(shortDayWords('2026-09-01'), 'Sep 1, 2026', zone);
    assert.equal(shortDayWords('2026-12-31'), 'Dec 31, 2026', zone);
  });
  assert.throws(() => shortDayWords('2026-9-1'), /Not a day/);
});

test('a long date names the weekday, month, date and year of the local day, and its time with the minutes', () => {
  inEachZone((zone) => {
    assert.equal(longDayWords(local(2026, 11, 29, 20, 4)), 'Sunday, November 29, 2026', zone);
    assert.equal(longDayWords(local(2026, 7, 31, 23, 59)), 'Friday, July 31, 2026', zone);
    assert.equal(
      longDateWords(local(2026, 11, 29, 20, 4)),
      'Sunday, November 29, 2026 at 8:04 PM',
      zone
    );
    assert.equal(
      longDateWords(local(2026, 11, 29, 20)),
      'Sunday, November 29, 2026 at 8:00 PM',
      zone
    );
    assert.equal(
      longDateWords(local(2026, 11, 30, 0, 5)),
      'Monday, November 30, 2026 at 12:05 AM',
      zone
    );
    assert.equal(
      longDateWords(local(2026, 11, 30, 12)),
      'Monday, November 30, 2026 at 12:00 PM',
      zone
    );
  });
});

test('readDue reads only its exact forms: a day in words is never one', () => {
  assert.equal(readDue("I'll send it by Tuesday"), null);
  assert.equal(readDue('Saturday 19 December'), null);
  assert.deepEqual(readDue('2026-12-19'), { day: '2026-12-19' });
});

// One guard for the question "does any file work out its own day". Each rule names what it
// finds, where it looks, and the files allowed to match it, with how many lines and why. An
// allowed file that is gone, or matches on a different number of lines, fails too, so the list
// never outlives what it allows.
type Allowed = { file: string; lines: number; why: string };
type Rule = { finds: string; pattern: RegExp; scope: (file: string) => boolean; allow: Allowed[] };

/** Product code: no test, no fixture. */
const PRODUCT = (f: string) =>
  !/(^|\/)test\//.test(f) && !/\.test\.ts$/.test(f) && !/(^|\/)fixture[^/]*$/.test(f);

const RULES: Rule[] = [
  {
    finds: 'a date cut from Greenwich time',
    pattern:
      /toISOString\(\)\.(slice|substring)\(0, ?(7|10|19)\)|getUTC(FullYear|Month|Date|Day|Hours)\(/,
    scope: PRODUCT,
    allow: [
      {
        file: 'packages/contract/src/day.ts',
        lines: 4,
        why: 'the one home: calendar arithmetic on a date with no zone, and the Greenwich date of a floating instant'
      },
      {
        file: 'packages/funnel/src/scanners/screenshots.ts',
        lines: 1,
        why: 'a local month start written as the Greenwich instant Spotlight reads'
      }
    ]
  },
  {
    finds: 'a screen or route working out its own local day',
    pattern: /toLocaleDateString\('en-CA'\)|setHours|86_?400_?000/,
    scope: (f) =>
      /^apps\/core\/src\/lib\/.+\.svelte$/.test(f) ||
      /^apps\/core\/src\/lib\/(keepers\/[^/]+\.ts|shell\/[^/]+)$/.test(f) ||
      f.startsWith('apps/core/src/routes/(app)/') ||
      /^apps\/core\/src\/routes\/api\/(day|menu)\/[^/]+$/.test(f),
    allow: []
  },
  {
    finds: 'a date formatted outside the one home',
    pattern:
      /toLocale(Date|Time)String\(|Intl\.DateTimeFormat\((?!\)\.resolvedOptions)|toLocaleString\(\s*(undefined|'[^']*')\s*,/,
    scope: (f) => f.startsWith('apps/core/src/lib/') || f.startsWith('apps/core/src/routes/(app)/'),
    allow: [
      {
        file: 'packages/contract/src/day.ts',
        lines: 0,
        why: 'the one home, outside this scan: listed so that moving it fails here'
      },
      {
        file: 'apps/core/src/lib/server/evals/clock.ts',
        lines: 1,
        why: "the eval clock's zone parts, which show no date"
      }
    ]
  }
];

/** Every source file under `root`, as a path from it with forward slashes. */
function sourceFiles(root: string): string[] {
  const out: string[] = [];
  for (const top of ['apps', 'packages']) {
    if (!existsSync(join(root, top))) continue;
    for (const name of readdirSync(join(root, top))) {
      const src = join(root, top, name, 'src');
      if (!existsSync(src)) continue;
      for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' }))
        if (/\.(ts|js|mjs|svelte)$/.test(f))
          out.push(`${top}/${name}/src/${f.split('\\').join('/')}`);
    }
  }
  return out;
}

/** What each rule finds under `root`, and how many files it read. */
function dayFindings(root: string): { finds: string; scanned: number; wrong: string[] }[] {
  const files = sourceFiles(root);
  return RULES.map((rule) => {
    const wrong: string[] = [];
    const matched = new Map<string, number>();
    const scoped = files.filter(rule.scope).sort();
    for (const file of scoped) {
      const lines = readFileSync(join(root, file), 'utf8').split('\n');
      lines.forEach((text, i) => {
        if (!rule.pattern.test(text)) return;
        matched.set(file, (matched.get(file) ?? 0) + 1);
        if (!rule.allow.some((a) => a.file === file))
          wrong.push(`${file}:${i + 1}: ${text.trim()}`);
      });
    }
    for (const a of rule.allow) {
      if (!existsSync(join(root, a.file))) wrong.push(`${a.file}: allowed, but the file is gone`);
      else if ((matched.get(a.file) ?? 0) !== a.lines)
        wrong.push(
          `${a.file}: ${matched.get(a.file) ?? 0} lines match, the allow list says ${a.lines}`
        );
    }
    return { finds: rule.finds, scanned: scoped.length, wrong };
  });
}

test('no product file cuts a date from Greenwich time, works out its own local day on a screen, or formats a date outside the one home', () => {
  const root = join(import.meta.dirname, '..', '..', '..');
  const found = dayFindings(root);
  for (const { finds, scanned } of found) assert.ok(scanned > 0, `${finds}: read no files`);
  assert.deepEqual(
    found.flatMap(({ finds, wrong }) => wrong.map((w) => `${finds}: ${w}`)),
    []
  );
});

test('the day guard catches a planted line for each rule, and an allowed file that is gone', () => {
  const root = mkdtempSync(join(tmpdir(), 'uuli-day-guard-'));
  try {
    const plant = (file: string, text: string) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), `// planted\n${text}\n`);
    };
    plant('packages/topics/src/month.ts', 'const m = at.toISOString().slice(0, 7);');
    plant(
      'apps/core/src/routes/(app)/home/+page.svelte',
      "const day = now.toLocaleDateString('en-CA');"
    );
    plant('apps/core/src/lib/server/said.ts', 'const words = at.toLocaleDateString();');
    plant(
      'apps/core/src/lib/server/months.ts',
      "const name = at.toLocaleString('en-US', { month: 'long' });"
    );
    // Lines a rule's scope leaves out: a test file, and a server file for the screens' rule.
    plant('packages/topics/test/month.test.ts', 'const m = at.toISOString().slice(0, 7);');
    plant('apps/core/src/lib/server/clock.ts', 'start.setHours(0, 0, 0, 0);');
    // An allowed file that matches on one more line than the list allows.
    plant(
      'apps/core/src/lib/server/evals/clock.ts',
      "const a = new Intl.DateTimeFormat('en-US');\nconst b = new Intl.DateTimeFormat('en-GB');"
    );
    const [greenwich, screens, style] = dayFindings(root);
    assert.deepEqual(greenwich.wrong, [
      'packages/topics/src/month.ts:2: const m = at.toISOString().slice(0, 7);',
      'packages/contract/src/day.ts: allowed, but the file is gone',
      'packages/funnel/src/scanners/screenshots.ts: allowed, but the file is gone'
    ]);
    assert.deepEqual(screens.wrong, [
      "apps/core/src/routes/(app)/home/+page.svelte:2: const day = now.toLocaleDateString('en-CA');"
    ]);
    assert.deepEqual(style.wrong, [
      "apps/core/src/lib/server/months.ts:2: const name = at.toLocaleString('en-US', { month: 'long' });",
      'apps/core/src/lib/server/said.ts:2: const words = at.toLocaleDateString();',
      "apps/core/src/routes/(app)/home/+page.svelte:2: const day = now.toLocaleDateString('en-CA');",
      'packages/contract/src/day.ts: allowed, but the file is gone',
      'apps/core/src/lib/server/evals/clock.ts: 2 lines match, the allow list says 1'
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
