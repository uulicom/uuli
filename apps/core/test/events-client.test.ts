import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { dashboardEvents, followProgress, openDashboardEvents } from '#lib/events/stream.svelte.ts';

function setup(t: TestContext) {
  const sources: Source[] = [];
  const store = new Map<string, string>();
  class Source extends EventTarget {
    closed = false;
    onopen?: () => void;
    onerror?: () => void;
    readonly url: string;
    constructor(url: string) {
      super();
      this.url = url;
      sources.push(this);
    }
    emit(name: string, data: object) {
      this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
    }
    close() {
      this.closed = true;
    }
  }
  for (const [key, value] of Object.entries({
    EventSource: Source,
    $state: (value: unknown) => value,
    sessionStorage: {
      getItem: (k: string) => store.get(k),
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k)
    }
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return { sources, store };
}

test('HUD and Pill can follow approvals without the dashboard layout', async (t) => {
  const { sources } = setup(t);
  const { followPermits, permits } = await import('#lib/permits/permits.svelte.ts');
  const release = followPermits();
  t.after(release);
  assert.equal(sources.length, 1);
  assert.match(sources[0].url, /^\/api\/events\?id=/);
  sources[0].emit('permits', [{ id: 'standalone' }]);
  assert.deepEqual(permits.asks, [{ id: 'standalone' }]);
  const another = followPermits();
  t.after(another);
  release();
  release();
  assert.equal(sources.length, 1);
  assert.equal(sources[0].closed, false);
  sources[0].emit('permits', []);
  assert.deepEqual(permits.asks, []);
  another();
  assert.ok(sources[0].closed);
});

test('late permit listeners get the latest snapshot only from the live connection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sources } = setup(t);
  const { followPermits, permits } = await import('#lib/permits/permits.svelte.ts');
  const layout = openDashboardEvents();
  t.after(layout);
  sources[0].emit('permits', [{ id: 'old' }]);
  sources[0].emit('permits', [{ id: 'latest' }]);
  const layer = followPermits();
  t.after(layer);
  assert.deepEqual(permits.asks, [{ id: 'latest' }]);
  assert.equal(sources.length, 1);
  layer();
  assert.equal(sources[0].closed, false);
  sources[0].onerror!();
  permits.asks = [];
  const remount = followPermits();
  t.after(remount);
  assert.deepEqual(permits.asks, []);
  t.mock.timers.tick(1000);
  sources[1].emit('permits', [{ id: 'fresh' }]);
  assert.deepEqual(permits.asks, [{ id: 'fresh' }]);
  layout();
  assert.equal(sources[1].closed, false);
  remount();
  assert.ok(sources[1].closed);
  permits.asks = [];
  const next = followPermits();
  t.after(next);
  assert.deepEqual(permits.asks, []);
  assert.equal(sources.length, 3);
});

test('six chats share one stream, restore their cursors and ignore late events after reconnect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sources, store } = setup(t);
  const updates: { watch: string[]; cursors: Record<string, string> }[] = [];
  const approvals: string[] = [];
  const controller = new AbortController();
  dashboardEvents.addEventListener('permits', (e) => approvals.push((e as MessageEvent).data), {
    signal: controller.signal
  });
  t.after(() => controller.abort());
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('?snapshot=1')) return Response.json({ active: true });
    assert.equal(url, '/api/events');
    updates.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 204 });
  });
  const close = openDashboardEvents();
  const seen: string[] = [];
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const releases = ids.map((id) =>
    followProgress(id, { view: () => seen.push(id), end: () => seen.push('end ' + id) })
  );
  t.after(() => {
    for (const release of releases) release();
    close();
  });
  sources[0].onopen!();
  await Promise.resolve();
  assert.equal(sources.length, 1);
  assert.deepEqual(updates[0].watch, ids);
  sources[0].emit('permits', [{ id: 'ask' }]);
  sources[0].emit('progress', { chatId: 'a', view: {}, cursor: 'turn.2' });
  sources[0].onerror!();
  assert.ok(sources[0].closed);
  releases[2]();
  t.mock.timers.tick(1000);
  assert.equal(sources.length, 2);
  assert.notEqual(sources[1].url, sources[0].url);
  sources[1].onopen!();
  await Promise.resolve();
  assert.deepEqual(updates[1].watch, ['a', 'b', 'd', 'e', 'f']);
  assert.deepEqual(updates[1].cursors, { a: 'turn.2' });
  sources[0].emit('progress-end', { chatId: 'a' });
  sources[1].emit('permits', []);
  sources[1].emit('progress-end', { chatId: 'a' });
  assert.deepEqual(approvals, ['[{"id":"ask"}]', '[]']);
  assert.deepEqual(seen, ['a', 'end a']);
  assert.equal(store.size, 0);
  close();
  assert.ok(sources[1].closed);
});
