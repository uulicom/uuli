import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import type { Memory as Store } from '@uuli/memory';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('quit-during-startup');

test(
  'quitting during the startup workflow scan keeps its database open',
  { timeout: 30000 },
  async (t) => {
    const stdin = new PassThrough();
    t.mock.getter(process, 'stdin', () => stdin);
    const exit = t.mock.method(process, 'exit', () => {});
    process.env.UULI_APP = '1';
    t.after(() => {
      delete process.env.UULI_APP;
    });
    stdin.write('a'.repeat(64) + '\n');
    const { Memory } = await import('@uuli/memory');
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const get = Memory.prototype.getSetting;
    t.mock.method(Memory.prototype, 'getSetting', async function (this: Store, key: string) {
      if (key === 'maxConcurrentWorkers') {
        entered.resolve();
        await resume.promise;
      }
      return get.call(this, key);
    });
    const startup = import('../src/hooks.server.ts');
    await entered.promise;
    const holder = globalThis as typeof globalThis & {
      uuliMemoryDb: { db: Promise<{ close(): Promise<void> }> };
    };
    const db = await holder.uuliMemoryDb.db;
    const close = t.mock.method(db, 'close', async () => {});
    stdin.emit('close');
    await setImmediate();
    const early = close.mock.callCount();
    resume.resolve();
    await startup;
    await setImmediate();
    assert.equal(early, 0);
    assert.equal(close.mock.callCount(), 1);
    assert.equal(exit.mock.callCount(), 1);
    assert.deepEqual(exit.mock.calls[0].arguments, [0]);
  }
);
