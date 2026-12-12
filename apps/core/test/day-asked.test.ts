import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { dayOf, startOfDay, type UuliEvent } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('day-asked', { scan: true, closeMemory: true });

// Wednesday 25 November 2026, 3 PM on this computer's clock.
const NOW = new Date(2026, 10, 25, 15);

test('an all-day calendar event is a moment at local midnight of its own day, in a zone east or west of Greenwich, old log bodies too', async () => {
  const { memory } = await import('@uuli/memory');
  const { runProcessors } = await import('../src/lib/server/processors/run.ts');
  const { moments } = await import('../src/lib/server/processors/moments.ts');
  const mem = await memory();
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false, cursors: {} });
  const zone = process.env.TZ;
  try {
    for (const tz of ['Asia/Tokyo', 'America/New_York']) {
      process.env.TZ = tz;
      const now = new Date(2026, 10, 26, 12);
      /** An all-day event on Friday 27 November as the calendar source logs it. */
      const logged = (id: string, times: Record<string, string>): UuliEvent => ({
        id: `calendar.live:${tz}:${id}`,
        at: times.start,
        seen: now.toISOString(),
        source: 'calendar.live',
        kind: 'calendar-event',
        handles: ['Home'],
        body: {
          id: `${tz}:${id}`,
          eventId: 1,
          title: `Pottery fair ${id}`,
          ...times,
          allDay: true,
          calendar: 'Home',
          people: 0,
          repeats: false,
          call: false,
          cancelled: false
        }
      });
      await mem.appendEvents([
        // As the reader logs it now: the day, and its local midnights.
        logged('new', {
          day: '2026-11-27',
          start: startOfDay('2026-11-27').toISOString(),
          end: startOfDay('2026-11-28').toISOString()
        }),
        // A body logged before events carried their day: Calendar's floating Greenwich midnights.
        logged('old', { start: '2026-11-27T00:00:00.000Z', end: '2026-11-28T00:00:00.000Z' })
      ]);
      await runProcessors([moments], { now });
      const rows = await mem.db.query<{ id: string; at: Date }>(
        `select id, at from moments where id like $1 order by id`,
        [`cal:${tz}:%`]
      );
      assert.equal(rows.rows.length, 2, tz);
      for (const r of rows.rows) {
        const at = new Date(r.at);
        assert.deepEqual(
          [at.getDate(), at.getHours(), at.getMinutes()],
          [27, 0, 0],
          `${tz} ${r.id}: ${at.toString()}`
        );
      }
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test('the afternoon of a busy day, asked for by its hours, gets every hour from noon to five', async () => {
  const { memory } = await import('@uuli/memory');
  const { dayContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const db = (await memory()).db;
  // Wednesday 25 November, busy from 8 AM to 10 PM: a long window title every hour.
  for (let h = 8; h < 23; h++)
    await db.query(
      `insert into moments (id, at, source, app, kind, title, detail, minutes) values
       ($1, $2, 'apps', 'Cursor', 'focus', 'Cursor', $3, 50)`,
      [`busy-${h}`, new Date(2026, 10, 25, h, 5).toISOString(), `glaze-${h}.ts ${'x'.repeat(300)}`]
    );
  const asked = { day: dayOf(NOW), hours: [12, 17] as [number, number] };
  const block = await dayContext(await openGate('chat'), asked, true, NOW);
  assert.deepEqual(
    block.hours.map((h) => h.hour),
    [12, 13, 14, 15, 16]
  );
});

// The route rows: Your day as `/api/day` answers it, each on a pinned clock.

interface DayBody {
  day: string;
  today: string;
  current: string;
  moments: { id: string; title: string }[];
  keepers: { title: string }[];
  days: { day: string; n: number }[];
}

/** `/api/day` as the page asks it: for `date`, or with none for the day the user is in now. */
async function askDay(date?: string): Promise<Response> {
  const { GET } = await import('../src/routes/api/day/+server.ts');
  const url = new URL(`http://127.0.0.1/api/day${date === undefined ? '' : `?date=${date}`}`);
  return GET({ url } as Parameters<typeof GET>[0]);
}

/** Moments noted for one row, each `[id, at, kind]`; the returned function takes them out again. */
async function note(rows: [string, Date, string?][]): Promise<() => Promise<void>> {
  const { memory } = await import('@uuli/memory');
  const db = (await memory()).db;
  for (const [id, at, kind = 'visit'] of rows)
    await db.query(
      `insert into moments (id, at, source, kind, title, minutes) values ($1, $2, 'browser', $3, $4, $5)`,
      [id, at.toISOString(), kind, `Noted ${id}`, kind === 'event' ? 30 : null]
    );
  return async () => {
    await db.query(`delete from moments where id = any($1)`, [rows.map(([id]) => id)]);
  };
}

/**
 * Runs `read` with the clock pinned at `now`, after memory has opened and the day route has loaded
 * on the real clock.
 */
async function at<T>(now: Date, read: () => Promise<T>): Promise<T> {
  const { memory } = await import('@uuli/memory');
  await memory();
  await import('../src/routes/api/day/+server.ts');
  mock.timers.enable({ apis: ['Date'], now });
  try {
    return await read();
  } finally {
    mock.timers.reset();
  }
}

test('Your day refuses a date it cannot read and never shows today in its place', async () => {
  for (const date of ['2026-13-40', '2026-02-30', 'tomorrow', '']) {
    const res = await askDay(date);
    assert.equal(res.status, 400, date);
    assert.deepEqual(await res.json(), { error: 'a date as YYYY-MM-DD expected' }, date);
  }
});

test('Your day runs from 4 AM to 4 AM, in a zone east and west of Greenwich and on a clock-change day', async () => {
  const zone = process.env.TZ;
  try {
    for (const [tz, day] of [
      ['Asia/Tokyo', '2026-12-08'],
      ['America/New_York', '2026-12-09'],
      // New York's clocks go back at 2 AM on 1 November, so this user day is 25 hours long.
      ['America/New_York', '2026-10-31']
    ]) {
      process.env.TZ = tz;
      const [y, m, d] = day.split('-').map(Number);
      const local = (date: number, hour: number, minute = 0) =>
        new Date(y, m - 1, date, hour, minute);
      const firstOneThirty = local(d + 1, 1, 30);
      const inside: [string, Date][] = [
        [`${tz}-${day}-from`, local(d, 4)],
        [`${tz}-${day}-1:30`, firstOneThirty],
        [`${tz}-${day}-1:30-again`, new Date(firstOneThirty.getTime() + 3_600_000)],
        [`${tz}-${day}-last`, local(d + 1, 3, 59)]
      ];
      const outside: [string, Date][] = [
        [`${tz}-${day}-before`, local(d, 3, 59)],
        [`${tz}-${day}-next`, local(d + 1, 4)]
      ];
      const forget = await note([...inside, ...outside]);
      try {
        const res = await askDay(day);
        assert.equal(res.status, 200, tz);
        const body = (await res.json()) as DayBody;
        assert.equal(body.day, day, tz);
        assert.deepEqual(
          body.moments.map((x) => x.id),
          inside.map(([id]) => id),
          `${tz} ${day}`
        );
        // The day picker counts the same day: a moment before 4 AM is the day before's.
        assert.equal(body.days.find((x) => x.day === day)?.n, inside.length, `${tz} ${day}`);
      } finally {
        await forget();
      }
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test('at 2 AM the chat, Your day and the menu bar all answer for the day before the calendar date', async () => {
  // Thursday 4 December 2025, 2 AM: the user is still up from Wednesday.
  const now = new Date(2025, 11, 4, 2);
  const forget = await note([['wed-evening', new Date(2025, 11, 3, 20)]]);
  // The night ferry is on the calendar ahead, as the calendar's processor writes it.
  const { nodesAsCalendar } = await import('./claims-seed.ts');
  await nodesAsCalendar(
    [
      {
        id: 'night-ferry',
        label: 'Noted night-ferry',
        at: new Date(2025, 11, 4, 3).toISOString(),
        facts: { invited: false, minutes: 30 }
      }
    ],
    now
  );
  const { readDays } = await import('../src/lib/server/live/read-day-tool.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const menu = await import('../src/routes/api/menu/+server.ts');
  try {
    await at(now, async () => {
      // The chat's AI asks read_day for today by the calendar date; Uuli reads the day Your day shows.
      const chat = await readDays({ from: dayOf(now) }, await openGate('chat'), now);
      assert.ok(
        chat.lines.some((l) => l.text.startsWith('20:00 ')),
        'the chat reads Wednesday evening as today'
      );
      const res = await askDay();
      assert.equal(res.status, 200);
      const body = (await res.json()) as DayBody;
      assert.equal(body.day, '2025-12-03');
      assert.equal(body.current, '2025-12-03');
      // Its day words count from the calendar's date, as Home's and the list's do: Wednesday is
      // "Yesterday" and Thursday "Today", never Thursday "Tomorrow".
      assert.equal(body.today, '2025-12-04');
      assert.deepEqual(
        body.moments.map((x) => x.id),
        ['wed-evening', 'event:ev:night-ferry']
      );
      const lines = await (await menu.GET()).text();
      assert.match(lines, /Next meeting: Noted night-ferry, 3 AM/);
    });
  } finally {
    await forget();
    const { memory } = await import('@uuli/memory');
    await (await memory()).db.query(`delete from calendar_ahead`);
  }
});

test('Kept from this day holds what the order shows: a quiet ask and a dismissed one are left out, an all-day item due that day kept', async () => {
  const { memory } = await import('@uuli/memory');
  const db = (await memory()).db;
  const keeper = (
    id: string,
    title: string,
    found: Date,
    more: { status?: string; about?: object; due_day?: string } = {}
  ) =>
    db.query(
      `insert into keepers (id, kind, title, title_by, found, status, about, due_day)
       values ($1, 'ask', $2, 'them', $3, $4, $5, $6)`,
      [
        id,
        title,
        found.toISOString(),
        more.status ?? 'open',
        more.about ? JSON.stringify(more.about) : null,
        more.due_day ?? null
      ]
    );
  // Monday 15 December 2025: three asks found that day, and one found before it due on it.
  await keeper('kept-live', 'Send the kiln invoice', new Date(2025, 11, 15, 10));
  await keeper('kept-quiet', 'Glaze newsletter', new Date(2025, 11, 15, 11), {
    about: { deadline: null, by: 'ai', stakes: 'low', score: 90 }
  });
  await keeper('kept-dismissed', 'Raffle tickets', new Date(2025, 11, 15, 12), {
    status: 'dismissed'
  });
  await keeper('kept-all-day', 'Pottery fair stall', new Date(2025, 11, 12, 9), {
    due_day: '2025-12-15'
  });
  try {
    const body = await at(new Date(2025, 11, 15, 15), async () => {
      const res = await askDay('2025-12-15');
      assert.equal(res.status, 200);
      return (await res.json()) as DayBody;
    });
    assert.deepEqual(body.keepers.map((k) => k.title).sort(), [
      'Pottery fair stall',
      'Send the kiln invoice'
    ]);
  } finally {
    await db.query(`delete from keepers where id like 'kept-%'`);
  }
});

test("the day ribbon's hour labels never overlap, however narrow the ribbon", async () => {
  const { LABEL_PX, ribbonHours } = await import('../src/lib/day/ribbon.ts');
  assert.deepEqual(ribbonHours(320, 8, 20), [8, 11, 14, 17, 20]);
  for (const width of [120, 320, 640, 1280])
    for (const [from, to] of [
      [8, 20],
      [0, 4],
      [4, 29]
    ]) {
      const hours = ribbonHours(width, from, to);
      assert.equal(hours[0], from, `${width} px, ${from} to ${to}`);
      for (let i = 1; i < hours.length; i++)
        assert.ok(
          ((hours[i] - hours[i - 1]) * width) / (to - from) >= LABEL_PX,
          `${width} px, ${from} to ${to}: ${hours.join(', ')}`
        );
    }
  assert.deepEqual(ribbonHours(60, 8, 20), [8], 'too narrow for two labels: the first alone');
});
