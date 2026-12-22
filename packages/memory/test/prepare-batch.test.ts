import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareBatch } from '../src/prepare-batch.ts';
test('worker preparation matches small batches and hands control back to timers', async () => {
  const vector = [0.1, 0.5, -0.01234567];
  let tick = false;
  setImmediate(() => (tick = true));
  const many = await prepareBatch({ vectors: Array(256).fill(vector) });
  assert.ok(tick);
  assert.equal(many[0], (await prepareBatch({ vectors: [vector] }))[0]);
  const texts = await prepareBatch({ texts: Array(128).fill('  Hello\n there  ') });
  assert.equal(texts[127], 'Hello there');
});
