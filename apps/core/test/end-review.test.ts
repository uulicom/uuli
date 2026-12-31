import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeCounts, endReview } from '../src/lib/end-review.ts';

test('count Git paths independently, including untracked but excluding ignored files', () => {
  assert.deepEqual(changeCounts([]), { staged: 0, unstaged: 0 });
  assert.deepEqual(changeCounts(['M ', 'A ', 'D ', '!!']), { staged: 3, unstaged: 0 });
  assert.deepEqual(changeCounts([' M', ' D', '??']), { staged: 0, unstaged: 3 });
  assert.deepEqual(changeCounts(['MM', 'AD', 'UU']), { staged: 3, unstaged: 3 });
});

test('unknown status and locks allow keeping files without implying a clean checkout', () => {
  assert.deepEqual(endReview({ reason: 'Locked' }), { choices: ['keep'], counts: null });
  const counts = changeCounts(['AM draft.md']);
  assert.deepEqual(endReview({ reason: 'Staged', counts }), { choices: ['keep'], counts });
  assert.deepEqual(endReview(undefined, counts), { choices: ['keep'], counts });
});

test('only a reviewed checkout offers removal', () => {
  const counts = changeCounts(['?? draft.md']);
  const cleanup = { token: 'trash', deleteToken: 'delete', dirty: true, counts };
  assert.deepEqual(endReview(cleanup), { choices: ['keep', 'trash', 'permanent'], counts });
});
