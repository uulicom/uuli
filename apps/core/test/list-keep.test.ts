// What the list keeps from a message, and when it lets an item go: the cut-off a day before Uuli
// first read Messages (nothing older is read: no date is read from words), past plans retiring at
// the end of their user day, and days stored as days. Every clock is pinned and every row runs in New York, so a day
// that drifts into the evening before, or a 24-hour day across a clock change, shows. The sorter
// is a stand-in: no AI is called. Everyone and every conversation here is made up.
process.env.TZ = 'America/New_York';

import assert from 'node:assert/strict';
import { after, beforeEach, mock, test } from 'node:test';
import type { Day, Due, UuliEvent } from '@uuli/contract';
import type { CalEvent, Msg } from '@uuli/funnel';
import type { SorterResult } from '../src/lib/server/watch/sort.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('list-keep', { scan: true, tmp: true });

/** What the stand-in sorter says of every line it is given, unless `sorterOf` says otherwise. */
let sorterSays: SorterResult = { keep: false };
let sorterOf: ((m: Msg, all: Msg[]) => SorterResult) | null = null;
mock.module('#lib/server/watch/sort.ts', {
  exports: {
    sortWithAgent: async (_agent: unknown, inputs: { msg: Msg }[]) =>
      new Map(
        inputs.map((x) => [
          x.msg,
          sorterOf
            ? sorterOf(
                x.msg,
                inputs.map((i) => i.msg)
              )
            : sorterSays
        ])
      )
  }
});

const { memory } = await import('@uuli/memory');
const { runProcessors } = await import('#lib/server/processors/run.ts');
const { moments } = await import('#lib/server/processors/moments.ts');
const { commitments, sortLines } = await import('#lib/server/processors/commitments.ts');
const { messageOf } = await import('#lib/server/sources/messages.ts');
const { lineAs } = await import('#lib/server/watch/extract.ts');
const { answer, ics, keep, noticeChanges, refresh } = await import('#lib/server/watch/keepers.ts');
type Keeper = import('#lib/server/watch/keepers.ts').Keeper;

/** A time in November 2026 on New York's clock. */
const nov = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute);
const WATCHING = { on: true, pausedUntil: null, aiSort: true, cursors: {} };
const AGENT = { cli: 'claude' as const };

const mem = await memory();
const db = mem.db;

beforeEach(async () => {
  await db.query(`delete from events`);
  await db.query(`delete from moments`);
  await db.query(`delete from keepers`);
  await mem.setSetting('processors', {});
  await mem.setSetting('sources', {});
  await mem.setSetting('watch', WATCHING);
  await mem.setSetting('access', { sources: {}, folders: [], agent: AGENT });
  sorterSays = { keep: false };
  sorterOf = null;
});

let row = 0;
/** A message event as the messages source logs it. */
function message(
  sent: Date,
  text: string,
  opts: { fromMe?: boolean; group?: boolean; sender?: string; conversation?: string } = {}
): UuliEvent {
  const conversation = opts.conversation ?? `+1555010${row % 10}`;
  const sender = opts.sender ?? 'Rowan';
  return {
    id: `messages:imessage:${++row}`,
    at: sent.toISOString(),
    seen: sent.toISOString(),
    source: 'messages',
    kind: 'message',
    handles: [conversation],
    body: {
      app: 'Messages',
      conversation,
      conversationName: opts.group ? 'Harbour choir' : sender,
      ...(opts.fromMe ? {} : { sender }),
      fromMe: opts.fromMe ?? false,
      group: opts.group ?? false,
      text
    }
  };
}

/** Uuli's first finished read of Messages, as the source saves it, even when it found no rows. */
const firstRead = (at: Date) =>
  mem.setSetting('sources', { messages: { firstRead: at.toISOString() } });

/** A message event as the watcher reads it. */
function msgOf(e: UuliEvent): Msg {
  const m = messageOf(e);
  assert.ok(m);
  return m;
}

/** The sorter reads one line, sent at `sent`, and says `said` of it. */
async function sorted(sent: Date, text: string, conversation: string, said: SorterResult) {
  sorterSays = said;
  const m = msgOf(message(sent, text, { conversation }));
  await sortLines([m], { agent: AGENT, context: [m], now: sent });
  return m;
}

async function logAndRun(events: UuliEvent[], now: Date) {
  await mem.appendEvents(events);
  await runProcessors([moments, commitments], { now });
}

interface Kept {
  kind: string;
  status: string;
  catchup: boolean;
  due: Date | null;
  due_day: string | null;
}
const kept = async () =>
  (
    await db.query<Kept>(
      `select kind, status, catchup, due, due_day from keepers order by found, kind`
    )
  ).rows;

/** A keeper written as a row, for the rows `refresh` reads. */
async function stored(id: string, fields: Record<string, unknown>) {
  const cols = { kind: 'ask', title: id, found: nov(18, 9), added: nov(18, 9), ...fields };
  const names = Object.keys(cols);
  await db.query(
    `insert into keepers (id, ${names.join(', ')}) values ($1, ${names.map((_, i) => `$${i + 2}`).join(', ')})`,
    [id, ...Object.values(cols)]
  );
}
const statuses = async () =>
  Object.fromEntries(
    (await db.query<{ id: string; status: string }>(`select id, status from keepers`)).rows.map(
      (r) => [r.id, r.status]
    )
  );

test('an ask read after a closed weekend is kept as live', async () => {
  sorterSays = { keep: true, kind: 'ask' };
  await firstRead(nov(20, 9));
  await logAndRun([message(nov(21, 10), 'Could you send me the invoice please?')], nov(23, 9));
  assert.deepEqual(
    (await kept()).map((k) => [k.kind, k.catchup]),
    [['ask', false]]
  );
});

test('a first Messages read with no rows still anchors the cut-off', async () => {
  // The read found nothing, yet it is the first read: Sam's ask three days later is live.
  sorterSays = { keep: true, kind: 'ask' };
  await firstRead(nov(20, 9));
  await logAndRun(
    [message(nov(20, 9, 30), 'Could you pick up milk on the way home please?', { sender: 'Sam' })],
    nov(23, 9, 30)
  );
  assert.deepEqual(
    (await kept()).map((k) => [k.kind, k.catchup]),
    [['ask', false]]
  );
});

test('a promise 37 hours old, made after the first read, is kept', async () => {
  sorterSays = { keep: true, kind: 'promise' };
  await firstRead(nov(20, 9));
  await logAndRun([message(nov(21, 20), "I'll send you the photos", { fromMe: true })], nov(23, 9));
  assert.deepEqual(
    (await kept()).map((k) => [k.kind, k.catchup]),
    [['promise', false]]
  );
});

test('an ask from before the first read is dropped', async () => {
  sorterSays = { keep: true, kind: 'ask' };
  await firstRead(nov(23, 9));
  await logAndRun([message(nov(21, 10), 'Could you send me the invoice please?')], nov(23, 9));
  assert.deepEqual(await kept(), []);
});

test('on the first read, a 36 hour ask is dropped and a 12 hour ask kept', async () => {
  sorterSays = { keep: true, kind: 'ask' };
  await firstRead(nov(23, 9));
  await logAndRun(
    [
      message(nov(21, 21), 'Could you book the meeting room please?', { sender: 'Ade' }),
      message(nov(22, 21), 'Could you water the plants please?', { sender: 'Ola' })
    ],
    nov(23, 9)
  );
  assert.deepEqual(
    (await kept()).map((k) => [k.kind, k.catchup]),
    [['ask', false]]
  );
});

test('messages turned on late keep old undated asks out', async () => {
  // The watcher ran for months before Messages was turned on; the cut-off is Messages' own.
  sorterSays = { keep: true, kind: 'ask' };
  await mem.setSetting('watch', { ...WATCHING, started: nov(1, 9).toISOString() });
  await firstRead(nov(23, 9));
  await logAndRun(
    [message(new Date(2026, 8, 20, 10), 'Could you send the forms please?')],
    nov(23, 9)
  );
  assert.deepEqual(await kept(), []);
});

test('a line older than the cut-off makes nothing, even a plan the sorter dates ahead', async () => {
  sorterSays = { keep: true, kind: 'plan', due: { day: '2026-11-28' } };
  await firstRead(nov(23, 9));
  await logAndRun([message(nov(10, 12), 'The harbour fair is on Nov 28')], nov(23, 9));
  assert.deepEqual(await kept(), []);
});

test('an old message the sorter relabels as an ask with a date gone by is dropped', async () => {
  sorterSays = { keep: true, kind: 'ask', due: { day: '2026-11-21' } };
  await firstRead(nov(23, 9));
  await logAndRun([message(nov(10, 12), 'The harbour fair is on Nov 28')], nov(23, 9));
  assert.deepEqual(await kept(), []);
});

test('a date the sorter gives with no time is kept as that day in New York', async () => {
  const c = lineAs(msgOf(message(nov(26, 10), 'Could you send the deck please?')), 'ask', 'test');
  await keep(db, c, { keep: true, kind: 'ask', due: { day: '2026-11-27' } }, nov(26, 10));
  assert.deepEqual(
    (await kept()).map((k) => [k.due, k.due_day]),
    [[null, '2026-11-27']]
  );
});

test('a past plan retires the morning after its day, never on it', async () => {
  const c = lineAs(msgOf(message(nov(25, 10), 'The book club is on Friday')), 'plan', 'test');
  await keep(db, c, { keep: true, kind: 'plan', due: { day: '2026-11-27' } }, nov(25, 10));
  await refresh(db, [], nov(27, 23));
  assert.deepEqual(
    (await kept()).map((k) => k.status),
    ['open']
  );
  await refresh(db, [], nov(28, 4, 1));
  assert.deepEqual(
    (await kept()).map((k) => k.status),
    ['past']
  );
});

test('a plan retires once its day has ended at midnight', async () => {
  const plans: [UuliEvent, Due][] = [
    [
      message(nov(25, 23, 13), 'Dinner tonight with the Okafors', { conversation: 'okafor' }),
      { day: '2026-11-25' }
    ],
    [
      message(nov(23, 12), 'The school fair is on Wednesday', { conversation: 'school' }),
      { at: nov(25, 15).toISOString() }
    ],
    [
      message(nov(23, 12, 1), 'The dentist is on Wednesday at 3pm', { conversation: 'dentist' }),
      { day: '2026-11-25' }
    ]
  ];
  for (const [e, due] of plans) {
    const msg = msgOf(e);
    await keep(
      db,
      lineAs(msg, 'plan', 'test'),
      { keep: true, kind: 'plan', due },
      new Date(msg.at)
    );
  }
  assert.deepEqual(
    (await kept()).map((k) => [k.kind, k.due_day ?? k.due?.toISOString()]),
    [
      ['plan', nov(25, 15).toISOString()],
      ['plan', '2026-11-25'],
      ['plan', '2026-11-25']
    ]
  );
  await refresh(db, [], nov(25, 23, 50));
  assert.deepEqual(
    (await kept()).map((k) => k.status),
    ['open', 'open', 'open']
  );
  await refresh(db, [], nov(26, 0, 1));
  assert.deepEqual(
    (await kept()).map((k) => k.status),
    ['past', 'past', 'past']
  );
});

test('every call retires past plans, with or without calendar events', async () => {
  await firstRead(nov(20, 9));
  await stored('k-fair', { kind: 'plan', due_day: '2026-11-20' });
  await logAndRun([message(nov(23, 8), 'Morning! Lovely weather today')], nov(23, 9));
  assert.deepEqual(await statuses(), { 'k-fair': 'past' });
});

test('a catch-up item whose date is ahead stays open after three days', async () => {
  await stored('k-ahead', { catchup: true, due_day: '2026-11-30' });
  await refresh(db, [], nov(23, 12));
  assert.deepEqual(await statuses(), { 'k-ahead': 'open' });
});

test('a catch-up ask whose due day has passed is cleared; one taken on, or with no date, stays', async () => {
  await stored('k-passed', { catchup: true, due_day: '2026-11-21' });
  await stored('k-taken', { catchup: true, committed: true, due_day: '2026-11-21' });
  await stored('k-undated', { catchup: true });
  await refresh(db, [], nov(23, 12));
  assert.deepEqual(await statuses(), {
    'k-passed': 'dismissed',
    'k-taken': 'open',
    'k-undated': 'open'
  });
});

test("an all-day item's calendar file ends the next day, on a clock-change day too", async () => {
  // 1 November 2026 is the day New York's clocks go back: 25 hours long.
  await stored('k-day', { kind: 'plan', due_day: '2026-11-01' });
  const rows = (await db.query<Keeper>(`select * from keepers order by id`)).rows;
  for (const k of rows) {
    const file = ics(k);
    assert.match(file, /DTSTART;VALUE=DATE:20261101\r\n/, k.id);
    assert.match(file, /DTEND;VALUE=DATE:20261102\r\n/, k.id);
  }
});

/**
 * What the user's AI changed over MCP, as set_due keeps it: the item was due on the 27th before.
 * A writer that gives the item a new due must take this away, or Undo would put back the 27th
 * over the newer date.
 */
const AI_CHANGE = JSON.stringify({
  kind: 'due',
  at: nov(24, 9).toISOString(),
  due: nov(28, 0).toISOString(),
  before: { status: 'open', due: null, due_day: '2026-11-27', ask_again: false }
});
const aiChangeOf = async (id: string) =>
  (await db.query<{ ai_change: unknown }>(`select ai_change from keepers where id = $1`, [id]))
    .rows[0].ai_change;

test("a new date heard for an item takes away the AI's Undo; the same date again leaves it", async () => {
  const first = msgOf(message(nov(24, 10), 'The book club is on Friday', { conversation: 'club' }));
  const id = await keep(
    db,
    lineAs(first, 'plan', 'test'),
    { keep: true, kind: 'plan', due: { day: '2026-11-27' } },
    nov(24, 10)
  );
  assert.ok(id);
  // A later line the sorter says is about the item, with its day.
  const said = (sent: Date, day: Day) =>
    sorted(sent, 'The book club is on Friday', 'club', {
      keep: true,
      kind: 'plan',
      item: id,
      due: { day }
    });
  // The user's AI moved it to the 28th.
  await db.query(`update keepers set due_day = '2026-11-28', ai_change = $2::jsonb where id = $1`, [
    id,
    AI_CHANGE
  ]);
  await said(nov(24, 11), '2026-11-28');
  assert.notEqual(await aiChangeOf(id), null, "the AI's own date said again keeps its Undo");
  await said(nov(24, 12), '2026-11-30');
  assert.equal(await aiChangeOf(id), null, 'a new date takes the Undo away');
});

test('a date heard again for the same day with no time keeps the time already known', async () => {
  const first = msgOf(message(nov(17, 10), 'The book club is on Friday', { conversation: 'club' }));
  const id = await keep(
    db,
    lineAs(first, 'plan', 'test'),
    { keep: true, kind: 'plan', due: { at: nov(18, 14).toISOString() } },
    nov(17, 10)
  );
  assert.ok(id);
  const said = (sent: Date, due: Due) =>
    sorted(sent, 'The book club is on Friday', 'club', { keep: true, kind: 'plan', item: id, due });
  const read = async () =>
    (
      await db.query<Pick<Keeper, 'due' | 'due_day' | 'history'>>(
        `select due, due_day, history from keepers where id = $1`,
        [id]
      )
    ).rows[0];
  await said(nov(17, 15), { day: '2026-11-18' });
  const kept = await read();
  assert.deepEqual(kept.due, nov(18, 14), 'the 2 PM stays');
  assert.equal(kept.due_day, null);
  assert.ok(!kept.history.some((h) => h.change.includes('(was')), 'nothing is written to history');
  await said(nov(17, 16), { day: '2026-11-19' });
  const moved = await read();
  assert.equal(moved.due, null, 'another day replaces the time');
  assert.equal(moved.due_day, '2026-11-19');
});

test("a yes that names a new date takes away the AI's Undo; a yes that names none leaves it", async () => {
  for (const id of ['k-moved', 'k-kept'])
    await stored(id, { conversation: id, who: 'Rowan', found: nov(24, 9), due_day: '2026-11-28' });
  await db.query(`update keepers set ai_change = $1::jsonb`, [AI_CHANGE]);
  // The user's reply in each ask's conversation: the sorter says which ask it answers.
  const yes = async (conversation: string, due?: { day: Day }) => {
    sorterSays = { keep: true, kind: 'promise', item: conversation, ...(due ? { due } : {}) };
    const m = msgOf(
      message(nov(24, 10), "I'll send the deck over", { fromMe: true, conversation })
    );
    await sortLines([m], { agent: AGENT, context: [m], now: nov(24, 10) });
  };
  await yes('k-moved', { day: '2026-11-30' });
  await yes('k-kept');
  assert.equal(await aiChangeOf('k-moved'), null, 'the date the user named takes the Undo away');
  assert.notEqual(
    await aiChangeOf('k-kept'),
    null,
    "with no date named, the AI's date and its Undo stay"
  );
});

/** Lines between Ollie and the user, read together at `readAt`, as kept: kind, taken on, due. */
async function keptFrom(lines: [Date, 'me' | 'them', string][], readAt: Date) {
  await firstRead(nov(10, 9));
  await logAndRun(
    lines.map(([sent, who, text]) =>
      message(sent, text, { sender: 'Ollie', conversation: 'ollie', fromMe: who === 'me' })
    ),
    readAt
  );
  return (
    await db.query<{ kind: string; committed: boolean; due: Date | null; due_day: string | null }>(
      `select kind, committed, due, due_day from keepers order by found`
    )
  ).rows.map((k) => [k.kind, k.committed, k.due, k.due_day]);
}

/** An hour-long event on the user's calendar. */
const event = (title: string, start: Date): CalEvent => ({
  id: `${title}:${start.toISOString()}`,
  eventId: 1,
  title,
  start: start.toISOString(),
  end: new Date(start.getTime() + 3_600_000).toISOString(),
  calendar: 'Home',
  people: 0,
  repeats: false,
  call: false,
  cancelled: false,
  invited: false,
  allDay: false
});

test("the calendar moving a plan takes away the AI's Undo; the calendar agreeing leaves it", async () => {
  // The calendar pairs a plan with an event of the same title (`eventsFor`).
  await stored('k-moved', { kind: 'plan', title: 'Pottery class', due: nov(26, 18) });
  await stored('k-agreed', { kind: 'plan', title: 'Dentist checkup', due: nov(26, 15) });
  await db.query(`update keepers set ai_change = $1::jsonb`, [AI_CHANGE]);
  await refresh(
    db,
    [event('Pottery class', nov(27, 18)), event('Dentist checkup', nov(26, 15))],
    nov(24, 12)
  );
  assert.equal(await aiChangeOf('k-moved'), null, 'the calendar moved it a day: no Undo');
  assert.notEqual(await aiChangeOf('k-agreed'), null, "the calendar's same time keeps the Undo");
});

test('an event on another day that shares one word with a plan never takes it', async () => {
  const plan = async (sent: Date, text: string, conversation: string) => {
    const c = lineAs(msgOf(message(sent, text, { conversation })), 'plan', 'test');
    await keep(db, c, { keep: true, kind: 'plan', due: { day: '2026-11-20' } }, sent);
  };
  // Said on Sunday the 15th and on Wednesday the 18th, each for Friday the 20th.
  await plan(nov(15, 19), 'Rosie wants Evie for a sleepover next Friday?', 'sleepover');
  await plan(nov(18, 19), "Wine Friday? The kids are at their dad's", 'wine');
  await refresh(
    db,
    [event('Evie swimming', nov(18, 16)), event("Kids at Matt's", nov(19, 15))],
    nov(18, 22)
  );
  assert.deepEqual(
    (await kept()).map((k) => [k.kind, k.due, k.due_day]),
    [
      ['plan', null, '2026-11-20'],
      ['plan', null, '2026-11-20']
    ]
  );
});

/** The status and the question an item holds, with whether the AI's Undo is still on it. */
const undoState = async (id: string) =>
  (
    await db.query<{ status: string; ask_again: boolean; undo: boolean }>(
      `select status, ask_again, ai_change is not null as undo from keepers where id = $1`,
      [id]
    )
  ).rows[0];

test("a date heard that reopens a plan which may have changed takes away the AI's Undo", async () => {
  const first = msgOf(message(nov(24, 10), 'The book club is on Friday', { conversation: 'club' }));
  const id = await keep(
    db,
    lineAs(first, 'plan', 'test'),
    { keep: true, kind: 'plan', due: { day: '2026-11-27' } },
    nov(24, 10)
  );
  assert.ok(id);
  const said = (sent: Date) =>
    sorted(sent, 'The book club is on Friday', 'club', {
      keep: true,
      kind: 'plan',
      item: id,
      // A new day settles it (`attach`): the same day again would be no move.
      due: { day: '2026-11-28' }
    });
  // It may have changed, and the user's AI set it to the same Friday, which put the question away.
  const change = {
    ...JSON.parse(AI_CHANGE),
    due: nov(27, 0).toISOString(),
    before: { status: 'maybe-changed', due: null, due_day: '2026-11-27', ask_again: true }
  };
  await db.query(
    `update keepers set status = 'maybe-changed', ask_again = false, ai_change = $2::jsonb
     where id = $1`,
    [id, JSON.stringify(change)]
  );
  await said(nov(24, 11));
  assert.deepEqual(await undoState(id), { status: 'open', ask_again: false, undo: false });
});

test("a message saying a plan changed takes away the AI's Undo; one already reopened keeps it", async () => {
  const plan = { kind: 'plan', subject: 'pottery class', due: nov(26, 18) };
  await stored('k-open', { ...plan, conversation: 'open' });
  await stored('k-reopened', {
    ...plan,
    conversation: 'reopened',
    status: 'maybe-changed',
    ask_again: true
  });
  await db.query(`update keepers set ai_change = $1::jsonb`, [AI_CHANGE]);
  // The reader on this Mac read each line as a move.
  const read = {
    scores: { ask: 0, promise: 0, moved: 0.99, called_off: 0 },
    kinds: ['moved' as const]
  };
  const moved = (conversation: string) => ({
    msg: msgOf(message(nov(24, 10), 'The pottery class moved to next week', { conversation })),
    read
  });
  assert.equal(await noticeChanges(db, [moved('open'), moved('reopened')]), 2);
  assert.deepEqual(await undoState('k-open'), {
    status: 'maybe-changed',
    ask_again: true,
    undo: false
  });
  assert.equal((await undoState('k-reopened')).undo, true, 'nothing it holds changed');
});

test("a plan retiring once its day has ended takes away the AI's Undo", async () => {
  await stored('k-fair', { kind: 'plan', due_day: '2026-11-20' });
  await db.query(`update keepers set ai_change = $1::jsonb`, [AI_CHANGE]);
  await refresh(db, [], nov(23, 12));
  assert.deepEqual(await undoState('k-fair'), { status: 'past', ask_again: false, undo: false });
});

test("a catch-up ask cleared once its date has passed takes away the AI's Undo", async () => {
  await stored('k-passed', { catchup: true, due_day: '2026-11-21' });
  await db.query(`update keepers set ai_change = $1::jsonb`, [AI_CHANGE]);
  await refresh(db, [], nov(23, 12));
  assert.deepEqual(await undoState('k-passed'), {
    status: 'dismissed',
    ask_again: false,
    undo: false
  });
});

test("the calendar settling a plan's question takes away the AI's Undo", async () => {
  // An older Uuli asked again after the AI's change and left its Undo on the item.
  await stored('k-dentist', {
    kind: 'plan',
    title: 'Dentist checkup',
    due: nov(26, 15),
    ask_again: true
  });
  await db.query(`update keepers set ai_change = $1::jsonb`, [AI_CHANGE]);
  await refresh(db, [event('Dentist checkup', nov(26, 15))], nov(24, 12));
  assert.deepEqual(await undoState('k-dentist'), { status: 'open', ask_again: false, undo: false });
});

test("asking again about a date only heard takes away the AI's Undo; one already asked keeps it", async () => {
  await stored('k-party', { kind: 'plan', subject: 'birthday party', due: nov(28, 15) });
  await stored('k-asked', {
    kind: 'plan',
    subject: 'school concert',
    due: nov(28, 15),
    ask_again: true
  });
  await db.query(`update keepers set ai_change = $1::jsonb`, [AI_CHANGE]);
  await refresh(db, [], nov(24, 12));
  assert.deepEqual(await undoState('k-party'), { status: 'open', ask_again: true, undo: false });
  assert.equal((await undoState('k-asked')).undo, true, 'nothing it holds changed');
});

test('a date said more than once gets no heard-once check-in, and a line about it again makes it said more than once', async () => {
  const match = { kind: 'plan', subject: 'canal match', due: nov(28, 15) };
  await stored('k-repeated', { ...match, conversation: 'repeated', confidence: 'repeated' });
  await stored('k-heard', { ...match, conversation: 'heard' });
  await refresh(db, [], nov(24, 12));
  assert.equal((await undoState('k-repeated')).ask_again, false, 'said more than once');
  assert.equal((await undoState('k-heard')).ask_again, true, 'only heard once');

  // The plan heard once is mentioned again, with no date this time: the sorter names it.
  await sorted(nov(24, 13), 'The canal match is on Saturday', 'heard', {
    keep: true,
    kind: 'plan',
    item: 'k-heard'
  });
  const { rows } = await db.query<{ confidence: string }>(
    `select confidence from keepers where id = 'k-heard'`
  );
  assert.equal(rows[0]?.confidence, 'repeated');
});

test('a plan that may have changed keeps its question when it is mentioned again', async () => {
  await stored('k-moved', {
    kind: 'plan',
    subject: 'canal match',
    due: nov(28, 15),
    conversation: 'moved',
    status: 'maybe-changed',
    ask_again: true
  });
  await sorted(nov(24, 13), 'The canal match is on Saturday', 'moved', {
    keep: true,
    kind: 'plan',
    item: 'k-moved'
  });
  assert.deepEqual(await undoState('k-moved'), {
    status: 'maybe-changed',
    ask_again: true,
    undo: false
  });
});

test("No date on I'll do it clears the asker's date", async () => {
  await stored('k-form', { kind: 'ask', due_day: '2026-11-27' });
  await answer(db, 'k-form', 'commit', null);
  const { rows } = await db.query<{ committed: boolean; due: Date | null; due_day: string | null }>(
    `select committed, due, due_day from keepers where id = 'k-form'`
  );
  assert.deepEqual(rows[0], { committed: true, due: null, due_day: null });
});

test("I'll do it with no due given keeps the asker's date", async () => {
  await stored('k-form', { kind: 'ask', due_day: '2026-11-27' });
  await answer(db, 'k-form', 'commit');
  const { rows } = await db.query<{ due_day: string | null }>(
    `select due_day from keepers where id = 'k-form'`
  );
  assert.equal(rows[0]?.due_day, '2026-11-27');
});

// Undo: every change to the list or the day holds a copy of the rows it touched, in memory only.
const { copyBefore, holdUndo, takeBack, UNDO_KEEP_MS } = await import('#lib/server/undo.ts');
const { remember } = await import('#lib/server/watch/keepers.ts');
const discardRoute = await import('../src/routes/api/moments/+server.ts');

const everyKeeper = async () => (await db.query(`select * from keepers order by id`)).rows;
const everyMoment = async () => (await db.query(`select * from moments order by id`)).rows;

/** Each action, the row it runs on, and how it runs: each one changes that row. */
const UNDO_TABLE: [string, Record<string, unknown>, (id: string) => Promise<string | null>][] = [
  [
    'done',
    { kind: 'plan', ask_again: true, due_day: '2026-12-02' },
    (id) => answer(db, id, 'done')
  ],
  ['reopen', { status: 'dismissed', reason: 'cleared' }, (id) => answer(db, id, 'reopen')],
  [
    'confirm',
    { kind: 'plan', confidence: 'heard', ask_again: true },
    (id) => answer(db, id, 'confirm')
  ],
  ['move', { kind: 'plan', due_day: '2026-12-02' }, (id) => answer(db, id, 'move', '2026-12-05')],
  ['due', { due_day: '2026-12-02' }, (id) => answer(db, id, 'due', '2026-12-03')],
  ['commit', { due_day: '2026-12-02' }, (id) => answer(db, id, 'commit', null)],
  ['uncommit', { kind: 'promise', committed: true }, (id) => answer(db, id, 'uncommit')],
  [
    'unlink',
    {
      committed: true,
      reply: 'On it',
      reply_id: 'm-yes',
      evidence: JSON.stringify(['m-ask', 'm-yes'])
    },
    (id) => answer(db, id, 'unlink')
  ],
  ['dismiss', {}, (id) => answer(db, id, 'dismiss', undefined, 'not-mine')],
  ['forget', {}, (id) => answer(db, id, 'forget')],
  ['clear-catchup', { catchup: true }, (id) => answer(db, id, 'clear-catchup')],
  ['clear-older', {}, (id) => answer(db, id, 'clear-older')],
  ['quiet', {}, (id) => answer(db, id, 'quiet')],
  ['wait', { who: 'Greg Oduya' }, (id) => answer(db, id, 'wait')],
  ['mine', { waiting_on: 'Greg Oduya' }, (id) => answer(db, id, 'mine')],
  [
    'remember',
    {},
    async () => {
      const r = await remember(db, 'Post the parcel', { typed: true });
      return r.ok ? r.undo : null;
    }
  ]
];

for (const [action, fields, run] of UNDO_TABLE)
  test(`every change to an item answers an Undo that puts every column back: ${action}`, async () => {
    await stored('k-undo', fields);
    await stored('k-other', { title: 'Another thing', committed: true });
    const before = await everyKeeper();
    const undo = await run('k-undo');
    assert.notDeepEqual(await everyKeeper(), before, 'the action changed nothing');
    assert.ok(undo, 'the action answered no Undo');
    assert.equal(await takeBack(db, undo), true);
    assert.deepEqual(await everyKeeper(), before);
  });

test('Done then Undo on a plan brings back its Still on?', async () => {
  await stored('k-plan', { kind: 'plan', ask_again: true, due_day: '2026-12-02' });
  const undo = await answer(db, 'k-plan', 'done');
  assert.ok(undo);
  await takeBack(db, undo);
  const { rows } = await db.query<{ status: string; ask_again: boolean }>(
    `select status, ask_again from keepers where id = 'k-plan'`
  );
  assert.deepEqual(rows[0], { status: 'open', ask_again: true });
});

test('an action that changes nothing answers no Undo', async () => {
  await stored('k-open', {});
  assert.equal(await answer(db, 'k-open', 'reopen'), null);
});

test('Undo leaves a column the watcher changed since, puts back the rest, and says when nothing went back', async () => {
  await stored('k-plan', { kind: 'plan', ask_again: true });
  const undo = await answer(db, 'k-plan', 'done');
  assert.ok(undo);
  await db.query(`update keepers set status = 'past' where id = 'k-plan'`);
  assert.equal(await takeBack(db, undo), true);
  const { rows } = await db.query<{ status: string; ask_again: boolean }>(
    `select status, ask_again from keepers where id = 'k-plan'`
  );
  assert.deepEqual(rows[0], { status: 'past', ask_again: true });

  await stored('k-gone', {});
  const forgot = await answer(db, 'k-gone', 'forget');
  assert.ok(forgot);
  await stored('k-gone', { title: 'Heard again' });
  assert.equal(await takeBack(db, forgot), false, 'a row back before the Undo is not replaced');
  const { rows: again } = await db.query<{ title: string }>(
    `select title from keepers where id = 'k-gone'`
  );
  assert.equal(again[0]?.title, 'Heard again');
});

test('an Undo takes back once, and not after two minutes', async () => {
  await stored('k-once', {});
  const undo = await answer(db, 'k-once', 'done');
  assert.ok(undo);
  assert.equal(await takeBack(db, undo), true);
  assert.equal(await takeBack(db, undo), false);

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const late = await answer(db, 'k-once', 'done');
    assert.ok(late);
    mock.timers.tick(UNDO_KEEP_MS);
    assert.equal(await takeBack(db, late), false);
  } finally {
    mock.timers.reset();
  }
  assert.equal(
    (await db.query<{ status: string }>(`select status from keepers`)).rows[0]?.status,
    'done'
  );
});

/** A noted moment, with its vector, as the moments processor writes it. */
async function noted(id: string, at: Date) {
  await db.query(
    `insert into moments (id, at, source, kind, title, embedding) values ($1, $2, 'messages', 'message', $3, $4)`,
    [id, at, `Line ${id}`, `[${Array.from({ length: 384 }, (_, i) => (i % 7) / 10).join(',')}]`]
  );
}
const discard = async (body: object) =>
  (await (
    await discardRoute.POST({
      request: new Request('http://127.0.0.1/api/moments', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as never)
  ).json()) as { removed: number; undo: string | null };

test('Discard a line, then Undo, brings back the moment and the item made only from it', async () => {
  await noted('m-1', nov(30, 9, 10));
  await noted('m-2', nov(30, 9, 40));
  await stored('k-from-m1', { evidence: JSON.stringify(['m-1']) });
  const moments = await everyMoment();
  const keepers = await everyKeeper();
  const one = await discard({ ids: ['m-1'] });
  assert.equal(one.removed, 1);
  assert.equal((await everyKeeper()).length, 0);
  assert.ok(one.undo);
  assert.equal(await takeBack(db, one.undo), true);
  assert.deepEqual(await everyMoment(), moments);
  assert.deepEqual(await everyKeeper(), keepers);

  const hour = await discard({ from: nov(30, 9).toISOString(), to: nov(30, 10).toISOString() });
  assert.equal(hour.removed, 2);
  assert.ok(hour.undo);
  await takeBack(db, hour.undo);
  assert.deepEqual(
    await everyMoment(),
    moments,
    'Forget this hour, then Undo, brings back every moment'
  );
});

test('a writer that copies rows and changes none holds no Undo', async () => {
  await stored('k-still', {});
  const copy = await copyBefore(db, [{ table: 'keepers', where: 'id = $1', params: ['k-still'] }]);
  assert.equal(await holdUndo(db, copy), null);
});

/** Each row's kind, status, due and due day, oldest first, with what rests on what. */
const rows = async () =>
  (
    await db.query<{
      id: string;
      kind: string;
      status: string;
      due: Date | null;
      due_day: string | null;
      rests_on: string | null;
    }>(
      `select id, kind, status, due, due_day::text as due_day, rests_on from keepers order by found`
    )
  ).rows;

test('a promise that took its date from the plan before rests on it, and moves when the plan moves, once', async () => {
  const six = nov(28, 18);
  // The sorter says the plan's day and time, and that the promise takes its day from the plan.
  sorterOf = (m, all) => {
    if (!m.fromMe) return { keep: true, kind: 'plan', due: { at: six.toISOString() } };
    const plan = all.find((x) => !x.fromMe)!;
    return {
      keep: true,
      kind: 'promise',
      due: { at: six.toISOString() },
      dueFrom: `k:${plan.id}:plan`
    };
  };
  await keptFrom(
    [
      [nov(25, 18), 'them', 'Board games at ours on Saturday at 6, bring nothing'],
      [nov(25, 18, 5), 'me', "Lovely, I'll make a crumble"]
    ],
    nov(25, 19)
  );
  const [plan, promise] = await rows();
  assert.deepEqual([plan.kind, promise.kind, promise.rests_on], ['plan', 'promise', plan.id]);
  assert.deepEqual(promise.due, six);
  // Another day on the plan, from Your list: the promise follows in the same write.
  const sunday = nov(29, 17).toISOString();
  await answer(db, plan.id, 'due', sunday);
  const moved = (await rows())[1];
  assert.deepEqual(moved.due, new Date(sunday));
  const history = (
    await db.query<{ history: { change: string }[] }>(`select history from keepers where id = $1`, [
      promise.id
    ])
  ).rows[0].history;
  assert.equal(history.filter((h) => h.change.startsWith('Moved with')).length, 1);
  // Moved by hand, the promise keeps its own date when the plan moves again.
  const friday = nov(27, 12).toISOString();
  await answer(db, promise.id, 'due', friday);
  await answer(db, plan.id, 'due', nov(30, 18).toISOString());
  assert.deepEqual((await rows())[1].due, new Date(friday));
  // The plan off the list: the promise asks whether it still holds, and is not closed.
  await answer(db, plan.id, 'dismiss');
  assert.equal((await rows())[1].status, 'maybe-changed');
});
