import assert from 'node:assert/strict';
import { test } from 'node:test';
import { familyIds, hasSeparateWorker } from '../src/lib/chats/chat-move.ts';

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
