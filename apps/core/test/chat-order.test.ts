import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrange, layoutOf, placeAt } from '../src/lib/chats/chat-order.ts';
test('manual order survives activity, insertions and switching sort modes', () => {
  const rows = ['PR 12', 'PR 2', 'PR 3'].map((id) => ({ id }));
  const name = (r: { id: string }) => r.id;
  const ids = placeAt(rows.map(name), 'PR 3', 'PR 12', false);
  assert.deepEqual(ids, ['PR 3', 'PR 12', 'PR 2']);
  assert.deepEqual(placeAt(ids, 'PR 3', 'PR 2', true), rows.map(name));
  assert.deepEqual(arrange(rows, 'alpha', ids, name).map(name), ['PR 2', 'PR 3', 'PR 12']);
  assert.deepEqual(
    arrange(rows, 'attention', ids, name, (r) => (r.id === 'PR 2' ? 0 : 1)).map(name),
    ['PR 2', 'PR 12', 'PR 3']
  );
  assert.deepEqual(arrange([{ id: 'new' }, ...rows.reverse()], 'manual', ids, name).map(name), [
    ...ids,
    'new'
  ]);
  assert.equal(layoutOf('{').order, 'recent');
  assert.deepEqual(layoutOf(JSON.stringify({ order: 'manual', compact: true, chats: ids })), {
    order: 'manual',
    compact: true,
    chats: ids,
    folders: []
  });
});

test('chat rows start compact and respect a saved activity layout', () => {
  assert.equal(layoutOf(null).compact, true);
  assert.equal(layoutOf('{"compact":false}').compact, false);
});
