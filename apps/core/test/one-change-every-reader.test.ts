// One change, one date on every screen. A thing on the list moved once is read with the same day by
// Your list, Home's order, Your day, the chat's readers and Get it ready's, and a read Uuli made
// before the move is not shown. Also the calendar partner, and one fact noted twice being one note.
// A throwaway memory; everything invented.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { addDays, dayOf, dueBucket, startOfDay, type Day } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('one-change');

const SAME = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
before(() => useEmbedder(async (texts) => texts.map(() => SAME)));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { itemChanged } = await import('../src/lib/server/truth/bind.ts');
const { listRows } = await import('../src/lib/server/truth/list.ts');
const { agenda, items, subjectNow } = await import('../src/lib/server/truth/now.ts');
const { orderList } = await import('../src/lib/server/order/index.ts');
const { aboutKey } = await import('../src/lib/server/reads/key.ts');
const dayRoute = await import('../src/routes/api/day/+server.ts');
const keepersRoute = await import('../src/routes/api/keepers/+server.ts');
const own = await import('../src/lib/server/chat/own-words.ts');

beforeEach(emptyMemory);

const ID = 'k:imessage:7301:ask';

/** An ask from Odile to bring the folding table, due `day`, with a read Uuli made for that day. */
async function seed(day: Day): Promise<void> {
  const row = {
    kind: 'ask' as const,
    title: 'Could you bring the folding table to the hall?',
    detail: null,
    who: 'Odile Brandt',
    due: null,
    due_day: day
  };
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, title_by, who, app, due_day, status, committed, found,
       about, about_key)
     values ($1, 'ask', $2, 'them', $3, 'Messages', $4, 'open', true, now(), $5, $6)`,
    [
      ID,
      row.title,
      row.who,
      day,
      JSON.stringify({ job: `Take the table over on ${day}`, needs: [], score: 60, by: 'rules' }),
      aboutKey(row)
    ]
  );
}

test('one move of a list item reads as the same day on every reader, and an old read is not shown', async () => {
  const now = new Date();
  const today = dayOf(now);
  const before = addDays(today, 2);
  const moved = addDays(today, 9);
  await seed(before);
  assert.ok(
    await itemChanged(ID, 'The hall moved the set-up to the week after.', { due: { day: moved } })
  );

  // Your list, and the route it reads through.
  const row = (await listRows({ status: 'open' })).find((k) => k.id === ID)!;
  assert.equal(row.due_day, moved);
  assert.equal(row.about, null, 'a read made for the old day is not shown');
  const routed = (await (
    await keepersRoute.GET({ url: new URL('http://127.0.0.1/api/keepers') } as never)
  ).json()) as { keepers: { id: string; due_day: string | null }[] };
  assert.equal(routed.keepers.find((k) => k.id === ID)?.due_day, moved);

  // Home's order places it by the new day.
  const placed = (await orderList(now)).ordered.items.find((p) => p.id === ID)!;
  assert.equal(placed.group, dueBucket({ day: moved }, now));

  // Your day holds it on the new day, not the old one.
  const dayOfPage = async (d: Day) =>
    (
      (await (
        await dayRoute.GET({ url: new URL(`http://127.0.0.1/api/day?date=${d}`) } as never)
      ).json()) as { keepers: { id: string }[] }
    ).keepers.map((k) => k.id);
  assert.ok((await dayOfPage(moved)).includes(ID));
  assert.ok(!(await dayOfPage(before)).includes(ID));

  // The chat's readers: the item, the agenda of the new day, and Get it ready's subject.
  const [it] = await items({ ids: [ID] });
  assert.deepEqual(it.due, { day: moved });
  const window = await agenda(startOfDay(moved), startOfDay(addDays(moved, 1)), { now });
  assert.ok(window.entries.some((e) => e.kind === 'item' && e.id === ID));
  const old = await agenda(startOfDay(before), startOfDay(addDays(before, 1)), { now });
  assert.ok(!old.entries.some((e) => e.kind === 'item' && e.id === ID));
  const subject = await subjectNow(`item:${ID}`);
  assert.deepEqual(subject?.slots['item.due']?.value, { due: { day: moved } });
});

test('one fact noted twice in the same words is one note; notes in other words stay apart', () => {
  // The same text, spaced and cased otherwise: one note, holding both lines it fixes.
  const notes = own.oneNotePerText([
    { text: 'Tai chi on Thursdays is my own time.', cares: [], fixes: ['claim:a'] },
    { text: '  tai chi on thursdays is my own time. ', cares: [], fixes: ['claim:b'] }
  ]);
  assert.equal(notes.length, 1);
  assert.deepEqual(notes[0].fixes, ['claim:a', 'claim:b']);

  // Other words are other notes, however alike: no meaning decides two notes are one. The chat's
  // AI writes one note per fact.
  const kept = own.oneNotePerText([
    { text: 'Tai chi on Thursdays is my own time and I almost never miss it.', cares: [] },
    { text: 'Thursday tai chi is time just for me.', cares: [] },
    { text: 'Wren takes a size 11 shoe.', cares: [] },
    { text: 'Pip takes a size 7 shoe.', cares: [] }
  ]);
  assert.equal(kept.length, 4);
});
