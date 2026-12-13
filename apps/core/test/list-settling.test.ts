// With no AI a later message settles nothing by its words: the user's inline reply joins the ask
// it answers, carries the day it was said, and is never a yes; titles are fenced as whoever wrote
// them; the Add box reads no date (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md).
// Every clock is pinned and every row runs in London. No AI is called. Everyone here is made up.
process.env.TZ = 'Europe/London';

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { UuliEvent } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('list-settling', { scan: true, tmp: true, closeMemory: true });

const { memory } = await import('@uuli/memory');
const { messageOf } = await import('#lib/server/sources/messages.ts');
const { lineAs } = await import('#lib/server/watch/extract.ts');
const { keep } = await import('#lib/server/watch/keepers.ts');
const { keepersContext, withTheirWords } = await import('#lib/server/watch/context.ts');
const { openGate } = await import('#lib/server/gate/index.ts');
const { POST: rememberRoute } = await import('../src/routes/api/remember/+server.ts');
type Keeper = import('#lib/server/watch/keepers.ts').Keeper;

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

let row = 0;
/** A message event as the messages source logs it, and its words kept as a passage. */
async function said(
  sent: Date,
  text: string,
  opts: { fromMe?: boolean; sender?: string; conversation?: string; replyTo?: UuliEvent } = {}
): Promise<UuliEvent> {
  const conversation = opts.conversation ?? '+447700900201';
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
 * Says a line and keeps it the way the list processor does with no AI, as the reader on this Mac
 * read it: someone's line as an ask, the user's own as a promise. Returns the logged event.
 */
async function line(
  sent: Date,
  text: string,
  opts: { fromMe?: boolean; sender?: string; conversation?: string; replyTo?: UuliEvent } = {},
  now = sent
): Promise<UuliEvent> {
  const ev = await said(sent, text, opts);
  const msg = messageOf(ev);
  assert.ok(msg);
  await keep(db, lineAs(msg, msg.fromMe ? 'promise' : 'ask', 'read on this Mac'), undefined, now);
  return ev;
}

const rows = async () =>
  (await db.query<Keeper>(`select * from keepers order by found, kind`)).rows;

/** The chat's list, others' words filled in, read at `now`. */
const chatList = async (now: Date) =>
  (await keepersContext(await openGate('chat'), true, now)).rows.map(withTheirWords).join('\n');

test('an item’s title is fenced as whoever wrote it, never as the person it is with', async () => {
  await mem.setSetting('access', { aiReadsText: true, sources: {}, folders: [] });
  const { slottedParts } = await import('#lib/server/recall/prompt.ts');
  const { titleWords } = await import('#lib/server/watch/context.ts');
  const base = { who: 'Gus Pine', title: 'Yes, the boat trip is Thursday at 9' };
  // The person's own message carries their name; the user's own words go as theirs; Uuli's none.
  assert.deepEqual(titleWords({ ...base, title_by: 'them' }).who, 'Gus Pine');
  assert.deepEqual(titleWords({ ...base, title_by: 'you' }), {
    who: null,
    words: base.title,
    quoted: false,
    yours: true
  });
  assert.equal(titleWords({ ...base, title_by: 'ai' }).who, null);
  const parts = slottedParts('Their list', [
    { text: 'Plan, from Gus Pine: ', theirs: [titleWords({ ...base, title_by: 'you' })] }
  ]);
  assert.deepEqual(parts[0], {
    heading: 'Their list',
    lines: ["Plan, from Gus Pine: (the user's words: A)"]
  });
  assert.deepEqual(parts[1], { yours: '[A] Yes, the boat trip is Thursday at 9' });
  // Sealed, the words follow "You:", never "Gus Pine:".
  const gate = await openGate('chat');
  const sealed = await gate.seal({ system: ['s'], prompt: parts });
  assert.match(sealed.prompt.text, /^You: <their_words_[0-9a-f]+>\[A\] Yes, the boat trip/m);
  assert.doesNotMatch(sealed.prompt.text, /Gus Pine: </);
});

test('a reply carries the day it was said, never a day its words name', async () => {
  const pal = { sender: 'Gus Pine', conversation: '+447700900297' };
  const ask = await line(
    at(12, 7, 11),
    'Can you pick up the bait from the shop for Sunday? I’ll drive',
    pal
  );
  await line(at(12, 7, 11, 5), 'Will do, I’m going past it tomorrow', {
    ...pal,
    fromMe: true,
    replyTo: ask
  });
  const list = await chatList(at(12, 7, 18));
  // The day it was said, so the AI reads "tomorrow" from then; the Mac reads no day from the words.
  assert.match(list, /you answered "Will do, I’m going past it tomorrow" on Mon 7 Dec, not a yes/);
});

test('the Add box with no AI reads no date', async () => {
  const event = {
    request: new Request('http://127.0.0.1/api/remember', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Pick up the cake Saturday morning before 12', typed: true })
    })
  } as Parameters<typeof rememberRoute>[0];
  const res = (await (await rememberRoute(event)).json()) as { ok: boolean; id: string };
  assert.equal(res.ok, true);
  // With no AI the line is kept as typed, and its day is set on the card's picker.
  const added = (await rows()).find((k) => k.id === res.id);
  assert.equal(added?.title, 'Pick up the cake Saturday morning before 12');
  assert.equal(added?.due, null);
});
