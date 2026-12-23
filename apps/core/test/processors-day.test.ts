// The day processors over logged events: the moments of the Day page and the list of asks,
// promises and dates. Events go straight into the log, as a source's read leaves them, and the
// processors run over it with a fixed `now`, far from the real clock, so a clock read that does
// not take `now` shows. Everyone and every conversation here is made up.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { dayOf, type UuliEvent } from '@uuli/contract';
import { os } from '@uuli/platform';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('processors-day', { scan: true, tmp: true });

const { memory } = await import('@uuli/memory');
const { runProcessors, resetProcessor } = await import('#lib/server/processors/run.ts');
const { moments } = await import('#lib/server/processors/moments.ts');
const { messageOf } = await import('#lib/server/sources/messages.ts');
const { commitments } = await import('#lib/server/processors/commitments.ts');
const { dayContext, dayText, keepersContext, withTheirWords } =
  await import('#lib/server/watch/context.ts');
const { openGate } = await import('#lib/server/gate/index.ts');
const { theirWordsReport } = await import('#lib/server/retention.ts');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date('2031-03-14T12:00:00.000Z');
const ago = (ms: number, from = NOW) => new Date(from.getTime() - ms);
const WATCHING = { on: true, pausedUntil: null, aiSort: false, cursors: {} };

const mem = await memory();
const db = mem.db;

beforeEach(async () => {
  await db.query(`delete from events`);
  await db.query(`delete from moments`);
  await db.query(`delete from keepers`);
  await db.query(`delete from guardrails where not builtin`);
  await mem.setSetting('processors', {});
  await mem.setSetting('watch', WATCHING);
});

/** A message event as the messages source logs it; `text` absent once it was taken out. */
function message(
  rowId: string,
  at: Date,
  text: string | undefined,
  who = { conversation: '+15550100', sender: 'Rowan' }
): UuliEvent {
  return {
    id: `messages:imessage:${rowId}`,
    at: at.toISOString(),
    seen: NOW.toISOString(),
    source: 'messages',
    kind: 'message',
    handles: [who.conversation],
    body: {
      app: 'Messages',
      conversation: who.conversation,
      conversationName: who.sender,
      sender: who.sender,
      fromMe: false,
      group: false,
      ...(text === undefined ? {} : { text })
    }
  };
}

/** A calendar event as the calendar source logs it: the whole `CalEvent` in the body. */
function loggedCalendar(
  row: number,
  title: string,
  start: Date,
  opts: { cancelled?: boolean } = {}
): UuliEvent {
  const id = `${row}:${start.toISOString()}`;
  return {
    id: `calendar.live:${id}`,
    at: start.toISOString(),
    seen: NOW.toISOString(),
    source: 'calendar.live',
    kind: 'calendar-event',
    handles: ['Home'],
    body: {
      id,
      eventId: row,
      title,
      start: start.toISOString(),
      end: new Date(start.getTime() + HOUR).toISOString(),
      allDay: false,
      calendar: 'Home',
      people: 0,
      repeats: false,
      call: false,
      cancelled: opts.cancelled ?? false
    }
  };
}

async function logAndRun(events: UuliEvent[], now = NOW) {
  await mem.appendEvents(events);
  await runProcessors([moments, commitments], { now });
}

/** The calendar's events leave the log after each call, so the next read logs the window afresh. */
async function nextCalendarRead(events: UuliEvent[], now: Date) {
  await mem.pruneEvents('calendar-event', await mem.headSeq());
  await logAndRun(events, now);
}

/** The `Msg` a logged message event carries, as the processors read it. */
function msgOf(e: UuliEvent) {
  const m = messageOf(e);
  assert.ok(m);
  return m;
}

const momentIds = async () =>
  (await db.query<{ id: string }>(`select id from moments order by id`)).rows.map((r) => r.id);

test('a first read of Messages backfills by age, with no flag', async () => {
  const person = (n: string) => ({ conversation: `+1555020${n}`, sender: `Person ${n}` });
  const events = [
    message('3301', ago(3 * DAY), 'Could you send me the invoice please?', person('1')),
    message('3302', ago(36 * HOUR), 'Could you book the meeting room please?', person('2')),
    message('3303', ago(12 * HOUR), 'Could you water the plants please?', person('3')),
    message(
      '3304',
      ago(30 * DAY),
      'The harbour festival is on 24 March 2031, see you there',
      person('4')
    )
  ];
  const expectDay = async () => {
    assert.deepEqual(await momentIds(), ['imessage:3302', 'imessage:3303']);
  };

  await logAndRun(events);
  await expectDay();

  // Messages turned on again: the processors start over and a re-read puts the text back.
  await resetProcessor(moments.id);
  await resetProcessor(commitments.id);
  await logAndRun(events);
  await expectDay();
  assert.deepEqual(await mem.getSetting('watch'), WATCHING);
});

test('the day keeps two days of messages and pages, and joins window titles to their stretch', async () => {
  const since = ago(30 * 60_000).getTime();
  const windows = [9, 8, 7, 6, 5, 0.4, 0.1].map((minutes, n) => ({
    id: `apps.front:${since}:${n}` as const,
    at: new Date(since).toISOString(),
    seen: NOW.toISOString(),
    source: 'apps.front',
    kind: 'window',
    handles: [],
    body: { app: 'Code', title: `tide-${n}.ts`, minutes }
  }));
  await logAndRun([
    message('3501', ago(3 * DAY), 'Old news from the harbour'),
    message('3502', ago(HOUR), 'Fresh news from the harbour'),
    {
      id: `browser.visits:${ago(3 * DAY).toISOString()}:old.example`,
      at: ago(3 * DAY).toISOString(),
      seen: NOW.toISOString(),
      source: 'browser.visits',
      kind: 'visit',
      handles: [],
      body: { title: 'An old page', host: 'old.example', browser: 'Safari' }
    },
    {
      id: `browser.visits:${ago(HOUR).toISOString()}:tide.example`,
      at: ago(HOUR).toISOString(),
      seen: NOW.toISOString(),
      source: 'browser.visits',
      kind: 'visit',
      handles: [],
      body: { title: 'Tide tables', host: 'tide.example', browser: 'Safari' }
    },
    {
      id: `apps.front:${since}`,
      at: new Date(since).toISOString(),
      seen: NOW.toISOString(),
      source: 'apps.front',
      kind: 'focus',
      handles: [],
      body: { app: 'Code', minutes: 12.34 }
    },
    ...windows,
    {
      id: 'files.changes:~/Documents/tide-notes.md:2031-03-14T11',
      at: ago(HOUR).toISOString(),
      seen: NOW.toISOString(),
      source: 'files.changes',
      kind: 'file',
      handles: ['~/Documents/tide-notes.md'],
      body: { name: 'tide-notes.md' }
    },
    {
      id: 'agents.sessions:-Users-sam-code-tide:2031-03-14T11',
      at: ago(HOUR).toISOString(),
      seen: NOW.toISOString(),
      source: 'agents.sessions',
      kind: 'agent',
      handles: ['-Users-sam-code-tide'],
      body: { project: 'tide' }
    }
  ]);

  const rows = await db.query<{
    id: string;
    title: string;
    detail: string | null;
    minutes: number | null;
  }>(`select id, title, detail, minutes from moments order by id`);
  assert.deepEqual(rows.rows, [
    {
      id: 'agent:-Users-sam-code-tide:2031-03-14T11',
      title: 'AI coding session in tide',
      detail: 'tide',
      minutes: null
    },
    {
      id: 'file:~/Documents/tide-notes.md:2031-03-14T11',
      title: 'tide-notes.md',
      detail: '~/Documents/tide-notes.md',
      minutes: null
    },
    {
      id: `focus:${since}`,
      title: 'Code',
      detail: `tide-0.ts (9 min) · tide-1.ts (8 min) · tide-2.ts (7 min) · tide-3.ts (6 min) · tide-4.ts (5 min) · tide-5.ts (${os === 'linux' ? '<1' : '1'} min)`,
      minutes: 12.3
    },
    { id: 'imessage:3502', title: 'Rowan', detail: 'Fresh news from the harbour', minutes: null },
    {
      id: `visit:${ago(HOUR).toISOString()}:tide.example`,
      title: 'Tide tables',
      detail: 'tide.example',
      minutes: null
    }
  ]);
});

test('a message whose text is gone makes no moment and no keeper', async () => {
  // A breather's message is never read later, so its logged event never gets its text back.
  await logAndRun([message('3601', ago(HOUR), undefined)]);
  assert.deepEqual(await momentIds(), []);
  assert.equal((await db.query(`select 1 from keepers`)).rows.length, 0);
});

test('a calendar event becomes a moment once it starts within two days, and follows its changes', async () => {
  const soon = loggedCalendar(1, 'Ferry to the island', new Date(NOW.getTime() + DAY));
  const later = loggedCalendar(2, 'Boat inspection', new Date(NOW.getTime() + 3 * DAY));
  await logAndRun([
    soon,
    later,
    loggedCalendar(3, 'Last week', ago(3 * DAY)),
    loggedCalendar(4, 'Called off', new Date(NOW.getTime() + HOUR), { cancelled: true })
  ]);
  assert.deepEqual(await momentIds(), [`cal:${soon.body.id}`]);

  const next = new Date(NOW.getTime() + 1.5 * DAY);
  await nextCalendarRead(
    [{ ...soon, body: { ...soon.body, title: 'Ferry to the island, early boat' } }, later],
    next
  );
  const rows = await db.query<{ id: string; title: string }>(
    `select id, title from moments order by at`
  );
  assert.deepEqual(rows.rows, [
    { id: `cal:${soon.body.id}`, title: 'Ferry to the island, early boat' },
    { id: `cal:${later.body.id}`, title: 'Boat inspection' }
  ]);
});

test('a renamed calendar event loses its meaning vector, and one read again unchanged keeps it', async () => {
  const ferry = loggedCalendar(7, 'Ferry to the island', new Date(NOW.getTime() + DAY));
  const pier = loggedCalendar(8, 'Pier repairs', new Date(NOW.getTime() + 2 * HOUR));
  await logAndRun([ferry, pier]);
  // A vector stands for the words it was made from; any vector will do for this row.
  const vector = `[${Array.from({ length: 384 }, () => 0.1).join(',')}]`;
  await db.query(`update moments set embedding = $1::vector`, [vector]);

  await nextCalendarRead(
    [{ ...ferry, body: { ...ferry.body, title: 'Ferry to the mainland' } }, pier],
    new Date(NOW.getTime() + 2 * 60_000)
  );
  const rows = await db.query<{ id: string; title: string; embedded: boolean }>(
    `select id, title, embedding is not null as embedded from moments order by id`
  );
  assert.deepEqual(rows.rows, [
    { id: `cal:${ferry.body.id}`, title: 'Ferry to the mainland', embedded: false },
    { id: `cal:${pier.body.id}`, title: 'Pier repairs', embedded: true }
  ]);
});

test('day and list prompts keep password examples', async () => {
  // A rule of the user's own is a topic their AI applies: it holds no line here.
  await mem.saveGuardrail({
    id: 'own:ferry',
    kind: 'never_say',
    phrase: 'ferry',
    builtin: false,
    enabled: true
  });
  const at = ago(60_000).toISOString();
  await db.query(
    `insert into moments (id, at, source, kind, title, detail) values
     ('m1', $1, 'browser', 'visit', 'Reset your boats.example password: orchard42', 'boats.example'),
     ('m2', $1, 'browser', 'visit', 'Ferry to the dock', 'dock.example')`,
    [at]
  );
  await db.query(
    `insert into keepers (id, kind, title) values
     ('k1', 'ask', 'Send Wren the wifi password: orchard42'), ('k2', 'ask', 'Pay the ferry deposit')`
  );

  const day = dayText(await dayContext(await openGate('chat'), { day: dayOf(NOW) }, true, NOW));
  assert.match(day, /Ferry to the dock/);
  assert.match(day, /password/i);
  const list = (await keepersContext(await openGate('chat'))).rows.map(withTheirWords).join('\n');
  assert.match(list, /Pay the ferry deposit/);
  assert.match(list, /password/i);
});

test("the words report counts other people's rows, bytes and oldest age per table and source", () => {
  const row = (table: string, source: string, at: Date, words: string) => ({
    table,
    source,
    at: at.toISOString(),
    words
  });
  assert.deepEqual(theirWordsReport([], NOW), []);
  assert.deepEqual(
    theirWordsReport(
      [
        row('moments', 'messages', ago(HOUR), 'See you at the café'),
        row('events', 'messages', ago(12 * HOUR), 'Ferry at nine'),
        row('events', 'notifications', ago(DAY), 'Your parcel is here'),
        row('events', 'messages', ago(30 * DAY + 6 * HOUR), 'Old news')
      ],
      NOW
    ),
    [
      { table: 'events', source: 'messages', rows: 2, bytes: 21, oldestDays: 30.3 },
      { table: 'events', source: 'notifications', rows: 1, bytes: 19, oldestDays: 1 },
      { table: 'moments', source: 'messages', rows: 1, bytes: 20, oldestDays: 0 }
    ]
  );
});
