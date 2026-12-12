// The one scam check and everything that reads it: the watcher's warnings (Your list, Home and
// Defender), their titles, a chat's passages, Make something's reply picker and the panel's draft.
// The card of steps a chat makes after the user acted on a scam is tested in `scam-steps.test.ts`.
// The check reads one format, a known firm's name in someone else's web address, never wording
// (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md). Every sender and message
// here is made up. No AI is called.
process.env.TZ = 'Europe/London';

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Msg } from '@uuli/funnel';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('scams', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { scamCheck, scamTitle, firstWords, selectedScam, noReplyLine } =
  await import('#lib/server/scams.ts');
const { candidates } = await import('#lib/server/watch/extract.ts');
const { keep } = await import('#lib/server/watch/keepers.ts');
const { replyables } = await import('#lib/server/drafts.ts');
const { passagePart } = await import('#lib/server/passages/part.ts');
const { overlayAsk } = await import('#lib/server/overlay.ts');
type Keeper = import('#lib/server/watch/keepers.ts').Keeper;

const mem = await memory();
const db = mem.db;

beforeEach(async () => {
  await db.query(`delete from keepers`);
  await db.query(`delete from moments`);
});

/** A line from a number Contacts does not know. */
const stranger = (text: string) => ({ fromMe: false, text });
/** A line from someone in Contacts. */
const odile = (text: string) => ({
  fromMe: false,
  text,
  sender: 'Odile Brack',
  conversationName: 'Odile Brack'
});

test("the check reads one format: a known firm's name in someone else's web address", () => {
  const scams = [
    'Your item could not be left. Book a new slot at dhl-parcel-slot.example/r',
    'Account on hold. Sign in at paypal-account-check.example/verify to keep it open',
    'Your parcel is waiting: pay the redelivery fee at royalmail-redeliver.example'
  ];
  for (const text of scams) assert.ok(scamCheck(stranger(text)), text);
  // From someone in Contacts too: the link is the sign, not who sent it.
  assert.ok(scamCheck(odile('Can you check this for me? paypal-refund-desk.example/claim')));
});

test('a line with no such link is no scam to the check, however it is worded', () => {
  const fine = [
    stranger(
      'Your parcel from Fennick Books is out for delivery today. Track it at fennickbooks.example/track'
    ),
    stranger('Reply Y to confirm your dental check-up on Tuesday at 10:20'),
    stranger("Hi it's Tomasz from the allotment, can you pay the water money today? £6"),
    stranger('Your code is 551203. Never share it, not even with us.'),
    // A firm's own address is no disguise.
    stranger('Your receipt is at paypal.com/activity'),
    // Wording alone is never read: with sorting on, the user's AI says what is a scam.
    stranger(
      "Dad its me, my phone smashed so this is my new number. Can you send £180 for rent today, I'll pay you back"
    ),
    odile('Pay the fee for the canal trip today, link is canalclub.example/trip'),
    { fromMe: true, text: 'Testing my own page at paypal-sandbox-test.example/x' }
  ];
  for (const m of fine) assert.equal(scamCheck(m), null, m.text);
});

test('a warning names the message by its first words, never by its link', () => {
  const text =
    'Delivery attempt failed. Book a new slot within 12 hours at dhl-parcel-slot.example/fix';
  const v = scamCheck(stranger(text));
  assert.ok(v);
  assert.equal(v.why, "has a link made to look like a known firm's");
  assert.match(scamTitle(v), /^Looks like a scam: "Delivery attempt failed/);
  assert.doesNotMatch(scamTitle(v), /dhl-parcel-slot/);
  assert.equal(firstWords('Pay now at quick-pay.example/x'), 'Pay now at a link');
  // The watcher's candidate carries that title, with no reader and no AI.
  const msg: Msg = {
    app: 'Messages',
    id: 'imessage:1',
    at: new Date(2026, 11, 7, 9).toISOString(),
    fromMe: false,
    conversation: '+447700900999',
    group: false,
    text
  };
  const [c] = candidates(msg);
  assert.equal(c.kind, 'scam');
  assert.equal(c.title, scamTitle(v));
});

let row = 100;
/** A message from the unknown number +447700900999, at `hour` on Mon 7 Dec 2026. */
const unknownLine = (text: string, hour: number): Msg => ({
  app: 'Messages',
  id: `imessage:${++row}`,
  at: new Date(2026, 11, 7, hour).toISOString(),
  fromMe: false,
  conversation: '+447700900999',
  group: false,
  text
});
const scamRows = async () =>
  (await db.query<Keeper>(`select * from keepers where kind = 'scam' order by found`)).rows;

test('more scams in a conversation with an open warning join it, saying what came', async () => {
  const now = new Date(2026, 11, 7, 18);
  const lines = [
    unknownLine('Book a new delivery slot at dhl-parcel-slot.example/claim', 9),
    unknownLine('Last chance: your parcel goes back tonight. dhl-parcel-slot.example/now', 15)
  ];
  for (const m of lines) for (const c of candidates(m)) await keep(db, c, undefined, now);
  const scams = await scamRows();
  assert.equal(scams.length, 1);
  assert.equal(scams[0].evidence.length, 2);
  assert.match(scams[0].history[0].change, /^Why: it has a link made to look like a known firm's/);
  assert.match(scams[0].history.at(-1)!.change, /^Another like it: "Last chance/);
  assert.match(scams[0].title, /^Looks like a scam: "Book a new delivery slot/);
});

test('the sorter cannot drop or rename what the check calls a scam', async () => {
  const now = new Date(2026, 11, 7, 18);
  const m = unknownLine('Earn £90 an hour, set up your payout at paypal-payouts.example/start', 12);
  const [c] = candidates(m);
  assert.equal(c.kind, 'scam');
  await keep(db, c, { keep: false }, now);
  await keep(
    db,
    { ...c, msg: { ...m, id: 'imessage:sorted' } },
    { keep: true, kind: 'ask', title: 'Set up a payout' },
    now
  );
  const scams = await scamRows();
  assert.equal(scams.length, 1);
  assert.match(scams[0].title, /^Looks like a scam: "Earn £90 an hour/);
});

test('Make something never offers a flagged scam as a message to reply to', async () => {
  const now = new Date();
  const at = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  await db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me) values
       ('imessage:201', $1, 'messages', 'Messages', 'message', 'Someone',
        'Your direct debit failed. Update your bank details within 12 hours at paypal-billing-fix.example/fix',
        null, '+447700900999', false),
       ('imessage:202', $1, 'messages', 'Messages', 'message', 'Someone',
        'Ring me back on this number about your account', null, '+447700900888', false),
       ('imessage:203', $2, 'messages', 'Messages', 'message', 'Odile Brack',
        'Are you still bringing the folding chairs on Saturday?', 'Odile Brack', '+447700900301', false)`,
    [at(1), at(2)]
  );
  // The second one the check lets by, but the watcher (or the user's AI) flagged it.
  await db.query(
    `insert into keepers (id, kind, title, detail, who, app, title_by, status, found, evidence) values
       ('k:flagged', 'scam', 'Looks like a scam: "Ring me back on this number…"',
        'Ring me back on this number about your account', null, 'Messages', 'them', 'open', $1,
        '["imessage:202"]'::jsonb)`,
    [at(1)]
  );
  const offered = await replyables(now);
  assert.deepEqual(
    offered.map((r) => r.ref),
    ['message:imessage:203']
  );
});

test('the panel will not draft a reply to a scam, and says why, before any AI is asked', async () => {
  await mem.setSetting('access', { sources: {}, folders: [], agent: { cli: 'claude' } });
  try {
    const fresh = await overlayAsk('draft', {
      app: 'Messages',
      selection: 'Su paquete está retenido. Pague 1,99 € hoy mismo en dhl-entrega-pago.example/es'
    });
    assert.ok('error' in fresh);
    assert.match(
      fresh.error,
      /^This looks like a scam: it has a link made to look like a known firm's/
    );
    assert.match(fresh.error, /Uuli did not draft a reply/);
    // One the list already flagged, selected in part, is known by its words.
    const flagged = [{ detail: 'Ring me back on this number about your account' }];
    const v = selectedScam('ring me back on this number', flagged);
    assert.ok(v);
    assert.match(noReplyLine(v), /^This looks like a scam/);
    assert.equal(selectedScam('Are you still bringing the folding chairs?', flagged), null);
  } finally {
    await mem.setSetting('access', null);
  }
});

test("a chat's passage of a scam says Uuli's check flagged it, and never why", () => {
  const scam = passagePart(
    {
      kind: 'message',
      title: null,
      text: 'Your direct debit failed. Update your bank details within 12 hours at paypal-billing-fix.example/fix',
      at: new Date(2026, 11, 7),
      from_me: false,
      who: null
    },
    700
  );
  assert.match(scam.head ?? '', /Uuli's scam check: looks like a scam$/);
  assert.doesNotMatch(scam.head ?? '', /paypal-billing-fix/);
  const friend = passagePart(
    {
      kind: 'message',
      title: 'Odile Brack',
      text: 'Are you still bringing the folding chairs on Saturday?',
      at: new Date(2026, 11, 7),
      from_me: false,
      who: 'Odile Brack'
    },
    700
  );
  assert.doesNotMatch(friend.head ?? '', /scam/);
});

// Decision 16 of round 2: with sorting off, a link from someone the user does not know is never an
// ask. Its card says "Check this before you act". Only the sender and whether a link is there are
// read, never the words.
const { readOnMac } = await import('#lib/server/processors/commitments.ts');
const { unknownWithLink } = await import('#lib/server/scams.ts');

/** A received message as the watcher reads it, from a handle. */
const line = (id: string, text: string, extra: Partial<Msg> = {}): Msg => ({
  id,
  app: 'Messages',
  at: new Date().toISOString(),
  fromMe: false,
  conversation: `+1555${id.replace(/\D/g, '').padStart(7, '0')}`,
  group: false,
  text,
  ...extra
});

test('a link from someone not in Contacts is a card to check first, whatever it says', () => {
  const v = unknownWithLink(
    stranger('Could you sign for it? details at fennickbooks.example/t'),
    false
  );
  assert.ok(v?.check);
  assert.equal(
    scamTitle(v!),
    'Check this before you act: "Could you sign for it? details at a link"'
  );
  // Known, or no link, or their own line: nothing.
  assert.equal(unknownWithLink(stranger('fennickbooks.example/t'), true), null);
  assert.equal(unknownWithLink(stranger('Could you sign for the parcel?'), false), null);
  assert.equal(unknownWithLink({ fromMe: true, text: 'see fennickbooks.example/t' }, false), null);
});

test('with sorting off, a stranger’s link is set apart; the same link from a contact is not', async () => {
  const text = 'Can you confirm the order today? fennickbooks.example/confirm';
  const asking = async () => ({
    scores: { ask: 1, promise: 0, moved: 0, called_off: 0 },
    kinds: ['ask' as const]
  });
  const { useAskReader } = await import('@uuli/models');
  useAskReader(asking);
  try {
    await readOnMac(
      db,
      [
        line('imessage:9101', text),
        line('imessage:9102', text, { contact: true, sender: 'Odile Brack' })
      ],
      new Date()
    );
  } finally {
    useAskReader(null);
  }
  const rows = (
    await db.query<{ kind: string; title: string; evidence: string[] }>(
      `select kind, title, evidence from keepers order by kind`
    )
  ).rows;
  const scam = rows.find((r) => r.kind === 'scam');
  assert.ok(scam?.title.startsWith('Check this before you act: "Can you confirm the order today?'));
  assert.ok(!scam?.title.includes('fennickbooks'), 'never its link');
  assert.ok(scam?.evidence.includes('imessage:9101'));
  const ask = rows.find((r) => r.kind === 'ask');
  assert.ok(ask?.evidence.includes('imessage:9102'), 'from a contact, it is an ask as before');
  assert.equal(rows.length, 2);
});
