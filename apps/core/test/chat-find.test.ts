import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occurrences, promptIndex } from '../src/lib/chats/find-text.ts';
test('finds each literal occurrence with UTF-16 range offsets', () => {
  assert.deepEqual(occurrences('🌷 A+b a+B', 'a+b'), [3, 7]);
  assert.deepEqual(occurrences('[] [x] []', '[]'), [0, 7]);
  assert.deepEqual(occurrences('a b', ' '), []);
});
test('walk prompts from a reading position, through clamped prompts and back to the tail', () => {
  const positions = [-300, -20, 90, 175];
  assert.equal(promptIndex(positions, -1, -1), 1);
  assert.equal(promptIndex(positions, 1, -1), 2);
  assert.equal(promptIndex(positions, 1, 2), 3);
  assert.equal(promptIndex(positions, 1, 3), 4);
  assert.equal(promptIndex([-80, 0, 90], -1, -1), 0);
  assert.equal(promptIndex([0, 90], -1, 0), 0);
});
