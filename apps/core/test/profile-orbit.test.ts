import assert from 'node:assert/strict';
import { test } from 'node:test';
import { profileOrbit } from '../src/lib/flow/profile-orbit.ts';

test('hidden onboarding can lay out two vertical profiles before the first real resize', (t) => {
  // A solid silhouette keeps this geometry test independent of a browser canvas.
  const ctx = {
    scale() {},
    fill() {},
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4).fill(255)
    })
  };
  const canvas = { getContext: () => ctx };
  Object.assign(globalThis, { document: { createElement: () => canvas }, Path2D: class {} });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'Path2D');
  });
  for (const width of [0, 1, 16, NaN, 320, 619, 620, 800, 1200]) {
    for (const count of [2, 1, 3, 4, 5, 6]) {
      const layout = profileOrbit(count, width, count, true);
      assert.equal(layout.width, width > 16 ? width : 800);
      assert.ok(layout.card > 0);
      assert.equal(layout.nodes.length, count);
      for (const node of layout.nodes) {
        assert.ok(node.dots.length > 0 && node.dots.length < 100);
        assert.ok(node.dots.every((d) => Number.isFinite(d.x) && Number.isFinite(d.y)));
      }
    }
  }
});
