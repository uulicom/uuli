import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setVoicePlatform } from '../src/lib/voice/inputs.ts';
import { hasSpeech } from '../src/lib/voice/speech.ts';
import { openMicMeter } from '../src/lib/voice/mic-test.ts';
import { Listener, SpeechModelError, transcribe } from '../src/lib/voice/listen.ts';

test('an unavailable speech model points both shortcuts to Settings', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  for (const dictation of [false, true]) {
    await assert.rejects(transcribe(new Float32Array(16000), { dictation }), SpeechModelError);
  }
});

test('a voice setup response shows progress on both shortcuts', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      { downloading: true, message: 'Finishing voice setup (42%). Try again shortly.' },
      { status: 202 }
    )
  );
  for (const dictation of [false, true]) {
    await assert.rejects(transcribe(new Float32Array(16000), { dictation }), /voice setup .*42%/);
  }
});

function room(seconds: number) {
  let seed = 12;
  return Float32Array.from({ length: seconds * 16000 }, (_, i) => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647 - 0.5) * 0.004 + 0.002 * Math.sin((2 * Math.PI * 120 * i) / 16000);
  });
}

test('room noise, hum and scattered taps never accumulate into speech', () => {
  const clip = room(6);
  clip.fill(0, 0, 12000);
  for (let i = 16000; i < clip.length; i += 5400) {
    for (let j = 0; j < 600; j++) clip[i + j] += 0.08 * Math.sin(j / 9) * Math.exp(-j / 90);
  }
  assert.equal(hasSpeech(clip), false);
  assert.equal(hasSpeech(clip, 9), false);
  assert.equal(hasSpeech(clip.subarray(0, 24000)), false);
});

test('a short quiet voice is kept with the complete recording, even at the first sample', () => {
  for (const start of [0, 22000]) {
    const clip = room(2);
    for (let i = 0; i < 4000; i++) {
      const phase = (2 * Math.PI * (155 + i / 200) * i) / 16000;
      clip[start + i] += 0.008 * (Math.cos(phase) + 0.4 * Math.cos(2 * phase));
    }
    const original = clip.slice();
    assert.equal(hasSpeech(clip), true);
    assert.equal(hasSpeech(clip, 9), true);
    assert.deepEqual(clip, original);
  }
});

test('a word starting on the first sample gets a quiet lead-in and no samples are lost', async (t) => {
  const { stub } = microphone(t);
  const clip = room(1);
  clip[0] = 0.1;
  stub(globalThis, 'fetch', async (_url: string, options: { body: ArrayBuffer }) => {
    const audio = new Float32Array(options.body);
    assert.deepEqual(audio.subarray(0, 1600), new Float32Array(1600));
    assert.deepEqual(audio.subarray(1600), clip);
    return Response.json({ text: 'You.' });
  });
  assert.equal(await transcribe(clip), 'You.');
});

test('silence and the two notes alone are skipped, speech over the chime is kept', () => {
  const samples = new Float32Array(16000);
  assert.equal(hasSpeech(samples), false);
  for (const [hz, at] of [
    [523.25, 0],
    [783.99, 2240]
  ]) {
    for (let i = 0; i < 3840; i++) {
      samples[i + at] += Math.sin((2 * Math.PI * hz * i) / 16000) * 0.05 * Math.exp(-i / 540);
    }
  }
  assert.equal(hasSpeech(samples), false);
  for (let i = 0; i < 3000; i++) samples[i] += 0.02 * Math.sin((2 * Math.PI * 195 * i) / 16000);
  assert.equal(hasSpeech(samples), true);
  assert.equal(hasSpeech(samples, 12), false);
});

function microphone(t: TestContext) {
  const calls: string[] = [];
  let emit = () => {};
  const input = { audio: undefined as MediaStreamConstraints['audio'], sample: 0, mimeType: '' };
  const output = { time: 0, unavailable: false, notes: [] as { hz: number; at: number }[] };
  const stream = {
    getAudioTracks: () => [{ readyState: 'live' }],
    getTracks: () => [{ stop: () => calls.push('release') }]
  };
  function stub(target: object, name: string, value: unknown) {
    const previous = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(target, name, previous);
      else Reflect.deleteProperty(target, name);
    });
  }
  stub(navigator, 'mediaDevices', {
    async getUserMedia(options: MediaStreamConstraints) {
      input.audio = options.audio;
      calls.push('request');
      return stream;
    }
  });
  stub(
    globalThis,
    'MediaRecorder',
    class {
      static isTypeSupported(type: string) {
        return type === 'audio/webm;codecs=opus';
      }
      constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
        input.mimeType = options?.mimeType ?? '';
      }
      state = 'inactive';
      start() {
        calls.push('record');
        this.state = 'recording';
        emit = () => this.ondataavailable?.({ data: new Blob(['fragment']) });
      }
      ondataavailable?: (event: { data: Blob }) => void;
      stop() {
        calls.push('stop');
      }
    }
  );
  stub(
    globalThis,
    'AudioContext',
    class {
      get currentTime() {
        return output.time;
      }
      createOscillator() {
        if (output.unavailable) throw new Error('No output');
        const frequency = { value: 0 };
        return {
          frequency,
          connect() {},
          stop() {},
          start(at: number) {
            output.notes.push({ hz: frequency.value, at });
          }
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime() {},
            linearRampToValueAtTime() {},
            exponentialRampToValueAtTime() {}
          },
          connect() {}
        };
      }
      createMediaStreamSource() {
        calls.push('meter');
        return { connect() {} };
      }
      createAnalyser() {
        return { getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(input.sample) };
      }
      close() {}
    }
  );
  return { calls, input, output, stub, fragment: () => emit() };
}

test('the first Linux press only asks and a denial never opens the system input', async (t) => {
  const { stub, calls, input } = microphone(t);
  let permission = 'denied';
  stub(globalThis, '__TAURI_INTERNALS__', {
    async invoke(command: string) {
      assert.equal(command, 'voice_inputs');
      return { selected: null, inputs: [], permission };
    }
  });
  await assert.rejects(new Listener('linux').start(), /not allowed/);
  permission = 'ready';
  await assert.rejects(new Listener('linux').start(), /again to record/);
  assert.deepEqual(calls, []);
  permission = 'allowed';
  const listener = new Listener('linux');
  await listener.start();
  assert.equal(input.mimeType, 'audio/webm;codecs=opus');
  assert.deepEqual(calls, ['request', 'record', 'meter']);
  listener.cancel();
  assert.equal(calls.at(-1), 'release');
});

test('letting go during the system prompt leaves the microphone closed', async (t) => {
  const { stub, calls } = microphone(t);
  stub(globalThis, '__TAURI_INTERNALS__', {
    async invoke() {
      return { selected: null, inputs: [], permission: 'allowed' };
    }
  });
  const listener = new Listener('linux');
  const starting = listener.start();
  listener.cancel();
  await starting;
  assert.deepEqual(calls, []);
});

test('live words update during capture, with one request at a time and none after cancellation', async (t) => {
  const { stub, fragment } = microphone(t);
  let now = 0;
  stub(performance, 'now', () => now);
  const samples = Float32Array.from({ length: 16000 }, (_, i) =>
    i < 8800 ? 0.1 * Math.sin(i / 12) : 0
  );
  stub(
    globalThis,
    'OfflineAudioContext',
    class {
      async decodeAudioData() {
        return { getChannelData: () => samples };
      }
    }
  );
  const answers: ((words: string) => void)[] = [];
  stub(globalThis, 'fetch', (url: string) => {
    assert.equal(url, '/api/listen?mode=preview');
    return new Promise<Response>((resolve) =>
      answers.push((text) => resolve(Response.json({ text })))
    );
  });
  const words: string[] = [];
  const mic = new Listener();
  await mic.start('pill', (line) => words.push(line));
  const advance = async () => {
    now += 1000;
    fragment();
    await new Promise((done) => setImmediate(done));
  };
  await advance();
  assert.equal(answers.length, 0);
  mic.signalReady();
  const voiced = samples.slice();
  samples.set(room(1));
  await advance();
  assert.equal(answers.length, 0);
  samples.set(voiced);
  await advance();
  await advance();
  assert.equal(answers.length, 1);
  answers[0]('First words');
  await advance();
  assert.deepEqual(words, ['First words']);
  await advance();
  assert.equal(answers.length, 2);
  mic.cancel();
  answers[1]('Late words');
  await advance();
  assert.deepEqual(words, ['First words']);
});

test('request the microphone immediately and start recording before the meter', async (t) => {
  const { calls, input, output } = microphone(t);
  const mic = new Listener();
  const starting = mic.start();
  assert.deepEqual(calls, ['request']);
  await starting;
  assert.deepEqual(output.notes, []);
  assert.deepEqual(input.audio, {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true
  });
  assert.deepEqual(calls, ['request', 'record', 'meter']);
  mic.cancel();
  assert.deepEqual(calls.slice(-2), ['stop', 'release']);
});

test('the pill records direct input before the first quiet sample reaches the meter', async (t) => {
  const { calls, input, output } = microphone(t);
  const mic = new Listener();
  const starting = mic.start('pill');
  assert.deepEqual(calls, ['request']);
  assert.deepEqual(output.notes, [{ hz: 523.25, at: 0 }]);
  await starting;
  assert.deepEqual(input.audio, {
    channelCount: 1,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false
  });
  assert.deepEqual(calls, ['request', 'record', 'meter']);
  assert.equal(mic.level(), 0);
  assert.equal(output.notes.length, 1);
  output.time = 0.82;
  input.sample = 0.00001;
  assert.ok(mic.level() > 0);
  mic.signalReady();
  mic.signalReady();
  assert.deepEqual(output.notes, [
    { hz: 523.25, at: 0 },
    { hz: 783.99, at: 0.82 }
  ]);
  mic.cancel();
  assert.equal(mic.level(), 0);
  assert.deepEqual(calls.slice(-2), ['stop', 'release']);
});

test('an immediate start spaces the two notes without holding up recording', async (t) => {
  const { calls, output } = microphone(t);
  const mic = new Listener();
  await mic.start('pill');
  assert.deepEqual(calls, ['request', 'record', 'meter']);
  mic.signalReady();
  assert.deepEqual(
    output.notes.map((n) => n.at),
    [0, 0.14]
  );
  mic.cancel();
});

test('a blocked chime leaves voice input working', async (t) => {
  const { calls, output } = microphone(t);
  output.unavailable = true;
  const mic = new Listener();
  await mic.start('pill');
  mic.signalReady();
  assert.deepEqual(output.notes, []);
  assert.deepEqual(calls, ['request', 'record', 'meter']);
  mic.cancel();
});

test('cancelling while permission is pending releases the stream without recording', async (t) => {
  const { calls, output } = microphone(t);
  const mic = new Listener();
  const starting = mic.start('pill');
  mic.cancel();
  await starting;
  mic.signalReady();
  assert.equal(output.notes.length, 1);
  assert.deepEqual(calls, ['request', 'release']);
});

test('WebView2 uses the default Windows input without calling the Mac picker', async (t) => {
  const { stub, calls } = microphone(t);
  setVoicePlatform('win32');
  t.after(() => setVoicePlatform('darwin'));
  stub(globalThis, '__TAURI_INTERNALS__', {
    invoke: () => assert.fail('unexpected native picker')
  });
  const mic = new Listener();
  await mic.start();
  mic.cancel();
  const controller = new AbortController();
  assert.ok(await openMicMeter(controller.signal));
  controller.abort();
  assert.equal(calls.filter((call) => call === 'request').length, 2);
  assert.equal(calls.filter((call) => call === 'release').length, 2);
});

test('pill, chat and mic test request the exact WebKit input matching the saved Mac device', async (t) => {
  const { stub, calls } = microphone(t);
  const selected = { name: 'Desk mic', uid: 'local-2' };
  stub(globalThis, '__TAURI_INTERNALS__', {
    async invoke(command: string) {
      assert.equal(command, 'voice_inputs');
      return { selected, inputs: [{ uid: 'local-1', name: 'Laptop', system: true }, selected] };
    }
  });
  let permitted = false;
  stub(navigator, 'mediaDevices', {
    async enumerateDevices() {
      return permitted
        ? [
            { kind: 'audioinput', deviceId: 'default', label: 'Laptop' },
            { kind: 'audiooutput', deviceId: 'speaker', label: 'Desk mic' },
            { kind: 'audioinput', deviceId: 'private-id', label: 'Desk mic' }
          ]
        : [{ kind: 'audioinput', deviceId: '', label: '' }];
    },
    async getUserMedia({ audio }: { audio: MediaTrackConstraints | true }) {
      if (audio === true) {
        permitted = true;
        return { getTracks: () => [{ stop: () => calls.push('permission released') }] };
      }
      assert.deepEqual(audio.deviceId, { exact: 'private-id' });
      calls.push('selected');
      return {
        getAudioTracks: () => [{ getSettings: () => ({ deviceId: 'private-id' }) }],
        getTracks: () => [{ stop: () => calls.push('release') }]
      };
    }
  });
  for (const mode of ['pill', 'chat'] as const) {
    const mic = new Listener();
    await mic.start(mode);
    mic.cancel();
  }
  const round = ['selected', 'record', 'meter', 'stop', 'release'];
  const test = new AbortController();
  const read = await openMicMeter(test.signal);
  assert.equal(read?.(), 0);
  test.abort();
  assert.deepEqual(calls, [
    'permission released',
    ...round,
    ...round,
    'selected',
    'meter',
    'release'
  ]);
});

test('an unavailable or ambiguous microphone never silently records a different one', async (t) => {
  const { stub, calls } = microphone(t);
  const selected = { name: 'Desk mic', uid: 'wanted' };
  const inputs = [{ name: 'Desk mic', uid: 'other' }];
  stub(globalThis, '__TAURI_INTERNALS__', { invoke: async () => ({ selected, inputs }) });
  await assert.rejects(new Listener().start(), /disconnected/);
  inputs.push(selected);
  await assert.rejects(new Listener().start(), /identify/);
  inputs.shift();
  stub(navigator, 'mediaDevices', {
    enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'wanted', label: 'Desk mic' }],
    getUserMedia: async () => ({
      getAudioTracks: () => [{ getSettings: () => ({ deviceId: 'wrong' }) }],
      getTracks: () => [{ stop: () => calls.push('release') }]
    })
  });
  await assert.rejects(new Listener().start(), /identify/);
  assert.deepEqual(calls, ['release']);
});

test('cancelling while the desktop resolves its input never opens a microphone', async (t) => {
  const { stub, calls } = microphone(t);
  stub(globalThis, '__TAURI_INTERNALS__', { invoke: async () => ({ selected: null, inputs: [] }) });
  const mic = new Listener();
  const start = mic.start();
  mic.cancel();
  await start;
  assert.deepEqual(calls, []);
});

test('the mic test shows quiet through loud input without recording, playback or transcription', async (t) => {
  const { calls, input, output, stub } = microphone(t);
  stub(globalThis, 'fetch', () => assert.fail('unexpected request'));
  const controller = new AbortController();
  const read = await openMicMeter(controller.signal);
  assert.ok(read);
  assert.equal(read(), 0);
  input.sample = 0.003;
  const quiet = read();
  input.sample = 0.1;
  const loud = read();
  assert.ok(0 < quiet && quiet < loud && loud < 100);
  input.sample = 1;
  assert.equal(read(), 100);
  controller.abort();
  assert.deepEqual(calls, ['request', 'meter', 'release']);
  assert.deepEqual(output.notes, []);
});

test('leaving the mic test before permission arrives releases the late stream', async (t) => {
  const { calls } = microphone(t);
  const controller = new AbortController();
  const pending = openMicMeter(controller.signal);
  controller.abort();
  assert.equal(await pending, undefined);
  assert.deepEqual(calls, ['request', 'release']);
});

test('a failed analyser releases the input immediately', async (t) => {
  const { calls, stub } = microphone(t);
  stub(AudioContext.prototype, 'createAnalyser', () => {
    throw new Error('unavailable');
  });
  const controller = new AbortController();
  await assert.rejects(openMicMeter(controller.signal), /unavailable/);
  controller.abort();
  assert.deepEqual(calls, ['request', 'release']);
});

for (const os of ['win32', 'linux'] as const)
  test(
    os + ' chat input is local, explicit and never falls back to the wrong microphone',
    async (t) => {
      const { webInputs, microphoneStream } = await import('../src/lib/voice/inputs.ts');
      const { stub } = microphone(t);
      setVoicePlatform(os);
      t.after(() => setVoicePlatform('darwin'));
      let saved = '',
        opened = 0,
        released = 0,
        actual = 'usb',
        hidden = true;
      stub(globalThis, 'localStorage', {
        getItem: () => saved,
        setItem: (_: string, value: string) => (saved = value),
        removeItem: () => (saved = '')
      });
      stub(navigator, 'mediaDevices', {
        async enumerateDevices() {
          return hidden
            ? []
            : ['default', 'usb', 'other'].map((deviceId) => ({
                deviceId,
                label: 'Desk mic',
                kind: 'audioinput'
              }));
        },
        async getUserMedia({ audio }: MediaStreamConstraints) {
          opened++;
          if (audio === true) hidden = false;
          else assert.deepEqual(audio, { deviceId: { exact: 'usb' } });
          return {
            getTracks: () => [{ stop: () => released++ }],
            getAudioTracks: () => [{ getSettings: () => ({ deviceId: actual }) }]
          };
        }
      });
      assert.equal((await webInputs()).needsAccess, true);
      assert.equal(opened, 0);
      assert.equal((await webInputs(undefined, true)).inputs.length, 2);
      assert.equal(released, 1);
      await webInputs('usb');
      assert.equal(saved, 'usb');
      assert.equal((await webInputs()).selected?.uid, 'usb');
      const stream = await microphoneStream({}, () => false);
      assert.ok(stream);
      stream.getTracks()[0].stop();
      actual = 'other';
      await assert.rejects(
        microphoneStream({}, () => false),
        /identify/
      );
      assert.equal(await microphoneStream({}, () => true), null);
      assert.equal(released, opened);
      hidden = true;
      await assert.rejects(webInputs('other'));
      assert.equal(saved, 'usb');
      await webInputs('');
      assert.equal(saved, '');
    }
  );

test('Linux lists inputs silently and requires a fresh press after the native permission dialog', async (t) => {
  const { microphoneStream, webInputs } = await import('../src/lib/voice/inputs.ts');
  const { stub, calls } = microphone(t);
  setVoicePlatform('linux');
  t.after(() => setVoicePlatform('darwin'));
  let presses = 0;
  stub(globalThis, '__TAURI_INTERNALS__', {
    invoke: async () => ({ permission: ++presses === 1 ? 'ready' : 'allowed' })
  });
  stub(navigator.mediaDevices, 'enumerateDevices', async () => []);
  await webInputs();
  assert.equal(presses, 0);
  await assert.rejects(webInputs(undefined, true), /again/);
  assert.equal(calls.includes('request'), false);
  const stream = await microphoneStream({}, () => false);
  stream?.getTracks()[0].stop();
  assert.equal(presses, 2);
  assert.ok(calls.includes('release'));
});
