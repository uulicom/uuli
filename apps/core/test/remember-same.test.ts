// A new item is never joined to another by meaning alone
// (docs/decisions/2026-12-09_your-list-item-has-one-state.md, "The same job in other words";
// docs/decisions/2026-12-09_every-threshold-has-its-table.md). Only the same words, case, spacing
// and punctuation aside, answer with the item already there. The same job in other words is kept,
// and a caller with someone to ask offers "Same as …?" with Join (`nearItem`). Every item here is
// invented.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { axis } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('remember-same');

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { nearItem, remember, sameWords } = await import('#lib/server/watch/keepers.ts');

/** Anything about Porto on one axis: as near in meaning as two texts can be. */
before(() =>
  useEmbedder(async (texts) => texts.map((t) => (/porto/i.test(t) ? axis(1) : axis(2))))
);
after(() => useEmbedder(null));
beforeEach(() => emptyMemory());

const db = (await memory()).db;
const day = { day: '2027-03-12' as const };

test('a same-day add near another item in meaning is kept, and offered as the same', async () => {
  const flights = await remember(db, 'Book flights to Porto', {
    app: 'Uuli chat',
    typed: true,
    due: day
  });
  const hotel = await remember(db, 'Book a hotel in Porto', { typed: true, due: day });
  assert.ok(flights.ok && hotel.ok);
  assert.notEqual(hotel.id, flights.id, 'meaning alone never joins');
  assert.ok(hotel.undo, 'the new item is its own, with Undo');
  assert.equal(hotel.already, undefined);
  const offered = await nearItem(db, 'Book a hotel in Porto', null, { not: hotel.id });
  assert.equal(offered?.id, flights.id, 'the item near in meaning is offered for Join');
  const open = await db.query(`select id from keepers where status = 'open'`);
  assert.equal(open.rows.length, 2);
});

test('the same words twice are one item, case, spacing and punctuation aside', async () => {
  const first = await remember(db, 'Book flights to Porto', { app: 'Uuli chat', due: day });
  const again = await remember(db, '  book FLIGHTS to  porto! ', { typed: true, due: day });
  assert.ok(first.ok && again.ok);
  assert.equal(again.id, first.id);
  assert.equal(again.already, true);
  assert.equal(again.undo, null, 'nothing new to undo');
  assert.equal(sameWords('Book flights, to Porto.'), sameWords('book flights to porto'));
});

test('the same words on another day are their own item', async () => {
  const first = await remember(db, 'Book flights to Porto', { typed: true, due: day });
  const later = await remember(db, 'Book flights to Porto', {
    typed: true,
    due: { day: '2027-03-19' }
  });
  assert.ok(first.ok && later.ok);
  assert.notEqual(later.id, first.id);
});
