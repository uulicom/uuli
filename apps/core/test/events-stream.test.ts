import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('events-stream', { closeMemory: false });
const list = await import('#lib/server/watch/list-events.ts');
const calls: string[] = [];
type Hear = (view: object | null, cursor?: string) => void;
const answers = new Map<string, Hear>();
const permits = new Set<(items: object[]) => void>();
const listSize = () =>
  (globalThis as { uuliListListeners?: Set<unknown> }).uuliListListeners?.size ?? 0;
mock.module('@uuli/memory', { exports: { memory: async () => ({ db: {} }) } });
mock.module('#lib/server/workflows/proposals.ts', {
  exports: {
    restoreHandoffs: async () => {
      calls.push('handoffs');
    }
  }
});
mock.module('#lib/server/workflows/input.ts', {
  exports: {
    restoreWorkflowInputs: async () => {
      calls.push('inputs');
    }
  }
});
mock.module('#lib/server/ai/permits.ts', {
  exports: {
    watchPermits(fn: (items: object[]) => void) {
      permits.add(fn);
      fn([]);
      return () => permits.delete(fn);
    }
  }
});
mock.module('#lib/server/chats.ts', {
  exports: {
    watchAnswer(id: string, hear: Hear, cursor?: string) {
      if (id === 'idle') return null;
      answers.set(id, hear);
      hear({ step: id }, cursor ?? 'start');
      return () => answers.delete(id);
    }
  }
});
const { GET, POST } = await import('../src/routes/api/events/+server.ts');
const open = (id: string, signal?: AbortSignal) => {
  const url = new URL('http://localhost/api/events?id=' + encodeURIComponent(id));
  return GET({ url, request: new Request(url, { signal }) });
};
const update = (streamId: string, watch: unknown, extra: object = {}) =>
  POST({
    request: new Request('http://localhost/api/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ streamId, watch, ...extra })
    })
  });
test(
  'one dashboard stream carries list updates, approvals and only the watched answers',
  { timeout: 4000 },
  async (t) => {
    const id = crypto.randomUUID();
    const ac = new AbortController();
    t.after(() => ac.abort());
    const response = await open(id, ac.signal);
    assert.match(response.headers.get('content-type')!, /text\/event-stream/);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '';
    async function next() {
      for (;;) {
        while (!pending.includes('\n\n')) {
          const { done, value } = await reader.read();
          assert.ok(!done);
          pending += value;
        }
        const end = pending.indexOf('\n\n');
        const packet = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (packet.startsWith(':')) continue;
        const [event, data] = packet.split('\n');
        return [event.slice(7), JSON.parse(data.slice(6))];
      }
    }
    assert.deepEqual(await next(), ['permits', []]);
    assert.deepEqual(calls, ['handoffs', 'inputs']);
    assert.equal(listSize(), 1);
    list.listUpdated();
    list.chatUpdated();
    list.chatUpdated(true);
    list.awakeRequested();
    for (const name of ['kept', 'chat', 'model', 'awake']) assert.equal((await next())[0], name);
    for (const publish of permits) publish([{ id: 'review' }]);
    assert.deepEqual(await next(), ['permits', [{ id: 'review' }]]);
    assert.equal(
      (await update(id, ['a', 'b'], { revision: 1, cursors: { b: 'turn:2' } })).status,
      204
    );
    assert.deepEqual(await next(), [
      'progress',
      { chatId: 'a', view: { step: 'a' }, cursor: 'start' }
    ]);
    assert.deepEqual(await next(), [
      'progress',
      { chatId: 'b', view: { step: 'b' }, cursor: 'turn:2' }
    ]);
    const previous = answers.get('b');
    await update(id, ['b', 'c', 'idle'], { revision: 3 });
    await update(id, ['a'], { revision: 2 });
    assert.equal(answers.get('b'), previous);
    assert.deepEqual([...answers.keys()], ['b', 'c']);
    assert.equal((await next())[1].chatId, 'c');
    assert.deepEqual(await next(), ['progress-end', { chatId: 'idle' }]);
    answers.get('b')!(null);
    assert.deepEqual(await next(), ['progress-end', { chatId: 'b' }]);
    assert.deepEqual([...answers.keys()], ['c']);
    ac.abort();
    assert.equal((await reader.read()).done, true);
    assert.equal(answers.size + listSize() + permits.size, 0);
    await assert.rejects(update(id, ['b']), { status: 404 });
  }
);
test('invalid stream identifiers and oversized or malformed subscriptions are refused', async () => {
  for (const id of ['', '../bad', 'x'.repeat(160)]) {
    assert.throws(() => open(id), { status: 400 });
    await assert.rejects(update(id, []), { status: 400 });
  }
  const id = crypto.randomUUID();
  const response = await open(id);
  try {
    for (const watch of [null, ['../x'], [22], Array.from({ length: 100 }, (_, i) => String(i))])
      await assert.rejects(update(id, watch), { status: 400 });
  } finally {
    await response.body!.cancel();
  }
  assert.equal(answers.size + listSize() + permits.size, 0);
});

test('an abort already queued when the reader cancels cannot close the stream twice', async (t) => {
  const url = new URL('http://localhost/api/events?id=cancel');
  const request = new Request(url);
  const listen = t.mock.method(request.signal, 'addEventListener');
  const response = GET({ url, request });
  const abort = listen.mock.calls.find((call) => call.arguments[0] === 'abort')!.arguments[1];
  await response.body!.cancel();
  assert.equal(typeof abort, 'function');
  assert.doesNotThrow(() => (abort as EventListener)(new Event('abort')));
  assert.equal(answers.size + listSize() + permits.size, 0);
});
