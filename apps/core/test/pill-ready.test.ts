import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { onPillReady } from '../src/routes/pill/shell.ts';

function setup(t: TestContext, readyAfter: number) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const restored: boolean[] = [];
  const host = globalThis as { __TAURI_INTERNALS__?: unknown };
  host.__TAURI_INTERNALS__ = {
    invoke: async (command: string) => {
      assert.equal(command, 'pill_ready');
      return ++calls > readyAfter ? { speakReplies: true } : null;
    }
  };
  const close = onPillReady((s) => restored.push(!!s.speakReplies));
  t.after(() => {
    close();
    delete host.__TAURI_INTERNALS__;
  });
  const step = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.mock.timers.tick(100);
  };
  return { close, step, restored, calls: () => calls };
}
test('the pill restores once when the native panel becomes ready', async (t) => {
  const { step, restored, calls } = setup(t, 2);
  for (let i = 0; i < 5; i++) await step();
  assert.equal(calls(), 3);
  assert.deepEqual(restored, [true]);
});
test('a missing panel stops retrying after ten reads', async (t) => {
  const { step, restored, calls } = setup(t, Infinity);
  for (let i = 0; i < 14; i++) await step();
  assert.equal(calls(), 10);
  assert.deepEqual(restored, []);
});
test('unmount ignores the in-flight reply and cancels retries', async (t) => {
  const { close, step, restored, calls } = setup(t, 1);
  await step();
  close();
  await step();
  assert.equal(calls(), 2);
  assert.deepEqual(restored, []);
});
