import assert from 'node:assert/strict';
import { test } from 'node:test';
import { profileOrbit } from '../src/lib/flow/profile-orbit.ts';

test('the hidden onboarding view needs no window measurement to place up to six profiles', () => {
  assert.deepEqual(profileOrbit(0), []);
  for (let n = 1; n <= 6; n++) {
    const nodes = profileOrbit(n);
    assert.equal(nodes.length, n);
    for (const [i, node] of nodes.entries()) {
      assert.ok(node.x >= 32 && node.x <= 368 && node.y >= 32 && node.y <= 368);
      assert.doesNotMatch(node.path, /NaN|Infinity/);
      for (const other of nodes.slice(0, i))
        assert.ok(Math.hypot(node.x - other.x, node.y - other.y) > 64);
    }
  }
});
