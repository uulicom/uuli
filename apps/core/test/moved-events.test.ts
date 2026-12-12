// A message that moves or calls off an event, kept as a claim on it (truth/moved.ts). The ask
// reader says whether a line moves or calls off a plan; the event is found only by id, through the
// list item whose evidence holds the message and is linked to that event, and the new time is that
// item's due. No title is matched by meaning, no date read from the words: with no linked item, or
// a linked item with no due, nothing is written. An invitation is left alone, and each message is
// read once. docs/decisions/2026-12-08_facts-hold-between-answers.md. Invented people only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { useAskReader, useEmbedder, type AskKind } from '@uuli/models';

const dir = mkdtempSync(join(tmpdir(), 'uuli-moved-'));
process.env.UULI_HOME = join(dir, 'uuli');
process.env.UULI_NO_WATCH = '1';
mkdirSync(process.env.UULI_HOME, { recursive: true });
after(() => rmSync(dir, { recursive: true, force: true }));

/** A word-count vector: texts that share words land near each other. */
function wordVector(text: string): number[] {
  const v = new Array<number>(384).fill(0);
  for (const w of text.toLowerCase().match(/\p{L}+|\d+/gu) ?? []) {
    let h = 0;
    for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % 384] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
/** The ask reader as a stand-in: each test says what a line holds. */
let reads = new Map<string, AskKind[]>();
before(() => {
  useEmbedder(async (texts) => texts.map(wordVector));
  useAskReader(async (text) => ({
    scores: { ask: 0, promise: 0, moved: 0, called_off: 0 },
    kinds: reads.get(text) ?? []
  }));
});
after(() => {
  useEmbedder(null);
  useAskReader(null);
});

const { memory } = await import('@uuli/memory');
const { messageEvent } = await import('../src/lib/server/sources/messages.ts');
const { noticeMovedEvents } = await import('../src/lib/server/truth/moved.ts');
const { events } = await import('../src/lib/server/truth/now.ts');
const { nodesAsCalendar } = await import('./claims-seed.ts');
const { slotNote } = await import('../src/lib/server/truth/say.ts');

const dec = (d: number, h = 0, m = 0) => new Date(2026, 11, d, h, m);
// Monday 7 Dec, evening.
const NOW = dec(7, 21);

let seq = 0;
async function said(text: string, fromMe = false, at = dec(7, 8, 12)) {
  const m = {
    id: `imessage:mv${++seq}`,
    at: at.toISOString(),
    fromMe,
    text,
    app: 'Messages',
    conversation: '+15550142',
    conversationName: 'Odile Varga',
    group: false,
    ...(fromMe ? {} : { sender: 'Odile Varga' })
  };
  await (await memory()).appendEvents([messageEvent(m, m.at)]);
  return { id: m.id, at: m.at, fromMe, text };
}

const calendar = (
  rows: { id: string; label: string; at: Date; invited?: boolean }[]
): Promise<void> =>
  nodesAsCalendar(
    rows.map((r) => ({
      id: r.id,
      label: r.label,
      at: r.at.toISOString(),
      facts: { invited: r.invited ?? false, minutes: 90 }
    })),
    NOW
  );

const startOf = async (id: string) =>
  (await events(dec(6), dec(31), { now: NOW })).find((e) => e.ref === `event:ev:${id}`);

const claimsOn = async (id: string) =>
  (await (await memory()).claims({ slots: ['event.start', 'event.on'] })).filter(
    (c) => c.subject === `event:ev:${id}`
  );

beforeEach(async () => {
  const mem = await memory();
  await mem.db.query(`delete from claims`);
  await mem.db.query(`delete from keepers`);
  reads = new Map();
});

/** A list item the watcher made from `msg`, linked to the event `ev`, due at `due`. */
async function linkedItem(
  id: string,
  msg: string,
  ev: string,
  due: { at: Date } | { day: string } | null
): Promise<void> {
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, committed, confidence, title_by, evidence, event_ref,
                          due, due_day)
     values ($1, 'plan', 'A plan with Odile', 'Odile Varga', true, 'heard', 'them', $2::jsonb, $3,
             $4, $5)`,
    [
      id,
      JSON.stringify([msg]),
      `ev:${ev}`,
      due && 'at' in due ? due.at.toISOString() : null,
      due && 'day' in due ? due.day : null
    ]
  );
}

test("a message on a list item linked to an event moves that event to the item's due, by id", async () => {
  await calendar([
    { id: 'pilates-c', label: 'Pilates class', at: dec(9, 7) },
    { id: 'pilates-d', label: 'Pilates class', at: dec(12, 7) }
  ]);
  const m = await said('Pilates class moved to Sunday at 8');
  reads.set(m.text, ['moved']);
  // The watcher joined the message to an item linked to the second class, due Sunday at 8.
  await linkedItem('k:pilates', m.id, 'pilates-d', { at: dec(13, 8) });
  assert.equal(await noticeMovedEvents((await memory()).db, [m], NOW), 1);
  assert.equal((await claimsOn('pilates-c')).length, 0);
  const [c] = await claimsOn('pilates-d');
  assert.equal(c.slot, 'event.start');
  assert.equal(c.bound, 'exact');
  assert.equal(c.force, 'settles');
  assert.deepEqual(c.evidence, [`messages:${m.id}`]);
  assert.match(c.source, /^person:/);
  assert.match(c.text, /^A message on Mon 7 Dec moved it to /);
  // The entry's length is kept.
  const v = c.value as { at: string; end: string };
  assert.equal(new Date(v.at).getTime(), dec(13, 8).getTime());
  assert.equal(Date.parse(v.end) - Date.parse(v.at), 90 * 60_000);
  // Read once: the same message again writes nothing.
  assert.equal(await noticeMovedEvents((await memory()).db, [m], NOW), 0);
});

test('a move with no list item linked by id writes nothing, however alike the titles', async () => {
  await calendar([
    { id: 'glaze', label: 'Glaze workshop', at: dec(11, 14) },
    { id: 'vet', label: 'Vet appointment for Biscuit', at: dec(10, 9) }
  ]);
  const m = await said('Glaze workshop moved to Wednesday 4pm');
  reads.set(m.text, ['moved']);
  assert.equal(await noticeMovedEvents((await memory()).db, [m], NOW), 0);
  assert.equal((await claimsOn('glaze')).length, 0);
  assert.equal(new Date((await startOf('glaze'))!.at).getTime(), dec(11, 14).getTime());
});

test('a linked item with no due moves nothing: no time is read from the words', async () => {
  await calendar([{ id: 'surgery', label: 'Knee surgery', at: dec(14, 9) }]);
  const m = await said('Knee surgery moved: jeudi 9h heure de Lisbonne', false, dec(7, 10));
  reads.set(m.text, ['moved']);
  await linkedItem('k:knee', m.id, 'surgery', null);
  assert.equal(await noticeMovedEvents((await memory()).db, [m], NOW), 0);
  // With a day as the item's due, that day is the move.
  await (await memory()).db.query(`update keepers set due_day = '2026-12-10' where id = 'k:knee'`);
  assert.equal(await noticeMovedEvents((await memory()).db, [m], NOW), 1);
  const [c] = await claimsOn('surgery');
  assert.deepEqual(c.value, { day: '2026-12-10' });
});

test('a message whose items name two events moves neither', async () => {
  await calendar([
    { id: 'choir-a', label: 'Choir', at: dec(9, 19) },
    { id: 'choir-b', label: 'Choir', at: dec(16, 19) }
  ]);
  const m = await said('Choir moved to Thursday');
  reads.set(m.text, ['moved']);
  await linkedItem('k:choir-a', m.id, 'choir-a', { at: dec(10, 19) });
  await linkedItem('k:choir-b', m.id, 'choir-b', { at: dec(17, 19) });
  assert.equal(await noticeMovedEvents((await memory()).db, [m], NOW), 0);
});

test('an invitation is not moved by a message: the organiser keeps it', async () => {
  await calendar([{ id: 'board', label: 'Allotment committee', at: dec(11, 18), invited: true }]);
  const m = await said('The allotment committee moved to Thursday at 6pm');
  reads.set(m.text, ['moved']);
  await linkedItem('k:board', m.id, 'board', { at: dec(10, 18) });
  assert.equal(await noticeMovedEvents((await memory()).db, [m], NOW), 0);
  assert.equal(new Date((await startOf('board'))!.at).getTime(), dec(11, 18).getTime());
});

test('a call-off on a linked item is kept as off; a line the reader reads as neither writes nothing', async () => {
  await calendar([{ id: 'supper', label: 'Supper club at Ines', at: dec(12, 19) }]);
  const off = await said('Supper club is cancelled this week, Ines is ill');
  const chat = await said('Looking forward to supper club!');
  reads.set(off.text, ['called_off']);
  await linkedItem('k:supper-off', off.id, 'supper', null);
  await linkedItem('k:supper-chat', chat.id, 'supper', { at: dec(13, 19) });
  assert.equal(await noticeMovedEvents((await memory()).db, [off, chat], NOW), 1);
  const [c] = await claimsOn('supper');
  assert.equal(c.slot, 'event.on');
  assert.deepEqual(c.value, { on: false });
});
