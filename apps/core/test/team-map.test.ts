import assert from 'node:assert/strict';
import test from 'node:test';
import { handoffs, teamMap } from '#lib/chats/team-map.ts';

const step = (id: string, ...dependsOn: string[]) => ({ id, dependsOn });
const tree = [
  step('mira'),
  step('leo', 'mira'),
  step('art', 'mira'),
  step('a', 'leo'),
  step('b', 'art'),
  step('c', 'leo'),
  step('d', 'art'),
  step('combine', 'a', 'b', 'c', 'd'),
  step('review', 'combine')
];

function check(map: ReturnType<typeof teamMap>) {
  const depth = new Map<string, number>();
  for (const [i, layer] of map.layers.entries()) {
    assert.ok(layer.length);
    let previous = -0.5 / map.columns;
    for (const node of layer) {
      assert.ok(node.x - previous >= 1 / map.columns - 1e-10);
      assert.ok(node.x <= 1 - 0.5 / map.columns + 1e-10);
      assert.ok(!depth.has(node.key));
      depth.set(node.key, i);
      previous = node.x;
    }
  }
  const pairs = new Set<string>();
  for (const { from, to, via } of map.edges) {
    const pair = JSON.stringify([from, to]);
    assert.ok(!pairs.has(pair));
    pairs.add(pair);
    assert.ok(depth.get(from)! < depth.get(to)!);
    if (depth.get(to)! - depth.get(from)! > 1) {
      assert.ok(via !== undefined && via >= 0 && via <= 1);
      for (const node of map.layers.slice(depth.get(from)! + 1, depth.get(to)!).flat())
        assert.ok(Math.abs(node.x - via) >= 0.65 / map.columns - 1e-10);
    } else assert.equal(via, undefined);
  }
}

test('center the split, keep each pair under its owner and rejoin exactly once', () => {
  const map = teamMap(tree, false);
  check(map);
  assert.equal(map.columns, 4);
  assert.equal(map.foldable, true);
  assert.deepEqual(
    map.layers.map((layer) => layer.map((n) => n.x)),
    [[0.5], [0.25, 0.75], [0.125, 0.375, 0.625, 0.875], [0.5], [0.5]]
  );
  assert.deepEqual(
    map.layers[2].map((n) => n.ids[0]),
    ['a', 'c', 'b', 'd']
  );
  const keys = new Map(map.layers.flat().map((n) => [n.ids[0], n.key]));
  const expected = tree.flatMap((row) =>
    row.dependsOn.map((p) => ({ from: keys.get(p), to: keys.get(row.id) }))
  );
  assert.deepEqual(new Set(map.edges), new Set(expected));
  assert.equal(map.edges.length, 11);
});

test('fold whole parallel rows and deduplicate links across consecutive summaries', () => {
  const map = teamMap(tree, true);
  check(map);
  assert.equal(map.columns, 2);
  assert.equal(map.edges.length, 6);
  assert.deepEqual(
    map.layers[2][0].ids,
    teamMap(tree, false).layers[2].flatMap((n) => n.ids)
  );
  const across = teamMap(
    [
      ...tree.slice(0, 7),
      step('x', 'a', 'b'),
      step('y', 'c'),
      step('z', 'd'),
      step('end', 'x', 'y', 'z')
    ],
    true
  );
  check(across);
  assert.deepEqual(
    across.layers.map((layer) => layer.length),
    [1, 2, 1, 1, 1]
  );
  assert.equal(across.edges.length, 6);
  assert.equal(across.foldable, true);
});

test('serial plans keep their identities across edits, including IDs that resemble summary keys', () => {
  const rows = [{ id: 'group:a' }, { id: 'step:a' }, { id: 'a' }];
  const original = teamMap(rows, true);
  check(original);
  assert.equal(original.columns, 1);
  assert.equal(original.foldable, false);
  assert.equal(original.edges.length, 2);
  const inserted = teamMap([{ id: 'first' }, ...rows], false);
  assert.deepEqual(inserted.layers.slice(1), original.layers);
  assert.deepEqual(teamMap([], true), { layers: [], edges: [], columns: 1, foldable: false });
});

test('a shared brief follows the breakdown without enclosing it in duplicate links', () => {
  const steps = [
    step('brief'),
    step('design'),
    step('breakdown', 'brief'),
    ...['a', 'b', 'c', 'd'].map((id) => step(id, 'brief', 'breakdown'))
  ];
  const map = teamMap(steps, false);
  check(map);
  assert.equal(map.columns, 4);
  assert.deepEqual(
    map.layers[0].map((n) => n.x),
    [0.375, 0.625]
  );
  assert.equal(map.edges.length, 5);
  assert.ok(map.edges.every((e) => e.via === undefined));
  assert.equal(map.edges.filter((e) => e.from === 'step:breakdown').length, 4);
  assert.deepEqual(steps[3].dependsOn, ['brief', 'breakdown']);
  assert.equal(teamMap(steps, true).edges.length, 2);
});

test('independent inputs skirt only the intervening row, even above a much wider split', () => {
  const steps = [
    step('left'),
    step('brief'),
    step('right'),
    step('plan', 'brief'),
    step('a', 'left', 'plan'),
    step('b', 'right', 'plan'),
    ...Array.from({ length: 10 }, (_, i) => step('w' + i, 'a', 'b'))
  ];
  const map = teamMap(steps, false);
  check(map);
  const routes = map.edges.flatMap((e) => (e.via === undefined ? [] : [e.via]));
  assert.equal(routes.length, 2);
  assert.ok(routes[0] > 0.4 && routes[0] < 0.5);
  assert.ok(routes[1] > 0.5 && routes[1] < 0.6);
});

test('later groups using the same earlier design share one side of the map', () => {
  const rows = [
    step('brief'),
    step('design'),
    step('scope', 'brief'),
    ...['a', 'b', 'c', 'd'].map((id) => step(id, 'scope')),
    step('review', 'a', 'b', 'c', 'd'),
    ...Array.from({ length: 7 }, (_, i) => ({
      ...step('item' + i, 'design', 'review'),
      observedLevel: i < 5 ? 4 : 5
    }))
  ];
  const map = teamMap(rows, false);
  check(map);
  const distant = map.edges.filter((e) => e.via !== undefined);
  assert.equal(distant.length, 9);
  assert.equal(new Set(distant.map((e) => e.via)).size, 1);
  assert.ok(distant[0].via! > 0.5);
});

test('incomplete, repeated and cyclic dependencies never hide or duplicate a portrait', () => {
  const rows = [
    step('end', 'fix', 'fix'),
    step('fix', 'missing', 'start'),
    step('start', 'start'),
    step('start'),
    step('')
  ];
  const map = teamMap(rows, false);
  check(map);
  assert.deepEqual(
    map.layers.flat().flatMap((n) => n.ids),
    ['start', 'fix', 'end']
  );
  assert.equal(map.edges.length, 2);
  const cycle = teamMap([step('a', 'b'), step('b', 'a')], false);
  check(cycle);
  assert.equal(cycle.edges.length, 1);
});

test('paging keeps every worker reachable with the correct parents, join and branch order', () => {
  const builders = Array.from({ length: 40 }, (_, i) => step('w' + i, i % 2 ? 'art' : 'leo'));
  const all = [...tree.slice(0, 3), ...builders, step('join', ...builders.map((s) => s.id))];
  const order = teamMap(all, false).layers[2].map((n) => n.ids[0]);
  for (const capacity of [4, 5, 6, 9, 12]) {
    const seen = new Set<string>();
    let selected = '';
    for (let page = 0; page < 40; page++) {
      const map = teamMap(all, false, capacity, [selected]);
      check(map);
      assert.ok(map.columns <= capacity);
      const split = map.layers[2];
      assert.deepEqual(
        split.flatMap((n) => n.ids),
        order
      );
      if (selected) assert.equal(split.find((n) => n.ids.includes(selected))!.page, undefined);
      for (const node of split) {
        if (!node.page) seen.add(node.ids[0]);
        for (const id of node.ids) {
          const from = builders.find((s) => s.id === id)!.dependsOn[0];
          assert.ok(map.edges.some((e) => e.to === node.key && e.from === 'step:' + from));
        }
        assert.ok(map.edges.some((e) => e.from === node.key && e.to === 'step:join'));
      }
      const next = split.find((n) => n.page === 'next');
      if (!next) break;
      selected = next.ids[0];
    }
    assert.deepEqual([...seen], order);
  }
});

test('a changing number of workers preserves clearance and leaves the original order intact', () => {
  for (let n = 1; n <= 16; n++) {
    const workers = Array.from({ length: n }, (_, i) => step('item-' + i, i % 3 ? 'art' : 'leo'));
    const rows = [
      ...tree.slice(0, 3),
      ...workers,
      step('join', ...workers.map((s) => s.id), 'mira')
    ];
    const original = structuredClone(rows);
    for (const folded of [true, false]) {
      const map = teamMap(rows, folded);
      check(map);
      assert.equal(map.layers[2].length, folded && n >= 3 ? 1 : n);
      assert.deepEqual(rows, original);
    }
  }
});

test('step details include the real inputs and recipients, even across parallel branches', () => {
  assert.deepEqual(handoffs(tree, tree[1]), { from: [tree[0]], to: [tree[3], tree[5]] });
  assert.deepEqual(handoffs(tree, tree[7]), { from: tree.slice(3, 7), to: [tree[8]] });
  const serial = [{ id: 'a' }, { id: 'b' }, { id: 'c', observedLevel: 2 }];
  assert.deepEqual(handoffs(serial, serial[1]), { from: [serial[0]], to: [] });
});
