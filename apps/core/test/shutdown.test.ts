import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('shutdown');
test('shutdown leaves unopened memory alone', async () => {
  const { closeMemoryIfOpen, memoryEngine } = await import('@uuli/memory');
  await closeMemoryIfOpen();
  assert.equal(memoryEngine(), undefined);
});

test('Core waits for database close before exit, up to its shutdown deadline', async (t) => {
  const stdin = new PassThrough();
  t.mock.getter(process, 'stdin', () => stdin);
  const exit = t.mock.method(process, 'exit', () => {});
  process.env.UULI_APP = '1';
  stdin.write('a'.repeat(64) + '\n');
  await import('../src/hooks.server.ts');
  const holder = globalThis as typeof globalThis & {
    uuliMemoryDb: { db: Promise<{ close(): Promise<void> }> };
  };
  const db = await holder.uuliMemoryDb.db;
  const close = t.mock.method(db, 'close', () => new Promise<void>(() => {}));
  t.after(() => {
    delete process.env.UULI_APP;
    close.mock.restore();
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { waitForWork, workRequest } = await import('#lib/server/live/work-wait.ts');
  const pending = waitForWork('chat', 'start', 'repo', new AbortController().signal, () => {});
  assert.ok(workRequest('chat', 'start', 'repo'));
  stdin.emit('close');
  assert.equal(workRequest('chat', 'start', 'repo'), undefined);
  assert.equal(await pending, null);
  await setImmediate();
  assert.equal(close.mock.callCount(), 1);
  assert.equal(exit.mock.callCount(), 0);
  t.mock.timers.tick(8000);
  await setImmediate();
  assert.equal(exit.mock.callCount(), 1);
  assert.deepEqual(exit.mock.calls[0].arguments, [0]);
});
