// With no AI, a mail asks something of the user only when it is on their To line and from someone
// they deal with, or names them exactly as stored; "Not for me" holds in what recall offers to plan
// on (docs/decisions/2026-12-08_a-mail-asks-you-only-when-it-is-to-you.md,
// docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md). Whether the words ask is
// the reader's (`read`), never a word rule. Every person, club and address here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Msg } from '@uuli/funnel';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('mail-to-you', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { aimOf, aimedOnly, candidates } = await import('../src/lib/server/watch/extract.ts');
const { mailAsLine } = await import('../src/lib/server/watch/mail-line.ts');
const { dealtWith } = await import('../src/lib/server/processors/commitments.ts');
const { messageEvent, messageOf } = await import('../src/lib/server/sources/messages.ts');
const { notTheirs, NOT_THEIRS } = await import('../src/lib/server/recall/not-theirs.ts');

const SENT = '2026-11-30T18:00:00Z';
/** What the reader on the Mac gives a line it reads as an ask. */
const ASKS = {
  scores: { ask: 0.97, promise: 0, moved: 0, called_off: 0 },
  kinds: ['ask' as const]
};

/** A received mail from the rowing club's secretary that asks for a fee by a date. */
function clubMail(over: Partial<Msg> = {}): Msg {
  return {
    app: 'Mail',
    id: 'mail:41',
    at: SENT,
    fromMe: false,
    conversation: 'secretary@riversiderowing.example',
    conversationName: 'Hal Brennan',
    group: true,
    sender: 'Hal Brennan',
    subject: 'Spring regatta: entry fees',
    text: 'Hello all,\n\nPlease pay your regatta entry fee (£18) by Thursday 3 December so we can enter the crews.\n\nHal',
    addressed: 'none',
    ...over
  };
}

const names = ['Tamsin'];
const asks = (m: Msg, ctx: { dealtWith?: boolean; replyToMine?: boolean } = {}) => {
  const line = mailAsLine(m);
  const aim = aimOf(line, { names, replyToMine: false, ...ctx });
  return {
    aim,
    asks: aimedOnly(candidates(line, ASKS), aim).some((c) => c.kind === 'ask')
  };
};

test('a group mail from someone the user never dealt with asks nothing of them', () => {
  assert.equal(candidates(mailAsLine(clubMail()), ASKS)[0]?.kind, 'ask', 'the words alone ask');
  assert.deepEqual(asks(clubMail(), { dealtWith: false }), { aim: 'none', asks: false });
  // On their To line with the rest of the club, still from a stranger: no ask.
  assert.deepEqual(asks(clubMail({ addressed: 'to' }), { dealtWith: false }), {
    aim: 'none',
    asks: false
  });
});

test('a mail to the user alone from someone new asks nothing of them, whatever it asks by when', () => {
  // With no AI, no date is read from the words, so a date gives a stranger's mail no weight.
  assert.deepEqual(asks(clubMail({ addressed: 'to', group: false }), { dealtWith: false }), {
    aim: 'none',
    asks: false
  });
  // Only copied, or sent to a group: no ask either.
  assert.equal(asks(clubMail({ addressed: 'cc', group: false }), { dealtWith: false }).asks, false);
  assert.equal(asks(clubMail({ addressed: 'to', group: true }), { dealtWith: false }).asks, false);
});

test('a mail is one line: its subject, then its text as written, cut to 600 characters', () => {
  const line = mailAsLine(clubMail({ text: `Hello all,\n\n${'Row on. '.repeat(100)}` }));
  assert.ok(line.text.startsWith('Spring regatta: entry fees\nHello all,'));
  assert.equal(line.text.length, 600);
  // Any other app's line is left as it is.
  const chat = { ...clubMail(), app: 'Messages' };
  assert.equal(mailAsLine(chat), chat);
});

test('a mail that only copies the user, or reaches them through a list, is never their ask', () => {
  assert.equal(asks(clubMail({ addressed: 'cc' }), { dealtWith: true }).asks, false);
  assert.equal(asks(clubMail({ addressed: 'none' }), { dealtWith: true }).asks, false);
});

test('a mail on their To line from someone they deal with, or naming them, is an ask', () => {
  assert.deepEqual(asks(clubMail({ addressed: 'to', group: false }), { dealtWith: true }), {
    aim: 'direct',
    asks: true
  });
  assert.equal(asks(clubMail({ addressed: 'to' }), { dealtWith: true }).asks, true);
  // Their name exactly as stored counts, even from a stranger and only copied.
  const named = clubMail({
    addressed: 'cc',
    text: 'Tamsin, please pay your regatta entry fee (£18) by Thursday 3 December.'
  });
  assert.deepEqual(asks(named, { dealtWith: false }), { aim: 'named', asks: true });
  // A mail read before Uuli knew how it was addressed, from someone they deal with, still asks.
  assert.equal(
    asks(clubMail({ addressed: undefined, group: false }), { dealtWith: true }).asks,
    true
  );
});

test('how a mail reached the user goes through the log and back', () => {
  const m = clubMail({ addressed: 'cc', contact: true });
  const back = messageOf({ ...messageEvent(m, SENT), seq: 1 } as never);
  assert.equal(back?.addressed, 'cc');
  assert.equal(back?.contact, true);
  assert.equal(back?.group, true);
});

test('someone the user deals with: in Contacts, or written to before', async () => {
  const db = (await memory()).db;
  assert.equal(await dealtWith(db, clubMail({ contact: true })), true);
  assert.equal(await dealtWith(db, clubMail()), false);
  await db.query(
    `insert into moments (id, source, kind, at, conversation, from_me, app, title)
     values ('mail:7', 'mail', 'message', $1, 'secretary@riversiderowing.example', true, 'Mail', 'Re: crews')`,
    ['2026-11-20T10:00:00Z']
  );
  assert.equal(await dealtWith(db, clubMail()), true);
});

test('what is not theirs: an item waved off as not for them, and mail not on their To line', async () => {
  const db = (await memory()).db;
  await db.query(
    `insert into keepers (id, kind, title, status, reason, evidence)
     values ('k:kiln', 'ask', 'Glaze your three test tiles by Friday', 'dismissed', 'not-mine', $1::jsonb),
            ('k:fence', 'ask', 'Mend the fence panel', 'dismissed', 'no-action', $2::jsonb)`,
    [JSON.stringify(['mail:12']), JSON.stringify(['imessage:5'])]
  );
  await db.query(
    `insert into events (id, at, seen, source, kind, body) values
       ('mail:20', $1, $1, 'mail', 'message', '{"addressed":"cc"}'),
       ('mail:21', $1, $1, 'mail', 'message', '{"addressed":"none"}'),
       ('mail:22', $1, $1, 'mail', 'message', '{"addressed":"to"}')`,
    [SENT]
  );
  const not = await notTheirs(db);
  assert.equal(not.get('mail:12'), NOT_THEIRS.said);
  assert.equal(not.get('mail:20'), NOT_THEIRS.copied);
  assert.equal(not.get('mail:21'), NOT_THEIRS.group);
  assert.equal(not.has('mail:22'), false, 'a mail to them is theirs');
  assert.equal(not.has('messages:imessage:5'), false, '"No action needed" is not "not for me"');
});
