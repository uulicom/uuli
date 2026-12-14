import assert from 'node:assert/strict';
import { test } from 'node:test';
import { elevenVoice } from '../src/lib/voice/eleven.ts';

test('the play click opens one audio context before speech arrives, reused for pause and replay', async (t) => {
  const events: string[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  let time = 0;
  class Context {
    state = 'running';
    get currentTime() {
      return time;
    }
    async resume() {
      events.push('resume');
    }
    async close() {
      events.push('close');
    }
    async decodeAudioData() {
      return { duration: 2 };
    }
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        stop() {},
        start(_when: number, offset: number) {
          events.push('start ' + offset);
        }
      };
    }
  }
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: Context });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'AudioContext', original);
    else Reflect.deleteProperty(globalThis, 'AudioContext');
  });
  t.mock.method(globalThis, 'fetch', async () => {
    events.push('fetch');
    return new Response('sample');
  });
  const voice = elevenVoice();
  assert.deepEqual(events, []);
  voice.activate!();
  const clip = await voice.prepare({ id: 'intro', kind: 'open', text: 'A sample.' });
  assert.ok(clip);
  assert.equal(clip.durationMs, 2000);
  const first = clip.play();
  time = 0.5;
  clip.pause!();
  time = 10;
  clip.resume!();
  clip.stop();
  await first;
  const replay = clip.play();
  clip.stop();
  await replay;
  voice.close!();
  assert.deepEqual(events, ['resume', 'fetch', 'start 0', 'start 0.5', 'start 0', 'close']);
});

test('when Web Audio is unavailable a blocked media element still offers a retry', async (t) => {
  class BlockedAudio extends EventTarget {
    duration = 2;
    constructor() {
      super();
      queueMicrotask(() => {
        this.dispatchEvent(new Event('loadedmetadata'));
        this.dispatchEvent(new Event('loadeddata'));
      });
    }
    async play() {
      throw Error('Playback blocked');
    }
  }
  for (const [name, value] of Object.entries({ AudioContext: undefined, Audio: BlockedAudio })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.mock.method(globalThis, 'fetch', async () => new Response('sample'));
  const voice = elevenVoice();
  voice.activate!();
  const clip = await voice.prepare({ id: 'intro', kind: 'open', text: 'A sample.' });
  assert.ok(clip);
  await assert.rejects(clip.play(), /playback failed/);
});
