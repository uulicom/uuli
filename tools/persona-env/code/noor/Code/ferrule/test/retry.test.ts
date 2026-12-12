import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backoffDelay, retry } from '../src/retry.ts';

const down = async (): Promise<never> => {
  throw new Error('down');
};

test('the backoff doubles from the base and stops at the cap', () => {
  const options = { baseMs: 100, maxDelayMs: 1_000 };
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((n) => backoffDelay(n, options)),
    [100, 200, 400, 800, 1_000],
  );
});

test('returns the first success', async () => {
  let calls = 0;
  const job = async () => {
    calls++;
    if (calls < 3) throw new Error('not yet');
    return 'ok';
  };
  assert.equal(await retry(job, { baseMs: 1 }), 'ok');
  assert.equal(calls, 3);
});

test('gives up after maxAttempts and rethrows the last error', async () => {
  let calls = 0;
  const job = () => down().finally(() => calls++);
  await assert.rejects(retry(job, { baseMs: 1, maxAttempts: 3 }), /down/);
  assert.equal(calls, 3);
});

test('waits between attempts', async () => {
  const started = Date.now();
  await assert.rejects(retry(down, { baseMs: 50, maxAttempts: 3 }));
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 150 && elapsed < 200, `took ${elapsed} ms`); // 50 + 100
});

// The timing test above read the real clock and failed now and then on busy CI runners. Now every
// test runs on mock timers: each wait ticks the clock by its own length, and nothing sleeps for real.
import { afterEach, beforeEach, mock } from 'node:test';
import { sleep, use } from '../src/retry.ts';
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
afterEach(() => mock.timers.reset());
use({
  wait(ms) {
    const done = sleep(ms);
    mock.timers.tick(ms);
    return done;
  },
});

test('the clock moves by exactly each wait', async () => {
  const waits: number[] = [];
  const started = Date.now();
  await assert.rejects(retry(down, { baseMs: 50, maxAttempts: 4, onRetry: (_e, _n, ms) => waits.push(ms) }));
  assert.deepEqual(waits, [50, 100, 200]);
  assert.equal(Date.now() - started, 350);
});
