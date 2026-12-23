// Your list's states (docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md):
// waiting on them, passed, "You added this", and an item linked to its calendar event, with a Fix
// when the two disagree and a chat's move followed on the calendar. Every person,
// item, message and event here is made up.
if (process.platform === 'linux') await import('../../../packages/platform/test/mac-fixtures.ts');
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
const { calendarDb } = await import('./calendar-db.ts');
import { ownAxes } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('list-states', { tmp: true, closeMemory: true });
const home = join(dir, 'home');
process.env.UULI_SCAN_HOME = home;

const { memory } = await import('@uuli/memory');
const { addDays, dayOf } = await import('@uuli/contract');
const types = await import('../src/lib/keepers/types.ts');
const { placeAll } = await import('../src/lib/server/order/rank.ts');
const { answer, refresh } = await import('../src/lib/server/watch/keepers.ts');
const linked = await import('../src/lib/server/truth/linked-event.ts');
const cal = await import('../src/lib/server/live/calendar.ts');
const { calendarStore } = await import('../src/lib/server/live/calendar-store.ts');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { ownWords } = await import('../src/lib/server/chat/own-words.ts');
const { listRow } = await import('../src/lib/server/truth/list.ts');
const { takeBack } = await import('../src/lib/server/undo.ts');
type OrderItem = import('../src/lib/keepers/order-types.ts').OrderItem;
before(async () => (await import('@uuli/models')).useEmbedder(ownAxes()));
after(async () => (await import('@uuli/models')).useEmbedder(null));

const ACCESS = {
  aiReadsText: true,
  sources: { calendar: true },
  folders: [],
  liveCalendar: true,
  agent: { cli: 'claude' as const }
};
const CHAT = 'chat-greenhouse';
const LINE = 'line-greenhouse';

const db = async () => (await memory()).db;

beforeEach(async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  for (const t of ['keepers', 'claims', 'chat_messages', 'chats', 'calendar_ahead'])
    await mem.db.query(`delete from ${t}`);
  await mem.db.query(`insert into chats (id, title) values ($1, 'Greenhouse')`, [CHAT]);
  await mem.db.query(
    `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', 'my words')`,
    [LINE, CHAT]
  );
});

async function item(id: string, fields: Record<string, unknown>): Promise<void> {
  const cols = { kind: 'ask', title: id, ...fields };
  const names = Object.keys(cols);
  await (
    await db()
  ).query(
    `insert into keepers (id, ${names.join(', ')}) values ($1, ${names.map((_, i) => `$${i + 2}`).join(', ')})`,
    [id, ...Object.values(cols)]
  );
}

async function row(id: string) {
  return (await (await db()).query(`select * from keepers where id = $1`, [id])).rows[0] as {
    status: string;
    kind: 'ask' | 'promise' | 'support' | 'plan' | 'remember' | 'scam';
    reply: string | null;
    waiting_on: string | null;
    committed: boolean;
    ask_again: boolean;
    history: { change: string; doubt?: string }[];
    event_ref: string | null;
  };
}

describe('waiting on them', () => {
  test('is a state of its own: never waiting on you, never what you are on', () => {
    const base = { kind: 'ask' as const, committed: true, status: 'open' as const };
    assert.equal(types.isCommitted(base), true);
    assert.equal(types.isCommitted({ ...base, waiting_on: 'Greg Oduya' }), false);
    assert.equal(types.isWaiting({ ...base, committed: false, waiting_on: '' }), false);
    assert.equal(types.isTheirs({ waiting_on: '', status: 'open' }), true);
    assert.equal(types.isTheirs({ waiting_on: 'Greg', status: 'done' }), false);
    // Passed is off the list: not waiting on anyone.
    assert.equal(types.isWaiting({ ...base, committed: false, status: 'past' }), false);
  });

  test('the order puts it under Waiting on them, apart from the work and never slipping', () => {
    const now = new Date('2026-12-08T10:00:00');
    const it = (over: Partial<OrderItem>): OrderItem => ({
      id: 'k-scope',
      kind: 'promise',
      status: 'open',
      who: 'Greg Oduya',
      title: 'Send Greg the January protocol',
      detail: null,
      committed: true,
      ask_again: false,
      found: '2026-12-01T09:00:00.000Z',
      due: { day: '2026-12-07' },
      catchup: false,
      quiet_until: null,
      title_by: 'you',
      about: null,
      touches: [],
      ...over
    });
    const place = (k: OrderItem) =>
      placeAll({
        items: [k],
        inputs: { windows: [], boosts: [], cares: [] },
        events: [],
        now,
        who: (n) => n,
        eventTitles: true,
        marksSlipping: true
      }).items[0];
    assert.equal(place(it({})).mark, 'slipping', 'overdue and yours: slipping');
    const theirs = place(it({ waiting_on: 'Greg Oduya' }));
    assert.equal(theirs.section, 'theirs');
    assert.equal(theirs.place, 'apart');
    assert.equal(theirs.mark, null);
    // Uuli asking about it (its date passed) asks, never nags.
    assert.equal(place(it({ ask_again: true })).mark, null);
  });

  test("Waiting on them and Mine again on the list, each with the user's word", async () => {
    await item('k-scope', { title: "Greg's January protocol", who: 'Greg Oduya' });
    await answer(await db(), 'k-scope', 'wait');
    let k = await row('k-scope');
    assert.equal(k.waiting_on, 'Greg Oduya');
    assert.match(k.history.at(-1)!.change, /^Waiting on Greg Oduya/);
    assert.equal((await listRow('k-scope'))?.waiting_on, 'Greg Oduya');
    await answer(await db(), 'k-scope', 'mine');
    k = await row('k-scope');
    assert.equal(k.waiting_on, null);
    assert.equal(k.committed, true, 'Mine again: the user is on it');
    assert.equal((await listRow('k-scope'))?.committed, true);
  });
});

describe('say no', () => {
  test('Say no keeps the ask, not taken on, with the no as a note a draft reads; Undo puts it back', async () => {
    await item('k-gemma', { title: 'Can you cover my Saturday stall?', who: 'Gemma Hale' });
    const undo = await answer(await db(), 'k-gemma', 'no');
    const k = await row('k-gemma');
    assert.equal(k.status, 'open', 'still owed an answer');
    assert.equal(k.committed, false);
    assert.ok(types.saidNo(k), 'the card says the answer is no');
    assert.ok(k.history.some((h) => h.change === 'Your note: the answer is no.'));
    assert.equal((await listRow('k-gemma'))?.status, 'open');
    assert.ok(undo);
    assert.equal(await takeBack(await db(), undo!), true);
    assert.equal(types.saidNo(await row('k-gemma')), false);
  });
});

describe('passed', () => {
  test('a date gone by asks once, the day after; a week on it is passed, not dropped', async () => {
    const now = new Date('2026-12-08T10:00:00');
    await item('k-pads', { kind: 'promise', committed: true, due_day: '2026-12-06' });
    await item('k-today', { kind: 'promise', committed: true, due_day: '2026-12-08' });
    await item('k-old', { kind: 'promise', committed: true, due_day: '2026-11-25' });
    await refresh(await db(), [], now);
    const pads = await row('k-pads');
    assert.equal(pads.status, 'open');
    assert.equal(pads.ask_again, true);
    assert.ok(types.PASSED.is(pads.history.at(-1)!.change));
    assert.equal(pads.history.at(-1)!.doubt, 'done');
    assert.equal((await row('k-today')).ask_again, false, 'due today has not passed');
    const old = await row('k-old');
    assert.equal(old.status, 'past');
    assert.equal(old.history.at(-1)!.change, types.PASSED.closed);
  });
});

describe('who put it there', () => {
  test('anything the user added says so, never that someone asked', () => {
    assert.equal(types.youAdded({ id: 'k:remember:4a1f' }), true);
    assert.equal(types.youAdded({ id: 'k:ask:imessage:77' }), false);
  });
});

// ---------------------------------------------------------------------------------------------
// The calendar: an invented person's own Calendar database, the store a scan copy uses.

/** A Saturday at `hour`, local time, at least four days ahead. */
function saturday(hour: number): Date {
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  d.setDate(d.getDate() + 4);
  while (d.getDay() !== 6) d.setDate(d.getDate() + 1);
  return d;
}
const TEA = saturday(16);

async function teaOnCalendar(): Promise<string> {
  calendarDb(home, [{ title: 'Tea with Mirela', at: TEA }]);
  await cal.readCalendarAgain(calendarStore());
  const r = await (
    await db()
  ).query<{ id: string; at: Date }>(`select id, at from calendar_ahead where title = $1`, [
    'Tea with Mirela'
  ]);
  assert.ok(r.rows[0], 'the tea is in what Uuli holds');
  return r.rows[0].id;
}

async function rpc(token: string, method: string, params?: Record<string, unknown>) {
  return handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params && { params }) })
    })
  );
}

async function call(token: string, name: string, args: Record<string, unknown>) {
  const body = (await (await rpc(token, 'tools/call', { name, arguments: args })).json()) as {
    result?: { content: { text: string }[]; isError?: boolean };
  };
  assert.ok(body.result, `${name} answered`);
  return { text: body.result.content.map((c) => c.text).join('\n'), error: !!body.result.isError };
}

function turnFor(said: string) {
  return openTurn({
    agent: ACCESS.agent,
    access: ACCESS,
    firstLine: 1,
    now: new Date(),
    chat: CHAT,
    question: said,
    list: { chat: CHAT, line: LINE, own: ownWords(said), done: [] }
  })!;
}

describe('an item and its calendar event', () => {
  if (process.platform === 'win32') {
    test('a restored calendar record cannot offer a live comparison or a move on Windows', async () => {
      const now = new Date();
      const event = 'tea@' + TEA.getTime();
      await (
        await memory()
      ).replaceCalendarAhead({
        from: now.toISOString(),
        to: new Date(TEA.getTime() + 86_400_000).toISOString(),
        readAt: now.toISOString(),
        rows: [
          {
            id: event,
            series: null,
            title: 'Tea with Mirela',
            at: TEA.toISOString(),
            end: new Date(TEA.getTime() + 3_600_000).toISOString(),
            allDay: false,
            day: null,
            calendar: 'Home',
            location: null,
            invited: false,
            cancelled: false,
            people: 0,
            readAt: now.toISOString(),
            node: 'n-tea'
          }
        ]
      });
      await item('k-tea', {
        kind: 'plan',
        title: 'Tea with Mirela',
        due_day: addDays(dayOf(TEA), 7),
        event_ref: linked.eventRefOf(event)
      });
      const [k] = await linked.withCalendar([(await listRow('k-tea'))!]);
      assert.equal(k.calendar_differs, null);
      assert.deepEqual(await linked.calendarForList(await db()), []);
      assert.equal(await linked.followOnCalendar('k-tea', { chat: CHAT, line: LINE }), null);
      const { POST } = await import('../src/routes/api/keepers/calendar/+server.ts');
      const r = await POST({
        request: new Request('http://localhost/api/keepers/calendar', {
          method: 'POST',
          body: JSON.stringify({ id: 'k-tea', fix: 'event' })
        })
      } as Parameters<typeof POST>[0]);
      assert.equal((await r.json()).ok, false);
      assert.equal((await row('k-tea')).event_ref, linked.eventRefOf(event));
    });

    test('Windows can still export an all-day task to a new calendar file', async () => {
      await item('k-export', {
        kind: 'plan',
        title: 'Bring seeds, labels and tea',
        due_day: '2027-03-14'
      });
      const { ics } = await import('../src/lib/server/watch/keepers.ts');
      const file = ics((await listRow('k-export'))!);
      assert.ok(file.includes('DTSTART;VALUE=DATE:20270314\r\nDTEND;VALUE=DATE:20270315'));
      assert.ok(file.includes('SUMMARY:Bring seeds\\, labels and tea'));
    });
    return;
  }

  test('disagree after the item moves: the row says where the calendar has it, and Fix moves the event with Undo', async () => {
    const occurrence = await teaOnCalendar();
    await item('k-tea', {
      kind: 'plan',
      title: 'Tea with Mirela',
      due: TEA.toISOString(),
      event_ref: linked.eventRefOf(occurrence)
    });
    let [k] = await linked.withCalendar([(await listRow('k-tea'))!]);
    assert.equal(k.calendar_differs, null, 'they agree');

    const week = addDays(dayOf(TEA), 7);
    await answer(await db(), 'k-tea', 'move', week);
    [k] = await linked.withCalendar([(await listRow('k-tea'))!]);
    assert.equal(k.calendar_differs?.event, occurrence);
    assert.equal(k.calendar_differs?.at, TEA.toISOString());
    assert.equal(k.calendar_differs?.canMove, true);

    const made = await linked.moveEventTo(
      k.calendar_differs!.event,
      { day: week },
      { item: 'k-tea' }
    );
    assert.ok('change' in made, JSON.stringify(made));
    [k] = await linked.withCalendar([(await listRow('k-tea'))!]);
    assert.equal(k.calendar_differs, null, 'the calendar moved to the item');
    assert.deepEqual(await cal.undoChange(made.change), { ok: true });
    [k] = await linked.withCalendar([(await listRow('k-tea'))!]);
    assert.equal(k.calendar_differs?.at, TEA.toISOString(), 'Undo put the event back');
  });

  test('with the calendar switch off, Fix only offers to move the item', async () => {
    const occurrence = await teaOnCalendar();
    await (await memory()).setSetting('access', { ...ACCESS, liveCalendar: false });
    await item('k-tea', {
      kind: 'plan',
      title: 'Tea with Mirela',
      due_day: addDays(dayOf(TEA), 7),
      event_ref: linked.eventRefOf(occurrence)
    });
    const [k] = await linked.withCalendar([(await listRow('k-tea'))!]);
    assert.equal(k.calendar_differs?.canMove, false);
  });

  test('refresh links a plan to the event it pairs with', async () => {
    const occurrence = await teaOnCalendar();
    await item('k-tea', {
      kind: 'plan',
      title: 'Tea with Mirela',
      subject: 'tea mirela',
      due: TEA.toISOString()
    });
    const { readCalendar } = await import('@uuli/funnel');
    const r = await readCalendar(
      home,
      new Date(Date.now() - 86_400_000),
      new Date(TEA.getTime() + 2 * 86_400_000)
    );
    assert.ok(r.ok);
    await refresh(await db(), r.events, new Date());
    assert.equal((await row('k-tea')).event_ref, linked.eventRefOf(occurrence));
  });

  test("a chat's move of a linked item moves its event too, with a card; Waiting on them by chat has Undo", async () => {
    const occurrence = await teaOnCalendar();
    await item('k-tea', {
      kind: 'plan',
      title: 'Tea with Mirela',
      due: TEA.toISOString(),
      event_ref: linked.eventRefOf(occurrence)
    });
    const later = new Date(TEA.getTime() + 7 * 86_400_000);
    const local = `${dayOf(later)}T16:00`;
    const turn = turnFor("Mirela's tea moved to the week after, same time. Change it.");
    const moved = await call(turn.token, 'change_item', {
      id: 'k-tea',
      after: { due: local },
      because: "Mirela's tea moved to the week after, same time"
    });
    assert.equal(moved.error, false, moved.text);
    assert.match(moved.text, /calendar event moved with it/);
    const [k] = await linked.withCalendar([(await listRow('k-tea'))!]);
    assert.equal(k.calendar_differs, null);
    const noted = (
      await (
        await db()
      ).query<{ noted: { tool: string }[] }>(`select noted from chat_messages where id = $1`, [
        LINE
      ])
    ).rows[0].noted;
    assert.deepEqual(
      noted.map((n) => n.tool),
      ['change_item', 'move_event']
    );

    await item('k-scope', {
      title: 'Send the January protocol',
      who: 'Greg Oduya',
      committed: true
    });
    const wait = turnFor("I've asked Greg for the scope, so I'm waiting on him for the protocol.");
    const said = await call(wait.token, 'change_item', {
      id: 'k-scope',
      after: { holder: 'someone' },
      because: "I'm waiting on him for the protocol"
    });
    closeTurn(turn);
    closeTurn(wait);
    assert.equal(said.error, false, said.text);
    assert.equal((await row('k-scope')).waiting_on, 'Greg Oduya');
    const { putBack } = await import('../src/lib/server/live/list.ts');
    const card = (
      await (
        await db()
      ).query<{ noted: { tool: string; rows?: never[] }[] }>(
        `select noted from chat_messages where id = $1`,
        [LINE]
      )
    ).rows[0].noted.at(-1)!;
    assert.equal(await putBack(card.rows ?? []), 1);
    assert.equal((await row('k-scope')).waiting_on, null, 'Undo puts it back as it was');
  });
});

test('A handoff keeps the task deadline, even when changing just the check-in and undoing it', async () => {
  const { editTask } = await import('../src/lib/server/watch/keepers.ts');
  const { checkIn } = await import('../src/lib/keepers/list-board.ts');
  const { listRow } = await import('../src/lib/server/truth/list.ts');
  const id = 'k-handoff';
  await item(id, { kind: 'remember', due_day: '2030-03-08', committed: true });
  const first = await editTask(await db(), id, 'handoff', 'Alex', '2030-03-02');
  assert.ok(first);
  const read = async () => {
    const k = await listRow(id);
    assert.ok(k);
    assert.equal(k.due_day, '2030-03-08');
    assert.equal(k.waiting_on, 'Alex');
    return checkIn(k);
  };
  assert.deepEqual(await read(), { day: '2030-03-02' });
  const second = await editTask(await db(), id, 'handoff', 'Alex', '2030-03-06');
  assert.ok(second);
  assert.deepEqual(await read(), { day: '2030-03-06' });
  assert.equal(await takeBack(await db(), second), true);
  assert.deepEqual(await read(), { day: '2030-03-02' });
  await answer(await db(), id, 'mine');
  assert.equal((await row(id)).waiting_on, null);
  await editTask(await db(), id, 'edit-task', 'Return the books', '2030-03-10');
  const renamed = await listRow(id);
  assert.equal(renamed?.title, 'Return the books');
  assert.equal(renamed?.due_day, '2030-03-10');
});
