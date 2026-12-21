import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { SpokenReplies } from '../src/routes/pill/spoken.svelte.ts';

function setup(t: TestContext) {
  const events: string[] = [];
  const calls: RequestInit[] = [];
  let ended: (() => void) | undefined;
  class Context {
    state = 'running';
    async resume() {
      events.push('resume');
    }
    async close() {
      events.push('close');
    }
    async decodeAudioData() {
      return { duration: 1 };
    }
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        onended: undefined,
        stop() {
          events.push('stop');
        },
        start() {
          events.push('play');
          ended = this.onended;
        }
      };
    }
  }
  // Node runs this class directly, so reactive state is its initial value.
  for (const [name, value] of Object.entries({
    AudioContext: Context,
    $state: (v: unknown) => v
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const wav = () => new Response('sample', { headers: { 'content-type': 'audio/wav' } });
  const request = t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/speak');
    calls.push(init);
    return wav();
  });
  const spoken = new SpokenReplies();
  t.after(() => spoken.setEnabled(false));
  return { spoken, events, calls, wav, request, finish: () => ended?.() };
}

test('spoken replies need opt-in and reuse the context opened on that press', async (t) => {
  const { spoken, events, calls, finish } = setup(t);
  await spoken.play('Silent text');
  assert.equal(calls.length, 0);
  spoken.setEnabled(true);
  assert.deepEqual(events, ['resume']);
  await spoken.play('Look at the left circle.');
  assert.deepEqual(JSON.parse(String(calls[0].body)), {
    text: 'Look at the left circle.',
    localOnly: true
  });
  assert.ok(spoken.busy);
  finish();
  assert.equal(spoken.busy, false);
  await spoken.play('Now the right one.');
  spoken.setEnabled(false);
  assert.deepEqual(events, ['resume', 'play', 'stop', 'play', 'stop', 'close']);
});

test('replay uses the current reply only and narration waits for playback', async (t) => {
  const { spoken, events, calls, finish } = setup(t);
  spoken.setEnabled(true);
  const line = spoken.narrate('First point.');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(spoken.busy, true);
  finish();
  assert.equal(await line, true);
  const again = spoken.narrate('First point.');
  await new Promise((resolve) => setImmediate(resolve));
  spoken.stop();
  assert.equal(await again, false);
  assert.equal(calls.length, 1);
  assert.equal(events.filter((e) => e === 'play').length, 2);
  spoken.forget();
  await spoken.play('First point.');
  assert.equal(calls.length, 2);
});

test('a new recording interrupts speech and cancels generation, including late responses', async (t) => {
  const { spoken, request, events, wav } = setup(t);
  spoken.setEnabled(true);
  const delayed = Promise.withResolvers<Response>();
  let signal: AbortSignal | undefined;
  request.mock.mockImplementationOnce(async (_: unknown, options?: RequestInit) => {
    signal = options?.signal ?? undefined;
    return delayed.promise;
  });
  const old = spoken.narrate('Old words.');
  spoken.stop();
  assert.equal(signal?.aborted, true);
  await spoken.play('New words.');
  delayed.resolve(wav());
  assert.equal(await old, false);
  assert.deepEqual(events, ['resume', 'play']);
  assert.ok(spoken.busy);
  spoken.stop();
  assert.equal(spoken.busy, false);
  assert.deepEqual(events, ['resume', 'play', 'stop']);
});

test('covered words stay silent and a failed local voice never falls back to the network', async (t) => {
  const { spoken, request, events } = setup(t);
  spoken.setEnabled(true);
  request.mock.mockImplementationOnce(async () => new Response(null, { status: 204 }));
  await spoken.play('Withheld.');
  assert.equal(spoken.busy, false);
  assert.equal(spoken.error, '');
  request.mock.mockImplementationOnce(async () => Response.json({ unavailable: true }));
  await spoken.play('Try once.');
  assert.ok(spoken.error);
  assert.equal(request.mock.callCount(), 2);
  assert.deepEqual(events, ['resume']);
});

test('the speech route keeps screen replies local and applies the existing privacy check', async (t) => {
  const calls: unknown[][] = [];
  t.mock.module('#lib/server/voice.ts', {
    exports: {
      speakable: async () => 'Private item.',
      speak: async (...args: unknown[]) => {
        calls.push(args);
        return { type: 'audio/wav', audio: Buffer.of(1) };
      }
    }
  });
  const { POST } = await import('../src/routes/api/speak/+server.ts');
  for (const localOnly of [true, undefined]) {
    const request = new Request('http://127.0.0.1/api/speak', {
      method: 'POST',
      body: JSON.stringify({ text: 'Hidden title', localOnly })
    });
    const response = await POST({ request } as never);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.deepEqual(calls, [
    ['Private item.', { provider: 'uuli' }, { checked: true }],
    ['Private item.', undefined, { checked: true }]
  ]);
});

test('spoken follow-ups are scoped to the current window and stop on a reset or timeout', async () => {
  const { SpokenThread } = await import('../src/routes/pill/voice.ts');
  const thread = new SpokenThread();
  for (const [pid, title, now, expected] of [
    [1, 'Notes', 100, 'a'],
    [1, 'Other', 100, ''],
    [2, 'Notes', 100, ''],
    [1, 'Notes', 120000, '']
  ] as const) {
    thread.remember(1, 'Notes', 'a', 0);
    assert.equal(thread.take(pid, title, now), expected);
    assert.equal(thread.take(pid, title, now), '');
  }
  thread.remember(1, '', 'a');
  assert.equal(thread.take(1, ''), '');
  thread.remember(1, 'Notes', 'a');
  thread.clear();
  assert.equal(thread.take(1, 'Notes'), '');
});

test('restoring Speak replies stays silent at launch and plays the first answer without another click', async (t) => {
  const { spoken, calls, events } = setup(t);
  spoken.restore(true);
  assert.equal(spoken.enabled, true);
  assert.deepEqual(events, []);
  assert.equal(calls.length, 0);
  await spoken.play('First reply after relaunch.');
  assert.deepEqual(events, ['play']);
  spoken.setEnabled(false);
  spoken.restore(true);
  assert.equal(spoken.enabled, false, 'a late startup reply must not undo a click');
  await spoken.play('Do not play this.');
  assert.equal(calls.length, 1);
  const again = new SpokenReplies();
  again.restore(false);
  await again.play('Still off.');
  assert.equal(calls.length, 1);
});

test('a local output failure leaves the preference enabled and allows retry', async (t) => {
  const { spoken, events } = setup(t);
  const Context = globalThis.AudioContext;
  Object.defineProperty(globalThis, 'AudioContext', {
    configurable: true,
    value: class {
      constructor() {
        throw new Error('temporarily unavailable');
      }
    }
  });
  spoken.restore(true);
  await spoken.play('Try once.');
  assert.equal(spoken.enabled, true);
  assert.ok(spoken.error);
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: Context });
  await spoken.play('Try again.');
  assert.deepEqual(events, ['play']);
});

test('a missing local voice explains why speech is unavailable without losing the reply', async (t) => {
  const { spoken, request, events } = setup(t);
  spoken.setEnabled(true);
  request.mock.mockImplementationOnce(async () => Response.json({ unavailable: true }));
  await spoken.play('A test.');
  assert.match(spoken.error, /local voice is unavailable/);
  assert.equal(spoken.busy, false);
  assert.ok(!events.includes('play'));
});
