// Shape L: a due the chat's AI works out ("48 hours before the pickup") is an offer, never a change.
// For any `because`, the user's own words included, `change_item` with `worked_out` leaves the item
// as it was, and a card waits under the user's line with Set it; the item carries the offer, which
// its picker gives first. Only the user's press sets it. An item that already has a date is not
// offered one. Every person, item and message here is made up.
// docs/decisions/2026-12-09_a-due-uuli-works-out-is-offered.md
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
import { anyWording, forAll, seedOf, spanOf } from './property/gen.ts';

useThrowawayHome('due-worked-out', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { ownWords } = await import('../src/lib/server/chat/own-words.ts');
const { changeItem, moveToo } = await import('../src/lib/server/live/list.ts');
const { listRow } = await import('../src/lib/server/truth/list.ts');
const { dueChoices, workedOutDue } = await import('../src/lib/keepers/types.ts');
before(async () => (await import('@uuli/models')).useEmbedder(ownAxes()));
after(async () => (await import('@uuli/models')).useEmbedder(null));

const ACCESS = { sources: {}, folders: [], agent: { cli: 'claude' as const } };
const CHAT = 'chat-workshop';
const LINE = 'line-workshop';
const NOW = new Date('2026-12-07T12:00:00Z');
const DAYS = ['2026-12-09', '2026-12-10T11:30', '2026-12-11T09:00', '2026-12-14'] as const;

beforeEach(async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  for (const t of ['keepers', 'claims', 'chat_messages', 'chats'])
    await mem.db.query(`delete from ${t}`);
  await mem.db.query(`insert into chats (id, title) values ($1, 'Workshop')`, [CHAT]);
  await mem.db.query(
    `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', 'my words')`,
    [LINE, CHAT]
  );
  await mem.db.query(
    `insert into keepers (id, kind, title, who, due, committed, confidence, title_by) values
       ('k-notice', 'ask', 'Give two days notice before you collect the walnut', 'Hal Brennan',
        null, false, 'heard', 'them'),
       ('k-collect', 'ask', 'Collect the walnut from the yard', 'Hal Brennan',
        '2026-12-12T10:00:00Z', true, 'confirmed', 'them')`
  );
});

/** A turn for one message of the user's, as a chat opens it. */
function turnFor(said: string) {
  return openTurn({
    agent: ACCESS.agent,
    access: ACCESS,
    firstLine: 1,
    now: NOW,
    chat: CHAT,
    question: said,
    list: { chat: CHAT, line: LINE, own: ownWords(said), done: [] }
  })!;
}

async function cards() {
  const r = await (
    await memory()
  ).db.query<{
    noted:
      | { id: string; text: string; waiting?: boolean; offer?: { after?: { due?: string } } }[]
      | null;
  }>(`select noted from chat_messages where id = $1`, [LINE]);
  return r.rows[0]?.noted ?? [];
}

test('a worked-out due never changes the item without a press, for any because', async () => {
  await forAll(
    seedOf('due-worked-out'),
    24,
    (r) => {
      const said = anyWording(r);
      // Its own words, a span of them, or anything else: the outcome never moves.
      const because = r.pick([said, spanOf(r, said), anyWording(r), '']);
      return { said, because, due: r.pick(DAYS) };
    },
    async ({ said, because, due }) => {
      const mem = await memory();
      await mem.db.query(`update keepers set history = '[]'::jsonb where id = 'k-notice'`);
      await mem.db.query(`update chat_messages set noted = null where id = $1`, [LINE]);
      const turn = turnFor(said);
      const got = await changeItem(turn.list!, 'k-notice', { due, worked_out: true }, NOW, {
        because,
        turn
      });
      closeTurn(turn);
      const k = (await listRow('k-notice', { now: NOW }))!;
      if (k.due || k.due_day) return `the item got a due: ${k.due ?? k.due_day}`;
      if (!got.notes.some((n) => n.startsWith('Not changed'))) return `answered ${got.notes[0]}`;
      const waits = (await cards()).filter((c) => c.waiting);
      if (waits.length !== 1 || waits[0].offer?.after?.due !== due)
        return `cards: ${JSON.stringify(waits)}`;
      const row = await mem.db.query<{ history: { worked?: unknown }[] }>(
        `select history from keepers where id = 'k-notice'`
      );
      if (!row.rows[0].history.some((h) => h.worked)) return 'the item carries no offer';
      if (!got.waiting) return 'the call has no waiting receipt';
      return true;
    }
  );
});

test('the press sets the due, with its own card; the offer then leaves the item', async () => {
  const turn = turnFor('When do I have to tell Hal by?');
  await changeItem(turn.list!, 'k-notice', { due: '2026-12-10T10:00', worked_out: true }, NOW, {
    because: '48 hours before the collection',
    turn
  });
  closeTurn(turn);
  const [card] = await cards();
  assert.match(card.text, /48 hours before the collection/);
  const done = await moveToo(CHAT, LINE, card.id, NOW);
  assert.equal(done.ok, true);
  const k = (await listRow('k-notice', { now: NOW }))!;
  assert.ok(k.due, 'the press set the due');
  // Who agreed never changes with a due.
  assert.equal(k.committed, false);
  const view = (await (await memory()).db.query(`select * from keepers where id = 'k-notice'`))
    .rows[0] as Parameters<typeof workedOutDue>[0];
  assert.equal(workedOutDue({ ...view, due: k.due, due_day: null, status: 'open' }), null);
});

test('an item that already has a date is not offered one, and nothing waits', async () => {
  const turn = turnFor('When do I collect the walnut?');
  const got = await changeItem(
    turn.list!,
    'k-collect',
    { due: '2026-12-11', worked_out: true },
    NOW,
    { because: 'the day before', turn }
  );
  closeTurn(turn);
  assert.match(got.notes[0], /already has a date/);
  assert.equal((await cards()).length, 0);
  const k = (await listRow('k-collect', { now: NOW }))!;
  assert.equal(new Date(k.due!).toISOString(), '2026-12-12T10:00:00.000Z');
});

test('the picker gives a worked-out due first, "as Uuli worked out"', () => {
  const now = new Date(2026, 11, 7, 12);
  const choices = dueChoices(now, {
    worked: { at: new Date(2026, 11, 10, 11, 30).toISOString() },
    asked: { day: '2026-12-12' }
  });
  assert.match(choices[0].label, /as Uuli worked out$/);
  assert.match(choices[1].label, /as asked$/);
  const k = {
    due: null,
    due_day: null,
    status: 'open' as const,
    history: [
      { at: now.toISOString(), change: 'Found', doubt: undefined },
      {
        at: now.toISOString(),
        change: 'Uuli worked out a due',
        worked: { due: { day: '2026-12-10' as const }, why: 'two days before' }
      }
    ]
  };
  assert.deepEqual(workedOutDue(k), { due: { day: '2026-12-10' }, why: 'two days before' });
  assert.equal(workedOutDue({ ...k, due_day: '2026-12-11' }), null);
  assert.equal(workedOutDue({ ...k, status: 'done' }), null);
});
