// What a later line does to the list with no AI: a move the reader on this Mac reads, from the
// plan's own conversation, marks that plan as maybe changed; another scam in a conversation joins
// its warning; a promise caught up from days before still says what it answered; a calendar at
// another time asks. No words are read for a done, a thanks or a date
// (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md). Every clock is pinned and
// every row runs in London. No AI is called. Everyone here is made up.
process.env.TZ = 'Europe/London';

import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { useEmbedder } from '@uuli/models';
import type { UuliEvent } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('list-later-lines', { scan: true, tmp: true, closeMemory: true });

const { memory } = await import('@uuli/memory');
const { messageOf } = await import('#lib/server/sources/messages.ts');
const { candidates, lineAs } = await import('#lib/server/watch/extract.ts');
const { keep, noticeChanges, refresh } = await import('#lib/server/watch/keepers.ts');
const { daysAhead, TODAY_RULE, todayDate, todayLine } = await import('#lib/server/today.ts');
const { itemChanged } = await import('#lib/server/truth/bind.ts');
const { sureness } = await import('#lib/keepers/types.ts');
type Keeper = import('#lib/server/watch/keepers.ts').Keeper;
type KeeperKind = import('#lib/server/watch/extract.ts').KeeperKind;
type SorterResult = import('#lib/server/watch/sort.ts').SorterResult;
type AskRead = import('@uuli/models').AskRead;

/** A time in late 2026 on London's clock (month counted from 1). */
const at = (month: number, day: number, hour: number, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute);

const mem = await memory();
const db = mem.db;

// Told lines are embedded as they are kept: one fixed vector, no model.
before(() => useEmbedder(async (texts) => texts.map(() => Array(384).fill(0.05))));
after(() => useEmbedder(null));

beforeEach(async () => {
  await db.query(`delete from events`);
  await db.query(`delete from moments`);
  await db.query(`delete from passages`);
  await db.query(`delete from keepers`);
});

interface Who {
  sender: string;
  conversation: string;
  fromMe?: boolean;
  /** Log the line with no passage, as the list reads a caught-up line before passages are kept. */
  logOnly?: boolean;
}

let row = 0;
/** A message event as the messages source logs it, and (unless `logOnly`) its passage. */
async function said(sent: Date, text: string, who: Who): Promise<UuliEvent> {
  const id = `imessage:${++row}`;
  const ev: UuliEvent = {
    id: `messages:${id}`,
    at: sent.toISOString(),
    seen: sent.toISOString(),
    source: 'messages',
    kind: 'message',
    handles: [who.conversation],
    body: {
      app: 'Messages',
      conversation: who.conversation,
      conversationName: who.sender,
      ...(who.fromMe ? {} : { sender: who.sender }),
      fromMe: who.fromMe ?? false,
      group: false,
      text
    }
  };
  await mem.appendEvents([ev]);
  if (!who.logOnly)
    await db.query(
      `insert into passages (id, source, kind, item, text, at, from_me, who, conversation, app)
       values ($1, 'messages', 'message', $2, $3, $4, $5, $6, $7, 'Messages')`,
      [
        `msg:${id}`,
        id,
        text,
        sent.toISOString(),
        !!who.fromMe,
        who.fromMe ? null : who.sender,
        who.conversation
      ]
    );
  return ev;
}

/** How the line was read: as a kind (the reader's or the AI's), the reader's kinds, the AI's answer. */
interface Read {
  kind?: KeeperKind;
  read?: AskRead;
  sorted?: SorterResult;
}

/**
 * Says a line and reads it the way the list processor does: the link check, then a line kept as
 * the kind it was read as, then the reader's move and call-off check.
 */
async function line(sent: Date, text: string, who: Who, how: Read = {}): Promise<void> {
  const msg = messageOf(await said(sent, text, who));
  assert.ok(msg);
  const cands = candidates(msg);
  const kind = how.sorted?.kind ?? how.kind;
  if (!cands.length && kind) cands.push(lineAs(msg, kind, 'read'));
  for (const c of cands) await keep(db, c, how.sorted, sent);
  if (how.read) await noticeChanges(db, [{ msg, read: how.read }]);
}

/** The reader's read of a line that moves a plan. */
const MOVED: AskRead = { scores: { moved: 0.99 }, kinds: ['moved'] } as unknown as AskRead;

const rows = async () =>
  (await db.query<Keeper>(`select * from keepers order by found, kind`)).rows;
const byTitle = async (words: string) =>
  (await rows()).find((k) => k.title.includes(words)) ?? assert.fail(`no item: ${words}`);

const me = (who: Who): Who => ({ ...who, fromMe: true });

test("a promise caught up from days before says what it answered, from the log's own text", async () => {
  const nell = { sender: 'Nell Ash', conversation: '+447700900305', logOnly: true };
  await line(at(11, 15, 11), "I'm off to my sister's, Biscuit will need feeding", nell, {
    kind: 'ask'
  });
  await line(at(11, 15, 11, 3), 'Course I will', me(nell), { kind: 'promise' });
  assert.equal(
    (await byTitle('Course I will')).detail,
    "I'm off to my sister's, Biscuit will need feeding"
  );

  // One kept before that could be read gets it on the next refresh.
  await db.query(`update keepers set detail = null where kind = 'promise'`);
  await refresh(db, [], at(11, 16, 9));
  assert.equal(
    (await byTitle('Course I will')).detail,
    "I'm off to my sister's, Biscuit will need feeding"
  );
});

test('another scam in a conversation with an open warning joins it, saying what came', async () => {
  const scammer = { sender: '+18885550199', conversation: '+18885550199' };
  const scam = { kind: 'scam' as const };
  await line(
    at(11, 28, 15),
    'Your parcel is held. Pay the 1.45 fee within 24h at parcel-redeliver-fee.help/p',
    scammer,
    scam
  );
  await line(
    at(12, 1, 9),
    'Your parcel is still held. Pay the 1.45 fee within 24h at parcel-redeliver-fee.help/q',
    scammer,
    scam
  );
  const scams = (await rows()).filter((k) => k.kind === 'scam');
  assert.equal(scams.length, 1);
  assert.match(scams[0].title, /Your parcel is held/);
  assert.equal(scams[0].evidence.length, 2);
  assert.match(scams[0].history.at(-1)!.change, /^Another like it: "Your parcel is still held/);
});

test("a move read in a plan's own conversation marks it maybe changed, never a second plan", async () => {
  const rae = { sender: 'Rae Lund', conversation: '+351915550306' };
  await line(at(10, 25, 4), 'Save the date! The wedding is May 16 in Porto', rae, {
    sorted: { keep: true, kind: 'plan', title: 'Wedding in Porto', due: { day: '2027-05-16' } }
  });
  await line(at(12, 2, 5, 21), 'Venue moved to Braga, same date. Hotel block closes March 1', rae, {
    read: MOVED
  });
  const plans = (await rows()).filter((k) => k.kind === 'plan');
  assert.equal(plans.length, 1);
  assert.equal(plans[0].status, 'maybe-changed');
  assert.equal(plans[0].due_day ? String(plans[0].due_day).slice(0, 10) : null, '2027-05-16');
  assert.match(
    plans[0].history.at(-1)!.change,
    /^Rae Lund may have changed it: "Venue moved to Braga/
  );
});

test('after midnight the AI is told the calendar date, so "tomorrow" is the day the list calls tomorrow', () => {
  // 12:30 AM on Thursday 3 December is Thursday.
  const late = at(12, 3, 0, 30);
  assert.equal(todayDate(late), 'Thursday, December 3, 2026');
  assert.equal(todayLine(late), `Today: Thursday, December 3, 2026 at 12:30 AM. ${TODAY_RULE}`);
  assert.equal(
    todayLine(at(12, 2, 21, 5)),
    `Today: Wednesday, December 2, 2026 at 9:05 PM. ${TODAY_RULE}`
  );
});

test('the AI gets the coming days with their weekdays, worked out on the Mac, so it never counts one', () => {
  // Friday 4 December 2026 at 3:40 AM.
  const said = daysAhead(at(12, 4, 3, 40));
  assert.equal(said.includes('\n'), false);
  assert.match(said, /Fri 4 Dec \(today\), Sat 5 Dec \(tomorrow\)/);
  // Five weeks are named day by day, to a Sunday, then weeks by their Monday and Sunday.
  for (const d of ['Fri 18 Dec', 'Tue 29 Dec', 'Fri 1 Jan 2027', 'Sun 10 Jan 2027'])
    assert.ok(said.includes(d), d);
  assert.match(said, /Mon 11 Jan 2027 to Sun 17 Jan 2027/);
  assert.equal(said.includes('Tue 12 Jan'), false, 'a week names its Monday and Sunday only');
});

test('a calendar at a nearby other time is never "on your calendar": the time the user set stands, else Uuli asks', async () => {
  const dot = { sender: 'Dot Reeve', conversation: '+447700900307' };
  const calendar = [
    {
      id: 'ev1',
      eventId: 1,
      title: 'Nurse review',
      start: at(12, 3, 10).toISOString(),
      end: at(12, 3, 10, 30).toISOString(),
      calendar: 'Home',
      people: 0,
      repeats: false,
      call: false,
      cancelled: false,
      invited: false,
      allDay: false as const
    }
  ];
  // The AI read the user's line as the nurse review, a plan at 10:20 on Thursday.
  await line(at(11, 30, 9, 27), 'Yes, nurse review Thursday at 10:20', me(dot), {
    sorted: {
      keep: true,
      kind: 'plan',
      title: 'Nurse review',
      due: { at: at(12, 3, 10, 20).toISOString() }
    }
  });
  const nurse = () => byTitle('Nurse review');
  assert.equal((await nurse()).due && new Date((await nurse()).due!).getMinutes(), 20);

  await refresh(db, calendar, at(11, 30, 12));
  let k = await nurse();
  assert.notEqual(k.confidence, 'on-calendar');
  assert.equal(k.ask_again, true);
  assert.equal(k.history.at(-1)?.doubt, 'day');
  assert.match(k.history.at(-1)!.change, /^Your calendar says 10 AM, the message said 10:20 AM/);

  // The user sets the time on the item itself, so their word is bound to it by id.
  await itemChanged(
    k.id,
    'It is at 10:20, not 10.',
    { due: { at: at(12, 3, 10, 20).toISOString() } },
    at(11, 30, 13)
  );
  await refresh(db, calendar, at(11, 30, 14));
  k = await nurse();
  assert.equal(k.confidence, 'confirmed');
  assert.equal(
    sureness(k as never, at(11, 30, 14).getTime()),
    'you told Uuli 10:20 AM; your calendar still says 10 AM'
  );
});
