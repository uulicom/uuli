import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SETUP_SCRIPT, setupLine } from '../src/lib/flow/setup-script.ts';
import { narrate } from '../src/lib/flow/setup-voice.ts';
import { HARD_RUN, pace } from '../src/lib/server/pace.ts';

test('each page is recorded as separate, short, punctuated Pocket TTS beats', () => {
  for (const [step, lines] of Object.entries(SETUP_SCRIPT)) {
    assert.ok(lines.length > 1, step);
    for (const [beat, text] of lines.entries()) {
      assert.equal(setupLine(step, beat), text);
      assert.match(text, /[.!?]$/);
      assert.ok(text.split(' ').length <= HARD_RUN, text);
      assert.ok(pace(text).length);
    }
    assert.equal(setupLine(step, lines.length), undefined);
  }
  for (const key of ['__proto__', 'constructor', 'unknown'])
    assert.equal(setupLine(key, 0), undefined);
  for (const index of [-1, 0.5, NaN, Infinity])
    assert.equal(setupLine('compare', index), undefined);
});

test('the Linux profile guide describes installed profiles and optional connections', () => {
  const lines = SETUP_SCRIPT.profiles.map((_, i) => setupLine('profiles', i, 'linux'));
  for (const line of lines) {
    assert.ok(line && line.split(' ').length <= HARD_RUN);
    assert.match(line, /[.!?]$/);
  }
  assert.match(lines.join(' '), /sign-in/);
  assert.match(lines.join(' '), /separately/);
  assert.doesNotMatch(lines.join(' '), /install a provider|Mac|Connect all/);
  assert.match(lines[2] ?? '', /Get Started/);
  assert.equal(setupLine('profiles', lines.length, 'linux'), undefined);
  assert.equal(setupLine('profiles', 0, 'darwin'), SETUP_SCRIPT.profiles[0]);
});

test('a page plays in order, queues one ahead and starts again on every visit', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const gestures = new EventTarget();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: gestures });
  const clips: Clip[] = [];
  const played: string[] = [];
  let blocked = false;
  class Clip {
    readonly src: string;
    constructor(src: string) {
      this.src = src;
      clips.push(this);
    }
    onplaying?: () => void;
    onended?: () => void;
    paused = false;
    released = false;
    async play() {
      played.push(this.src);
      if (blocked) throw new DOMException('gesture required', 'NotAllowedError');
      this.onplaying?.();
    }
    pause() {
      this.paused = true;
    }
    removeAttribute(name: string) {
      this.released = name === 'src';
    }
    load() {}
  }
  const make = (src: string) => new Clip(src) as unknown as HTMLAudioElement;
  try {
    const mute = narrate('compare', make);
    assert.equal(clips.length, 2);
    clips[0].onended?.();
    assert.equal(clips.length, 3);
    const late = clips[1].onended;
    mute();
    late?.();
    assert.ok(clips.every((c) => c.paused && c.released));
    assert.deepEqual(played, [
      '/api/greeting?step=compare&beat=0',
      '/api/greeting?step=compare&beat=1'
    ]);
    const leave = narrate('compare', make);
    assert.equal(played.at(-1), played[0]);
    leave();
    blocked = true;
    const back = narrate('ask', make);
    await Promise.resolve();
    back();
    const done = narrate('run', make);
    await Promise.resolve();
    blocked = false;
    gestures.dispatchEvent(new Event('pointerdown'));
    gestures.dispatchEvent(new Event('keydown'));
    assert.deepEqual(played.slice(3), [
      '/api/greeting?step=ask&beat=0',
      '/api/greeting?step=run&beat=0',
      '/api/greeting?step=run&beat=0'
    ]);
    done();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
