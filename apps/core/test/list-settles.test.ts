// Your list kept true by what was said, with no AI: a reply joins its ask only as an inline reply
// and is never a yes, a promise shows what it answered, and one-offs long past close. No date is
// read from words (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md). Every
// clock is pinned and every row runs in London. Everyone and every conversation here is made up.
process.env.TZ = 'Europe/London';

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { UuliEvent } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('list-settles', { scan: true, tmp: true, closeMemory: true });

const { memory } = await import('@uuli/memory');
const { messageOf } = await import('#lib/server/sources/messages.ts');
const { lineAs } = await import('#lib/server/watch/extract.ts');
const { keep, refresh } = await import('#lib/server/watch/keepers.ts');
type Keeper = import('#lib/server/watch/keepers.ts').Keeper;
type SorterResult = import('#lib/server/watch/sort.ts').SorterResult;
const { PASSED } = await import('#lib/keepers/types.ts');

/** A time in late 2026 on London's clock (month counted from 1). */
const at = (month: number, day: number, hour: number, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute);

const mem = await memory();
const db = mem.db;

beforeEach(async () => {
  await db.query(`delete from events`);
  await db.query(`delete from moments`);
  await db.query(`delete from passages`);
  await db.query(`delete from keepers`);
});
after(() => undefined);

let row = 0;
/** A message event as the messages source logs it, and its words kept as a passage. */
async function said(
  sent: Date,
  text: string,
  opts: { fromMe?: boolean; sender?: string; conversation?: string; replyTo?: UuliEvent } = {}
): Promise<UuliEvent> {
  const conversation = opts.conversation ?? '+447700900101';
  const sender = opts.sender ?? 'Wren Holt';
  const id = `imessage:${++row}`;
  const ev: UuliEvent = {
    id: `messages:${id}`,
    at: sent.toISOString(),
    seen: sent.toISOString(),
    source: 'messages',
    kind: 'message',
    handles: [conversation],
    body: {
      app: 'Messages',
      conversation,
      conversationName: sender,
      ...(opts.fromMe ? {} : { sender }),
      fromMe: opts.fromMe ?? false,
      group: false,
      text,
      // An inline reply names the line it answers by that line's own id.
      ...(opts.replyTo ? { replyTo: opts.replyTo.id.slice('messages:'.length) } : {})
    }
  };
  await mem.appendEvents([ev]);
  await db.query(
    `insert into passages (id, source, kind, item, text, at, from_me, who, conversation, app)
     values ($1, 'messages', 'message', $2, $3, $4, $5, $6, $7, 'Messages')`,
    [
      `msg:${id}`,
      id,
      text,
      sent.toISOString(),
      !!opts.fromMe,
      opts.fromMe ? null : sender,
      conversation
    ]
  );
  return ev;
}

/**
 * Keeps a logged message as the list processor does with no AI, as the reader on this Mac read
 * it: someone's line as an ask, the user's own as a promise. `sorted` stands in for the AI.
 */
async function read(ev: UuliEvent, now: Date, sorted?: SorterResult): Promise<void> {
  const msg = messageOf(ev);
  assert.ok(msg);
  const kind = sorted?.kind ?? (msg.fromMe ? 'promise' : 'ask');
  await keep(db, lineAs(msg, kind, 'read on this Mac'), sorted, now);
}

const rows = async () =>
  (await db.query<Keeper>(`select * from keepers order by found, kind`)).rows;

test('with no sorter, an inline reply joins the ask it answers, and is never a yes', async () => {
  const c = '+447700900102';
  const nurseAsk = await said(at(11, 29, 17, 18), 'Ring the nurse tomorrow please', {
    conversation: c
  });
  await read(nurseAsk, at(11, 29, 18));
  await read(
    await said(at(11, 29, 17, 21), 'Will do', { fromMe: true, conversation: c, replyTo: nurseAsk }),
    at(11, 29, 18)
  );
  const m = '+447700900103';
  const tablesAsk = await said(
    at(12, 3, 19),
    'Can you come at 3 on Saturday to help set up the tables?',
    { conversation: m, sender: 'Ada Holt' }
  );
  await read(tablesAsk, at(12, 3, 20));
  await read(
    await said(at(12, 3, 19, 3), "I'll try, I'm climbing with Ollie at 2", {
      fromMe: true,
      conversation: m,
      replyTo: tablesAsk
    }),
    at(12, 3, 20)
  );
  // Where the user stands is the sorter's to say (2026-12-09): with none, each reply is kept as
  // their words on the ask, still waiting on their answer, with no date read from the words.
  const [nurse, tables] = await rows();
  assert.equal(nurse.committed, false);
  assert.equal(nurse.reply, 'Will do');
  assert.equal(tables.committed, false);
  assert.equal(tables.reply, "I'll try, I'm climbing with Ollie at 2");
  assert.equal(tables.due, null);
  assert.equal((await rows()).length, 2);
});

test('with no sorter, a reply that is no inline reply is its own promise, never joined by words', async () => {
  const c = '+447700900108';
  await read(
    await said(at(11, 29, 17, 18), 'Ring the nurse tomorrow please', { conversation: c }),
    at(11, 29, 18)
  );
  await read(
    await said(at(11, 29, 17, 21), "I'll ring the nurse", { fromMe: true, conversation: c }),
    at(11, 29, 18)
  );
  const all = await rows();
  assert.deepEqual(
    all.map((k) => k.kind),
    ['ask', 'promise']
  );
  assert.equal(all[0].reply, null);
});

test('a promise read days later shows who it was to and the line it answered', async () => {
  const c = '+447700900105';
  await said(at(11, 28, 21), 'You owe me 18 for the gig tickets', {
    conversation: c,
    sender: 'Yusuf Holt'
  });
  await read(
    await said(at(11, 28, 21, 3), "I'll send it at the weekend", { fromMe: true, conversation: c }),
    at(12, 3, 9)
  );
  const [k] = await rows();
  assert.equal(k.kind, 'promise');
  assert.equal(k.who, 'Yusuf Holt');
  assert.equal(k.detail, 'You owe me 18 for the gig tickets');
  assert.equal(k.due_day, null);
});

test('a one-off that passes a week closes; three days overdue asks once', async () => {
  // The dues are the AI's: with no AI, no date is read from the words.
  await read(
    await said(at(11, 25, 19, 3), "yep i'll be there at 7, bringing the focaccia", {
      fromMe: true,
      conversation: '+447700900106'
    }),
    at(11, 25, 20),
    { keep: true, kind: 'promise', due: { at: at(11, 25, 19).toISOString() } }
  );
  await read(
    await said(at(11, 30, 17), 'Can you grab milk on the way home?', {
      sender: 'Sam Vale',
      conversation: '+447700900107'
    }),
    at(11, 30, 18),
    { keep: true, kind: 'ask', due: { day: '2026-11-30' } }
  );
  await refresh(db, [], at(12, 3, 9));
  const by = Object.fromEntries((await rows()).map((k) => [k.kind, k]));
  // A week gone by: passed, off the open list (docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md).
  assert.equal(by.promise.status, 'past');
  assert.ok(by.promise.history.some((h) => h.change === PASSED.closed));
  // Three days overdue is still on the list, overdue, and Uuli asks once whether it is done.
  assert.equal(by.ask.status, 'open');
  assert.equal(by.ask.due_day, '2026-11-30');
  assert.equal(by.ask.ask_again, true);
  const asked = by.ask.history.filter((h) => PASSED.is(h.change));
  assert.equal(asked.length, 1);
  assert.equal(asked[0].doubt, 'done');
  // Asked once: "Still to do" puts the question away and the next refresh does not ask again.
  await db.query(`update keepers set ask_again = false where id = $1`, [by.ask.id]);
  await refresh(db, [], at(12, 4, 9));
  const again = (await rows()).find((k) => k.id === by.ask.id)!;
  assert.equal(again.ask_again, false);
  assert.equal(again.history.filter((h) => PASSED.is(h.change)).length, 1);
});
