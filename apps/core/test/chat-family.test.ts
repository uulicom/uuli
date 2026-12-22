import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archivedFamilies, familyIds, hasSeparateWorker } from '../src/lib/chats/chat-move.ts';

const rows = [
  { id: 'a', folder_id: 'garden' },
  { id: 'b', folder_id: 'garden', context: 'handoff:a' },
  { id: 'c', folder_id: 'garden', context: 'handoff:b' },
  { id: 'd', folder_id: 'garden', context: 'handoff:a' },
  { id: 'e', folder_id: 'other', context: 'handoff:a' },
  { id: 'f', folder_id: 'garden', archived_at: 'yesterday', context: 'handoff:a' },
  { id: 'g', folder_id: 'garden' }
];
test('a parent selects descendants in scope, workers leave siblings and parents alone', () => {
  const family = familyIds(rows, ['a']);
  assert.deepEqual(family, new Set(['a', 'b', 'c', 'd']));
  assert.equal(hasSeparateWorker(rows.filter((row) => family.has(row.id))), false);
  assert.deepEqual([...familyIds(rows, ['c'])], ['c']);
  assert.deepEqual(
    [
      ...familyIds(
        rows.filter((row) => row.id !== 'b'),
        ['a']
      )
    ],
    ['a', 'd']
  );
});
test('a range includes all families once and tolerates a cyclic link', () => {
  assert.deepEqual(familyIds(rows, ['a', 'b', 'g']), new Set(['a', 'b', 'c', 'd', 'g']));
  assert.deepEqual(
    [
      ...familyIds(
        [
          { id: 'x', context: 'handoff:y' },
          { id: 'y', context: 'handoff:x' }
        ],
        ['x']
      )
    ],
    ['x', 'y']
  );
});

test('archiving a parent hides its workers and undo preserves earlier archives', () => {
  const chats = rows.map((row) => ({ ...row }));
  chats[0].archived_at = 'today';
  assert.deepEqual(archivedFamilies(chats), new Set(['a', 'b', 'c', 'd', 'f']));
  assert.deepEqual(familyIds(chats, ['a']), new Set(['a', 'f']));
  delete chats[0].archived_at;
  assert.deepEqual(archivedFamilies(chats), new Set(['f']));
});

test('an archived worker hides its own loose descendants only', () => {
  const loose = rows.map((row) => ({ ...row, folder_id: null }));
  loose[1].archived_at = 'today';
  assert.deepEqual(archivedFamilies(loose), new Set(['b', 'c', 'f']));
});
