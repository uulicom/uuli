import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retry } from '../src/retry.ts';

// No test here depends on the real clock: each abort lands before or during
// a one-minute wait, and the wait must end at once.

const down = async (): Promise<never> => {
  throw new Error('down');
};

test('an aborted signal stops before the first attempt', async () => {
  let calls = 0;
  const signal = AbortSignal.abort(new Error('stopped'));
  await assert.rejects(retry(async () => void calls++, { signal }), /stopped/);
  assert.equal(calls, 0);
});

test('an abort during the wait ends it at once', async () => {
  const controller = new AbortController();
  const onRetry = () => queueMicrotask(() => controller.abort(new Error('user left')));
  const started = performance.now();
  const options = { baseMs: 60_000, signal: controller.signal, onRetry };
  await assert.rejects(retry(down, options), /user left/);
  assert.ok(performance.now() - started < 1_000);
});

test('a signal that never aborts changes nothing', async () => {
  let calls = 0;
  const job = async () => {
    if (++calls < 2) throw new Error('not yet');
    return calls;
  };
  assert.equal(await retry(job, { baseMs: 1, signal: new AbortController().signal }), 2);
});
