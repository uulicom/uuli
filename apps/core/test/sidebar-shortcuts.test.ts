import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placesFor } from '#lib/shell/places.ts';
import { defaults, moveShortcut, shortcuts } from '#lib/shell/shortcuts.ts';
const mac = placesFor('macOS');
test('Tasks sits above Chats by default and reordering never changes the defaults', () => {
  const places = shortcuts(mac, null);
  assert.deepEqual(
    places.primary.map((p) => p.href),
    ['/home', '/list', '/chats', '/projects', '/agents', '/agents?tab=connections', '/defender']
  );
  const moved = moveShortcut(places.primary, 1, 3);
  assert.equal(moved[3].href, '/list');
  assert.equal(defaults[1].href, '/list');
  assert.equal(moveShortcut(moved, 0, -1), moved);
});
test('Defender follows Connections by default and stays in More when removed', () => {
  for (const system of ['macOS', 'Windows', 'Linux']) {
    const catalog = placesFor(system);
    const { primary, more } = shortcuts(catalog, null);
    const ids = primary.map((p) => p.href);
    assert.equal(ids[ids.indexOf('/agents?tab=connections') + 1], '/defender');
    assert.ok(!more.some((p) => p.href === '/defender'));
    const saved = ids.filter((id) => id !== '/defender');
    const custom = shortcuts(catalog, saved);
    assert.deepEqual(
      custom.primary.map((p) => p.href),
      saved
    );
    assert.equal(custom.more.filter((p) => p.href === '/defender').length, 1);
  }
});
test('a shortcut lives in exactly one location, including an intentionally empty sidebar', () => {
  const order = ['/today', '/projects', '/today', '/people', 'https://invalid', '/settings'];
  const { primary, more } = shortcuts(placesFor('Linux'), order);
  assert.deepEqual(
    primary.map((p) => p.href),
    ['/today', '/projects']
  );
  assert.ok(more.some((p) => p.href === '/chats'));
  assert.ok(!more.some((p) => order.includes(p.href)));
  assert.deepEqual(shortcuts(mac, []).primary, []);
  assert.deepEqual(shortcuts(mac, ['/stale']).primary, defaults);
  assert.deepEqual(shortcuts(mac, { items: [] }).primary, defaults);
});
