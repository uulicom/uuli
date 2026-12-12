// The pair search collects its pairs in blocks of 65,536. More close pairs than one block holds
// must start a new block, or every pair past the first block is lost. Hand-made vectors, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closePairs } from '../src/cluster.ts';

test('the pair search keeps every close pair when there are more than one block holds', async () => {
  // 400 copies of one unit vector: every pair is close, 79,800 of them.
  const [n, d] = [400, 16];
  const vecs = new Float32Array(n * d);
  for (let i = 0; i < n; i++) vecs[i * d] = 1;
  const blocks = await closePairs(vecs, n, d, 0.66, 0);
  const pairs = blocks.reduce((sum, b) => sum + b.sims.length, 0);
  assert.ok(pairs > 1 << 16, 'the set holds more pairs than one block');
  assert.equal(pairs, (n * (n - 1)) / 2);
  const last = blocks.at(-1)!.ids;
  assert.deepEqual([last.at(-2), last.at(-1)], [n - 2, n - 1], 'the last pair is kept');
});
