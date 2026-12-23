import { saveReceipt } from '../src/lib/chats/change-head.ts';
import type { WorkSet } from '../src/lib/chats/work.svelte.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('the latest file state takes precedence over a stale approval message', () => {
  const items = [
    { kind: 'create', state: 'applied' },
    { kind: 'edit', state: 'waiting' }
  ];
  const sets = [{ items }] as WorkSet[];
  assert.equal(saveReceipt(sets, 'Mac'), '');
  items[1].state = 'applied';
  assert.equal(saveReceipt(sets, 'Mac'), '2 files saved on this Mac');
  assert.equal(saveReceipt(sets, 'computer'), '2 files saved on this computer');
  items[0].state = 'undone';
  assert.equal(saveReceipt(sets, 'Mac'), '');
});
