import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changes, fingerprints, restore, revision } from '../index.ts';

test('a repeated visible list needs only one revision, including after a reconnect', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({
    chatId: String(i),
    title: 'A garden plan ' + i
  }));
  const original = fingerprints(rows);
  const repeated = changes(original, original, rows);
  assert.deepEqual(repeated, { base: revision(rows) });
  assert.equal(restore(rows, repeated), rows);
  const next = [{ chatId: '101', title: 'New note' }, rows[74], ...rows.slice(0, 74)];
  const delta = changes(original, fingerprints(next), next);
  assert.ok(JSON.stringify(delta).length < JSON.stringify(next).length / 8);
  assert.deepEqual(restore(rows, JSON.parse(JSON.stringify(delta))), next);
  assert.equal(restore(next, delta), undefined);
});

test('sliding history retains duplicates, edits and removals without sending old text', () => {
  const rows = [{ text: 'hidden later' }, { text: 'again' }, { text: 'again' }, { text: 'old' }];
  const next = [rows[1], rows[2], { text: 'edited' }, { text: 'new' }];
  const delta = changes(fingerprints(rows), fingerprints(next), next);
  assert.doesNotMatch(JSON.stringify(delta), /again|hidden later|old/);
  assert.deepEqual(restore(rows, delta), next);
  for (const index of [-1, 1.1, 4, NaN, 1]) {
    const invalid = { ...delta, rows: [1, index], revision: revision([rows[1], rows[1]]) };
    assert.equal(restore(rows, invalid), undefined);
  }
  assert.equal(restore(rows, { ...delta, revision: revision([]) }), undefined);
  assert.equal(restore(rows, { ...delta, rows: [] }), undefined);
  assert.deepEqual(restore(rows, changes(fingerprints(rows), fingerprints([]), [])), []);
});
