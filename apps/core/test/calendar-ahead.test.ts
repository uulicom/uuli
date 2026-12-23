// The calendar ahead: each whole calendar read replaces `calendar_ahead` with every occurrence
// from two days back to 120 days ahead, a weekly event once per week, and Forget on Calendar
// empties it. The calendar is a made-up one; every title is invented.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useAskReader, useEmbedder } from '@uuli/models';
const { calendarDb } = await import('./calendar-db.ts');
import { sameVector } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('calendar-ahead', { scan: true });
process.env.SHELL = '/usr/bin/true';

const { memory } = await import('@uuli/memory');
const { calendarSource } = await import('#lib/server/sources/calendar.ts');
const { readSource } = await import('#lib/server/sources/read.ts');
const { calendarAhead, AHEAD_DAYS } = await import('#lib/server/processors/calendar-ahead.ts');
const { PROCESSORS } = await import('#lib/server/processors/index.ts');
const { forget } = await import('#lib/server/forget.ts');
const { eventRefOf } = await import('#lib/server/truth/linked-event.ts');

before(() => useEmbedder(sameVector));
after(() => {
  useEmbedder(null);
  useAskReader(null);
});

const DAY = 86_400_000;
const NOW = new Date();
const at = (days: number, hours = 0) => new Date(NOW.getTime() + days * DAY + hours * 3_600_000);
const CALENDAR_ON: AccessChoice = {
  sources: {},
  folders: [],
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, calendar: true }
};
const home = process.env.UULI_SCAN_HOME!;

test('the processor is in the one list', () => {
  assert.ok(PROCESSORS.includes(calendarAhead));
});

test('a read keeps every occurrence in the window, a weekly event once per week', async () => {
  const mem = await memory();
  await mem.setSetting('access', CALENDAR_ON);
  calendarDb(home, [
    // 26 weeks from tomorrow: those past 120 days are left for a later read.
    { title: 'Choir practice', at: at(1, 2), place: 'Hall B', weeks: 26 },
    { title: 'Boiler service', at: at(3) },
    { title: 'Long gone', at: at(-3) },
    { title: 'Far off', at: at(AHEAD_DAYS + 5) }
  ]);
  await readSource(calendarSource, { now: NOW, processors: [calendarAhead] });

  const rows = await mem.calendarAhead({ from: at(-10), to: at(400) });
  const choir = rows.filter((r) => r.title === 'Choir practice');
  // Week w starts 1 day, 2 hours and w weeks from now; the window ends 120 days from the read.
  const weeksInWindow = Array.from({ length: 26 }, (_, w) => at(1 + 7 * w, 2)).filter(
    (d) => d.getTime() < NOW.getTime() + AHEAD_DAYS * DAY
  ).length;
  assert.equal(choir.length, weeksInWindow);
  assert.equal(new Set(choir.map((r) => r.series)).size, 1, 'one series');
  assert.ok(choir[0].series, 'a repeating event names its series');
  assert.deepEqual(
    choir.map((r) => Date.parse(r.at) - Date.parse(choir[0].at)),
    choir.map((_, i) => i * 7 * DAY)
  );
  assert.equal(choir[0].location, 'Hall B');
  const boiler = rows.find((r) => r.title === 'Boiler service');
  assert.equal(boiler?.series, null, 'a one-off has no series');
  assert.equal(
    rows.some((r) => r.title === 'Long gone' || r.title === 'Far off'),
    false
  );
  const read = await mem.calendarRead();
  assert.ok(read);
  assert.equal(Date.parse(read.to) - Date.parse(read.readAt), AHEAD_DAYS * DAY);
});

test('the next whole read replaces the last, so a deleted event is gone', async () => {
  const mem = await memory();
  calendarDb(home, [{ title: 'Choir practice', at: at(1, 2), place: 'Hall B', weeks: 2 }]);
  await readSource(calendarSource, {
    now: new Date(NOW.getTime() + 60_000),
    processors: [calendarAhead]
  });
  const rows = await mem.calendarAhead({ from: at(-10), to: at(400) });
  assert.deepEqual(
    rows.map((r) => r.title),
    ['Choir practice', 'Choir practice']
  );
});

test('the calendar keeps code examples in event titles', async () => {
  const mem = await memory();
  calendarDb(home, [
    { title: 'Print the backup codes: 51349382', at: at(1, 2), weeks: 2 },
    { title: 'Boiler service', at: at(3) }
  ]);
  await readSource(calendarSource, {
    now: new Date(NOW.getTime() + 120_000),
    processors: [calendarAhead]
  });
  assert.deepEqual(
    (await mem.calendarAhead({ from: at(-10), to: at(400) })).map((r) => r.title),
    ['Print the backup codes: 51349382', 'Boiler service', 'Print the backup codes: 51349382']
  );
});

test('Forget on Calendar empties the calendar ahead and forgets its read', async () => {
  const mem = await memory();
  calendarDb(home, [{ title: 'Boiler service', at: at(3) }]);
  await readSource(calendarSource, {
    now: new Date(NOW.getTime() + 180_000),
    processors: PROCESSORS
  });
  assert.equal((await mem.calendarAhead({ from: at(-10), to: at(400) })).length, 1);
  const counts = await forget('calendar');
  assert.equal(counts.calendar, 1);
  assert.equal((await mem.calendarAhead({ from: at(-10), to: at(400) })).length, 0);
  assert.equal(await mem.calendarRead(), null);
});

test('a read that finds nothing in the window still empties what the last read kept', async () => {
  const mem = await memory();
  calendarDb(home, [{ title: 'Kiln firing', at: at(4) }]);
  await readSource(calendarSource, {
    now: new Date(NOW.getTime() + 240_000),
    processors: [calendarAhead]
  });
  assert.equal((await mem.calendarAhead({ from: at(-10), to: at(400) })).length, 1);
  calendarDb(home, []);
  await readSource(calendarSource, {
    now: new Date(NOW.getTime() + 300_000),
    processors: [calendarAhead]
  });
  assert.equal((await mem.calendarAhead({ from: at(-10), to: at(400) })).length, 0);
  const read = await mem.calendarRead();
  assert.equal(read?.readAt, new Date(NOW.getTime() + 300_000).toISOString());
});

test('each occurrence carries the Memory node the scan keeps for it', async () => {
  const mem = await memory();
  calendarDb(home, [{ title: 'Kiln firing', at: at(4) }]);
  await readSource(calendarSource, {
    now: new Date(NOW.getTime() + 360_000),
    processors: [calendarAhead]
  });
  const [row] = await mem.calendarAhead({ from: at(-10), to: at(400) });
  assert.ok(row.node);
  assert.deepEqual(
    (await mem.calendarAhead({ nodes: [row.node] })).map((r) => r.id),
    [row.id]
  );
});

test('a message read before the next calendar read moves the event its list item names', async () => {
  // The event is found only by id: the list item made from the message, linked to the event, and
  // the new time is that item's due (truth/moved.ts). The ask reader says the line moves a plan.
  const mem = await memory();
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false, cursors: {} });
  const text = 'Kiln firing moved to Friday at 10am, the gas man is late';
  useAskReader(async (t) => ({
    scores: { ask: 0, promise: 0, moved: 1, called_off: 0 },
    kinds: t === text ? ['moved'] : []
  }));
  calendarDb(home, [{ title: 'Kiln firing', at: at(3) }]);
  await readSource(calendarSource, {
    now: new Date(NOW.getTime() + 400_000),
    processors: [calendarAhead]
  });
  const row = (await mem.calendarAhead({ from: at(-1), to: at(10) })).find(
    (r) => r.title === 'Kiln firing'
  );
  assert.ok(row, 'the event is in the calendar ahead');
  const { messageEvent } = await import('#lib/server/sources/messages.ts');
  const sent = at(-1).toISOString();
  const m = {
    id: 'imessage:kiln-move',
    at: sent,
    fromMe: false,
    text,
    app: 'Messages',
    conversation: '+15550177',
    conversationName: 'Wren Abiodun',
    group: false,
    sender: 'Wren Abiodun'
  };
  await mem.appendEvents([messageEvent(m, sent)]);
  await mem.upsertPassages([
    {
      id: `msg:${m.id}`,
      source: 'messages',
      kind: 'message',
      item: `messages:${m.id}`,
      title: 'Messages, with Wren Abiodun',
      text: m.text,
      at: sent,
      from_me: false,
      who: 'Wren Abiodun',
      conversation: m.conversation,
      app: 'Messages'
    }
  ]);
  // The item the sorter made from the message, with the day it gave, linked to the event by id.
  await mem.db.query(
    `insert into keepers (id, kind, title, who, status, due, evidence, title_by, event_ref)
     values ('k:kiln', 'plan', 'Kiln firing', 'Wren Abiodun', 'open', $1, $2::jsonb, 'them', $3)`,
    [at(5).toISOString(), JSON.stringify([m.id]), eventRefOf(row.id)]
  );
  // The next calendar read reads the last two weeks of messages again for moves.
  await readSource(calendarSource, {
    now: new Date(NOW.getTime() + 420_000),
    processors: [calendarAhead]
  });
  const moved = async () =>
    (await mem.claims({ slots: ['event.start'] })).filter((c) =>
      c.evidence.includes(`messages:${m.id}`)
    );
  const [c] = await moved();
  assert.ok(c, 'the move is kept as a claim on the event');
  assert.match(c.subject, /^event:/);
  assert.equal(c.force, 'settles');
  // The next read writes nothing more: one claim per message.
  await readSource(calendarSource, {
    now: new Date(NOW.getTime() + 480_000),
    processors: [calendarAhead]
  });
  assert.equal((await moved()).length, 1);
});
