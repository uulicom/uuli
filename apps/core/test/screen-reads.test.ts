import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('screen-reads');
const { screenSignal } = await import('#lib/screen-signal.ts');
const { api, get, send } = await import('#lib/api.ts');

function stalledRead(_path: string, init?: RequestInit) {
  const signal = init?.signal;
  assert.ok(signal);
  signal.throwIfAborted();
  return new Promise<Response>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  });
}

test('a stalled screen read times out after 15 seconds and the same screen can reload', async (t) => {
  const screen = new AbortController();
  const timeout = new AbortController();
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    assert.equal(ms, 15_000);
    return timeout.signal;
  });
  const path = '/api/agents?library&folder=';
  t.mock.method(globalThis, 'fetch', stalledRead);
  const pending = get(path, screen.signal);
  timeout.abort(new DOMException('Timed out', 'TimeoutError'));
  await assert.rejects(pending, { name: 'TimeoutError' });
  assert.equal(screen.signal.aborted, false);

  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async (_path: string, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    return Response.json({ agents: [] });
  });
  assert.deepEqual(await get(path, screen.signal), { agents: [] });
});

test('leaving a screen cancels its task, usage and settings requests', async (t) => {
  const screen = new AbortController();
  t.mock.method(globalThis, 'fetch', stalledRead);
  const reads = [
    get('/api/agents?workerRun=one', screen.signal),
    get('/api/usage?period=7d', screen.signal),
    get('/api/settings', screen.signal),
    api.sources(screen.signal),
    api.detectedAgents(screen.signal),
    api.guardrails(screen.signal)
  ];
  screen.abort();
  await Promise.all(reads.map((read) => assert.rejects(read, { name: 'AbortError' })));
});

test('the screen deadline does not apply to other reads or writes', async (t) => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  await get('/api/sources');
  await send('/api/agents', 'POST', { action: 'stop' });
  assert.equal(timeout.mock.callCount(), 0);
});

test('WebKit without AbortSignal.any still stops on timeout or leaving the screen', (t) => {
  const original = Object.getOwnPropertyDescriptor(AbortSignal, 'any')!;
  Object.defineProperty(AbortSignal, 'any', { value: undefined });
  t.after(() => {
    Object.defineProperty(AbortSignal, 'any', original);
  });
  const screen = new AbortController();
  const timeout = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => timeout.signal);
  const first = screenSignal(screen.signal);
  const second = screenSignal(new AbortController().signal);
  screen.abort();
  assert.equal(first.reason.name, 'AbortError');
  assert.equal(second.aborted, false);
  timeout.abort(new DOMException('Timed out', 'TimeoutError'));
  assert.equal(second.reason.name, 'TimeoutError');
  assert.equal(first.reason.name, 'AbortError');
  assert.equal(screenSignal(screen.signal).aborted, true);
});
