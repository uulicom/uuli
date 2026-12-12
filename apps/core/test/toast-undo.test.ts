import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runUndo, UNDO_FAILED } from '../src/lib/ui/undo.ts';

// The toast's Undo button calls `runUndo` with the toast itself as `fail`, so what `fail` is
// given is the line the window shows.

test('an Undo that rejects shows that it did not undo', async () => {
  const shown: string[] = [];
  await runUndo(
    () => Promise.reject(new Error('the server said no')),
    (line) => shown.push(line)
  );
  assert.deepEqual(shown, [UNDO_FAILED]);
  assert.equal(UNDO_FAILED, 'That did not undo.');
});

test('an Undo that throws before it returns shows that it did not undo', async () => {
  const shown: string[] = [];
  await runUndo(
    () => {
      throw new Error('nothing to take back');
    },
    (line) => shown.push(line)
  );
  assert.deepEqual(shown, [UNDO_FAILED]);
});

test('an Undo that works shows nothing more', async () => {
  const shown: string[] = [];
  let undone = false;
  await runUndo(
    async () => {
      undone = true;
    },
    (line) => shown.push(line)
  );
  assert.equal(undone, true);
  assert.deepEqual(shown, []);
});
