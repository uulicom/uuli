// The full text Uuli keeps: passages are found by words before they have a vector
// and by meaning after, keep their vector while their text holds, and go with their item.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Memory } from '../src/index.ts';

const v = (i: number) => {
  const x = new Array<number>(384).fill(0);
  x[i] = 1;
  return x;
};

test('passages are found by words, then by meaning, and replaced with their item', async () => {
  const m = await Memory.temporary();
  await m.upsertPassages([
    {
      id: 'doc1:0',
      source: 'files',
      kind: 'doc',
      item: 'doc1',
      title: 'Lease.pdf',
      text: 'The landlord agrees the deposit returns within thirty days of moving out.',
      at: '2026-11-01T10:00:00Z'
    },
    {
      id: 'msg:1',
      source: 'messages',
      kind: 'message',
      item: 'messages:imessage:1',
      text: 'Can you send the deck by Friday?',
      who: 'Sam',
      from_me: false,
      at: '2026-11-20T10:00:00Z'
    }
  ]);
  const byWords = await m.matchPassages('deposit landlord');
  assert.equal(byWords[0].id, 'doc1:0');
  assert.equal((await m.unembeddedPassages(10)).length, 2);

  await m.setPassageVectors([
    { id: 'doc1:0', embedding: v(1) },
    { id: 'msg:1', embedding: v(2) }
  ]);
  assert.equal((await m.unembeddedPassages(10)).length, 0);
  const near = await m.searchPassages(v(2), { min: 0.5 });
  assert.equal(near[0].id, 'msg:1');
  assert.equal(near[0].who, 'Sam');

  // Same text keeps its vector; changed text loses it.
  await m.upsertPassages([
    {
      id: 'doc1:0',
      source: 'files',
      kind: 'doc',
      item: 'doc1',
      text: 'The landlord agrees the deposit returns within thirty days of moving out.'
    }
  ]);
  assert.equal((await m.unembeddedPassages(10)).length, 0);
  await m.upsertPassages([
    { id: 'doc1:0', source: 'files', kind: 'doc', item: 'doc1', text: 'A new first page.' },
    { id: 'doc1:1', source: 'files', kind: 'doc', item: 'doc1', text: 'A second page.' }
  ]);
  assert.equal((await m.unembeddedPassages(10)).length, 2);
  assert.equal(await m.prunePassages(['doc1'], ['doc1:1']), 1);
  assert.deepEqual(
    (await m.itemPassages('doc1')).map((p) => p.id),
    ['doc1:1']
  );

  const counts = await m.passageCounts();
  assert.ok(counts.some((c) => c.source === 'messages' && c.n === 1 && c.embedded === 1));

  const forgot = await m.forgetSource('messages', []);
  assert.equal(forgot.passages, 1);
  assert.equal(await m.passage('msg:1'), null);

  await m.resetGathered();
  assert.equal((await m.passageCounts()).length, 0);
});

test('a null byte in a passage is dropped, and a passage of nothing but one is not kept', async () => {
  const m = await Memory.temporary();
  await m.upsertPassages([
    {
      id: 'doc2:0',
      source: 'files',
      kind: 'doc',
      item: 'doc2',
      title: 'Old\u0000Notes.doc',
      text: 'Canoe\u0000 trip packing list'
    },
    { id: 'doc2:1', source: 'files', kind: 'doc', item: 'doc2', text: '\u0000\u0000' }
  ]);
  const kept = await m.itemPassages('doc2');
  assert.deepEqual(
    kept.map((p) => [p.id, p.title, p.text]),
    [['doc2:0', 'OldNotes.doc', 'Canoe trip packing list']]
  );
});
