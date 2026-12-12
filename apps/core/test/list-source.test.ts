// Where a list item came from: the quote the Mac checks against its line, the conversation around
// its message, the link "Open in" uses, the lane for what Uuli is not sure is the user's, and the
// offer to stop listing from a place waved off three times. No AI is called and no app is opened.
// Everyone and every place here is made up.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('list-source', { scan: true });

const { memory } = await import('@uuli/memory');
const { quoteIn } = await import('#lib/server/watch/sort.ts');
const { chatLink, itemSource, openSource } = await import('#lib/server/watch/source.ts');
const { answer } = await import('#lib/server/watch/keepers.ts');
const { takeBack } = await import('#lib/server/undo.ts');
const { keepListing, mutedKeys, muteOffers, placeKey, setMuted, OFFER_AT } =
  await import('#lib/server/watch/muted.ts');
const { orderList } = await import('#lib/server/order/index.ts');
const { listedLines } = await import('#lib/server/processors/commitments.ts');
const { listRow, listRows } = await import('#lib/server/truth/list.ts');
const { hasSource, shownQuote, sourcePlace } = await import('#lib/keepers/source.ts');

const mem = await memory();
const db = mem.db;

beforeEach(async () => {
  await db.query(`delete from keepers`);
  await db.query(`delete from passages`);
  await db.query(`delete from settings where key = 'list-muted'`);
});

/** The section of Your list an item is in now. */
async function sectionNow(id: string): Promise<string | undefined> {
  const { ordered } = await orderList(new Date('2026-12-10T16:00:00Z'));
  return ordered.items.find((p) => p.id === id)?.section;
}

/** A list row as the watcher keeps one. */
async function item(id: string, over: Record<string, unknown> = {}): Promise<void> {
  const k = {
    kind: 'ask',
    title: `Job ${id}`,
    who: 'Pia',
    app: 'Slack',
    conversation: 'Slack:Allotment:#plots',
    channel: '#plots (Allotment)',
    status: 'open',
    reason: null,
    evidence: [] as string[],
    found: '2026-12-10T15:00:00Z',
    quote: null,
    unsure: false,
    sorter: 'ai',
    committed: false,
    due: null as string | null,
    ...over
  };
  await db.query(
    `insert into keepers (id, kind, title, who, app, conversation, channel, status, reason,
       evidence, found, quote, unsure, sorter, committed, due)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16)`,
    [
      id,
      k.kind,
      k.title,
      k.who,
      k.app,
      k.conversation,
      k.channel,
      k.status,
      k.reason,
      JSON.stringify(k.evidence),
      k.found,
      k.quote,
      k.unsure,
      k.sorter,
      k.committed,
      k.due
    ]
  );
}

test('a quote is kept only when the line holds those words, spaces, case and curly marks aside', () => {
  const line = 'Mara, can you bring the  long hose on Saturday? It’s in the shed.';
  assert.equal(quoteIn(line, 'bring the long hose on Saturday'), 'bring the long hose on Saturday');
  assert.equal(quoteIn(line, "it's in the SHED"), "it's in the SHED");
  assert.equal(quoteIn(line, 'bring the spare ladder'), undefined);
  assert.equal(quoteIn(line, ''), undefined);
  assert.equal(quoteIn(line, null), undefined);
  assert.equal(quoteIn('x '.repeat(300), 'x '.repeat(150))?.length, 200);
});

test('the conversation around an item is its own channel, in time order, its message marked', async () => {
  const line = (n: number, minute: number, text: string, conversation: string, mine = false) => ({
    id: `msg:alert:${n}`,
    source: 'messages',
    kind: 'alert',
    item: `alert:${n}`,
    text,
    at: `2026-12-10T14:${String(minute).padStart(2, '0')}:00Z`,
    from_me: mine,
    who: mine ? null : 'Pia',
    conversation,
    app: 'Slack'
  });
  await mem.upsertPassages([
    line(1, 50, 'The gate was left open again', 'Slack:Allotment:#plots'),
    line(2, 55, 'Mara could you bring the long hose on Saturday?', 'Slack:Allotment:#plots'),
    line(3, 56, 'A line from another channel', 'Slack:Allotment:#seeds'),
    line(4, 59, 'Will do', 'Slack:Allotment:#plots', true)
  ]);
  // A later line, after the item was found.
  await mem.upsertPassages([
    { ...line(5, 0, 'Thank you', 'Slack:Allotment:#plots'), at: '2026-12-10T15:30:00Z' }
  ]);
  await item('a', { evidence: ['alert:2'], quote: 'bring the long hose on Saturday' });
  const source = await itemSource(db, 'a');
  assert.ok(source);
  assert.deepEqual(
    source.lines.map((l) => [l.text, l.mine, l.evidence]),
    [
      ['The gate was left open again', false, false],
      ['Mara could you bring the long hose on Saturday?', false, true],
      ['Will do', true, false],
      ['Thank you', false, false]
    ]
  );
  assert.equal(source.where, '#plots (Allotment)');
  assert.equal(source.quote, 'bring the long hose on Saturday');
  assert.equal(source.opens, true);
  assert.equal(await itemSource(db, 'no-such-item'), null);
});

test('Open in links only a one-to-one chat by its handle, and a test opens nothing', async () => {
  const k = (app: string, conversation: string, channel: string | null = null) =>
    chatLink({ app, conversation, channel });
  assert.equal(k('Messages', '+15550100'), 'imessage://%2B15550100');
  assert.equal(k('Messages', 'pia@example.com'), 'imessage://pia%40example.com');
  assert.equal(k('Messages', 'chat123456789'), null);
  assert.equal(k('Messages', '+15550100', 'Allotment'), null);
  assert.equal(k('WhatsApp', '15550100@s.whatsapp.net'), 'whatsapp://send?phone=15550100');
  assert.equal(k('WhatsApp', '120363000000@g.us'), null);
  assert.equal(k('Slack', 'Slack:Allotment:#plots'), null);
  // Never a handle that could carry anything but a number or an address.
  assert.equal(k('Messages', '+15550100 --args'), null);
  await item('a', { evidence: ['alert:1'] });
  assert.equal(await openSource('a'), 'no-app');
});

test('an item Uuli is not sure of sits apart until the user says it is theirs', async () => {
  await item('a', { unsure: true });
  const before = await listRow('a');
  assert.ok(before);
  assert.equal(before.unsure, true);
  assert.equal(await sectionNow('a'), 'unsure');
  await answer(db, 'a', 'yours');
  const after = await listRow('a');
  assert.ok(after);
  assert.equal(after.unsure, false);
  assert.equal(after.status, 'open');
  assert.equal(await sectionNow('a'), 'waiting');
});

test('Yes, it is mine keeps a question the item still asks, and Undo puts the doubt back', async () => {
  await item('a', { unsure: true });
  const asked = { at: '2026-12-10T15:00:00Z', change: 'Which day is it?', doubt: 'day' };
  await db.query(`update keepers set ask_again = true, history = $2::jsonb where id = $1`, [
    'a',
    JSON.stringify([asked])
  ]);
  const undo = await answer(db, 'a', 'yours');
  const mine = await listRow('a');
  assert.equal(mine?.unsure, false);
  assert.equal(mine?.ask_again, true);
  assert.equal(mine?.history.at(-1)?.doubt, 'day');
  assert.ok(undo);
  assert.equal(await takeBack(db, undo), true);
  assert.equal((await listRow('a'))?.unsure, true);
});

test('Not for me on an unsure item takes it off, and Undo brings it back still unsure', async () => {
  await item('a', { unsure: true });
  const undo = await answer(db, 'a', 'dismiss', undefined, 'not-mine');
  const gone = await listRow('a');
  assert.equal(gone?.status, 'dismissed');
  assert.equal(gone?.reason, 'not-mine');
  assert.ok(undo);
  assert.equal(await takeBack(db, undo), true);
  const back = await listRow('a');
  assert.equal(back?.status, 'open');
  assert.equal(back?.unsure, true);
});

test('Clear these never takes an item Uuli is not sure of', async () => {
  const old = { found: '2026-11-20T15:00:00Z' };
  await item('old', old);
  await item('old-unsure', { ...old, unsure: true });
  await answer(db, '', 'clear-older');
  assert.equal((await listRow('old'))?.status, 'dismissed');
  const kept = await listRow('old-unsure');
  assert.equal(kept?.status, 'open');
  assert.equal(kept?.unsure, true);
});

test('an unsure item is in no reader’s list but Your list’s own, and is never slipping', async () => {
  await item('sure');
  await item('maybe', {
    unsure: true,
    kind: 'promise',
    committed: true,
    due: '2026-12-10T15:30:00Z'
  });
  const ids = async (q: Parameters<typeof listRows>[0]) => (await listRows(q)).map((k) => k.id);
  assert.deepEqual(await ids({ status: 'open' }), ['sure']);
  assert.deepEqual(await ids({ status: 'all' }), ['sure']);
  assert.deepEqual((await ids({ status: 'open', unsure: true })).sort(), ['maybe', 'sure']);
  assert.equal((await listRow('maybe'))?.id, 'maybe');
  const { ordered } = await orderList(new Date('2026-12-10T16:00:00Z'));
  const placed = ordered.items.find((p) => p.id === 'maybe');
  assert.equal(placed?.section, 'unsure');
  assert.equal(placed?.mark ?? null, null);
});

test('a mail item shows its own mail, never an attachment or the same address in Messages', async () => {
  const base = {
    source: 'mail',
    kind: 'message',
    at: '2026-12-10T14:55:00Z',
    from_me: false,
    who: 'Pia',
    conversation: 'pia@example.com',
    app: 'Mail'
  };
  await mem.upsertPassages([
    { ...base, id: 'msg:mail:42', item: 'mail:42', text: 'Rota: can you send the rota tonight?' },
    { ...base, id: 'mail:42:1#0', item: 'mail:42:1', kind: 'doc', text: 'The rota as a sheet' },
    {
      ...base,
      id: 'msg:imessage:7',
      item: 'imessage:7',
      source: 'messages',
      app: 'Messages',
      text: 'See you at the gate'
    }
  ]);
  await item('m', {
    app: 'Mail',
    conversation: 'pia@example.com',
    channel: null,
    evidence: ['mail:42']
  });
  const source = await itemSource(db, 'm');
  assert.deepEqual(
    source?.lines.map((l) => [l.id, l.evidence]),
    [['msg:mail:42', true]]
  );
});

test('a later message an item rests on shows, however far from the first', async () => {
  const at = (n: number) => new Date(Date.parse('2026-12-10T15:00:00Z') + n * 60_000).toISOString();
  await mem.upsertPassages(
    Array.from({ length: 30 }, (_, n) => ({
      id: `msg:alert:${n}`,
      source: 'messages',
      kind: 'alert',
      item: `alert:${n}`,
      text: `Line ${n}`,
      at: at(n),
      from_me: false,
      who: 'Pia',
      conversation: 'Slack:Allotment:#plots',
      app: 'Slack'
    }))
  );
  await item('a', { evidence: ['alert:0', 'alert:25'], found: at(0) });
  const lines = (await itemSource(db, 'a'))?.lines ?? [];
  assert.deepEqual(
    lines.filter((l) => l.evidence).map((l) => l.text),
    ['Line 0', 'Line 25']
  );
  assert.ok(
    lines.some((l) => l.text === 'Line 24'),
    'the line before the later message shows'
  );
  assert.equal(new Set(lines.map((l) => l.id)).size, lines.length);
});

test('taking an unsure item on also answers that it is theirs', async () => {
  await item('a', { unsure: true });
  await answer(db, 'a', 'commit');
  assert.equal((await listRow('a'))?.unsure, false);
});

test('three Not for me from one place offer to stop listing from it, by its key', async () => {
  const waved = { status: 'dismissed', reason: 'not-mine' };
  await item('a', waved);
  await item('b', waved);
  assert.deepEqual(await muteOffers(), []);
  await item('c', waved);
  // Another reason, another place and an open item never count.
  await item('d', { status: 'dismissed', reason: 'no-action' });
  await item('e', { ...waved, conversation: 'Slack:Allotment:#seeds', channel: '#seeds' });
  await item('f');
  assert.equal(OFFER_AT, 3);
  assert.deepEqual(await muteOffers(), [
    { conversation: 'Slack:Allotment:#plots', app: 'Slack', name: '#plots (Allotment)', count: 3 }
  ]);

  const [place] = await muteOffers();
  await setMuted(place, true);
  assert.deepEqual([...(await mutedKeys())], [placeKey('Slack', 'Slack:Allotment:#plots')]);
  assert.deepEqual(await muteOffers(), []);
  await setMuted(place, false);
  assert.deepEqual([...(await mutedKeys())], []);
  assert.equal((await muteOffers()).length, 1);

  await keepListing(place);
  assert.deepEqual(await muteOffers(), []);
  assert.deepEqual([...(await mutedKeys())], []);
});

test('one address in two apps is two places: muting Mail leaves Messages listed', async () => {
  const waved = { status: 'dismissed', reason: 'not-mine', channel: null };
  const pia = 'pia@example.com';
  for (const id of ['a', 'b', 'c']) await item(id, { ...waved, app: 'Mail', conversation: pia });
  await item('d', { ...waved, app: 'Messages', conversation: pia });
  const offers = await muteOffers();
  assert.deepEqual(
    offers.map((p) => [p.app, p.conversation, p.count]),
    [['Mail', pia, 3]]
  );
  // Two presses at once both stay.
  await Promise.all([
    setMuted(offers[0], true),
    setMuted({ app: 'Slack', conversation: 'Slack:Allotment:#seeds', name: '#seeds' }, true)
  ]);
  const keys = await mutedKeys();
  assert.equal(keys.size, 2);
  assert.equal(keys.has(placeKey('Mail', pia)), true);
  assert.equal(keys.has(placeKey('Messages', pia)), false);
});

test('a card names the app and place, and shows the quote only when it adds something', () => {
  assert.equal(
    sourcePlace({ app: 'Slack', channel: '#plots (Allotment)', who: 'Pia' }),
    'Slack · #plots (Allotment)'
  );
  assert.equal(sourcePlace({ app: 'Messages', channel: null, who: 'Pia' }), 'Messages · Pia');
  // By the message it rests on, whoever changed it last: a corrected item keeps its source.
  const from = { app: 'Slack', conversation: 'Slack:Allotment:#plots', evidence: ['alert:1'] };
  assert.equal(hasSource(from), true);
  assert.equal(hasSource({ ...from, app: null }), false);
  // What the user typed has no conversation.
  assert.equal(hasSource({ ...from, conversation: null }), false);
  assert.equal(hasSource({ ...from, evidence: [] }), false);
  const k = { title: 'Bring the long hose', detail: 'Mara could you bring the long hose?' };
  assert.equal(shownQuote({ ...k, quote: 'bring the long hose' }), 'bring the long hose');
  assert.equal(shownQuote({ ...k, quote: ' Mara could you bring the long hose? ' }), null);
  assert.equal(shownQuote({ ...k, quote: null }), null);
});

test('a muted place makes no list item, but a scam there is still warned of', async () => {
  const place = { app: 'Slack', conversation: 'Slack:Allotment:#plots', name: '#plots' };
  await setMuted(place, true);
  const line = (id: string, text: string, conversation = place.conversation) => ({
    id,
    app: 'Slack',
    conversation,
    conversationName: '#plots (Allotment)',
    group: true,
    at: '2026-12-10T15:00:00Z',
    fromMe: false,
    sender: 'Pia',
    text
  });
  const read = await listedLines(
    db,
    [
      line('alert:1', 'Can someone water plot 4 tonight?'),
      line('alert:2', 'Account on hold. Sign in at paypal-account-check.example/verify'),
      line('alert:3', 'Can you bring the long hose?', 'Slack:Allotment:#seeds')
    ],
    new Date('2026-12-10T16:00:00Z')
  );
  assert.deepEqual(
    read.map((m) => m.id),
    ['alert:3']
  );
  const kept = await db.query<{ kind: string; evidence: string[] }>(
    `select kind, evidence from keepers`
  );
  assert.deepEqual(
    kept.rows.map((k) => [k.kind, k.evidence]),
    [['scam', ['alert:2']]]
  );
});
