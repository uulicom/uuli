import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runProfiles } from './pipeline.ts';

test('a ready tester starts while another profile prepares, with independent concurrency limits', async () => {
  const slow = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  const releaseTest = Promise.withResolvers<void>();
  const prepared = new Set<number>();
  const tested: number[] = [];
  let preparing = 0;
  let testing = 0;
  let peakSetup = 0;
  let peakTest = 0;
  const run = runProfiles(
    [0, 1, 2, 3],
    2,
    1,
    async (id) => {
      peakSetup = Math.max(peakSetup, ++preparing);
      if (id === 0) await slow.promise;
      prepared.add(id);
      preparing--;
    },
    async (id) => {
      peakTest = Math.max(peakTest, ++testing);
      assert.ok(prepared.has(id));
      tested.push(id);
      first.resolve();
      await releaseTest.promise;
      testing--;
    }
  );
  await first.promise;
  assert.deepEqual(tested, [1]);
  assert.ok(!prepared.has(0));
  slow.resolve();
  releaseTest.resolve();
  await run;
  assert.deepEqual(tested.sort(), [0, 1, 2, 3]);
  assert.equal(peakSetup, 2);
  assert.equal(peakTest, 1);
});

test('a failed setup stops queued work and drains a browser already running', async () => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const tested: number[] = [];
  const run = runProfiles(
    [0, 1, 2],
    1,
    1,
    async (id) => {
      if (id === 1) {
        await started.promise;
        throw new Error('setup failed');
      }
      assert.equal(id, 0);
    },
    async (id) => {
      tested.push(id);
      started.resolve();
      await finish.promise;
    }
  );
  await started.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(tested, [0]);
  finish.resolve();
  await assert.rejects(run, /setup failed/);
});
