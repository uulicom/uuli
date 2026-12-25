import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOLD_SECONDS,
  timeLeft,
  micMessage,
  micState,
  micProgress,
  recordingPayload,
  monoSamples,
  warpDictation
} from '../src/routes/pill/voice.ts';
import {
  activeShortcut,
  ModifierRecorder,
  cancelShortcutMatches,
  shortcutLabel,
  voiceShortcut
} from '../src/lib/settings/voice-shortcut.ts';

test('long holds show time remaining and fit one local transcription request', () => {
  assert.equal(timeLeft(HOLD_SECONDS), '10:00');
  assert.equal(timeLeft(HOLD_SECONDS - 120), '8:00');
  assert.equal(timeLeft(9.8), '0:10');
  assert.equal(timeLeft(-1), '0:00');
  assert.ok(HOLD_SECONDS * 16000 * Float32Array.BYTES_PER_ELEMENT < 50_000_000);
  assert.equal(shortcutLabel('Command+Comma'), 'Command + ,');
});

test('voice shortcuts use the physical key and Mac modifier names', () => {
  const press = { code: 'KeyV', ctrlKey: true, altKey: true, metaKey: false, shiftKey: false };
  assert.equal(voiceShortcut({ ...press, code: 'F13', ctrlKey: false, altKey: false }), 'F13');
  assert.equal(voiceShortcut({ ...press, code: 'F21' }), null);
  assert.equal(voiceShortcut({ ...press, code: 'BracketRight' }), 'Control+Alt+BracketRight');
  assert.equal(voiceShortcut({ ...press, code: 'NumpadEnter' }), 'Control+Alt+NumpadEnter');
  assert.equal(voiceShortcut(press), 'Control+Alt+KeyV');
  assert.equal(shortcutLabel(voiceShortcut(press)!), 'Control + Option + V');
  assert.equal(shortcutLabel('Command+Digit3'), 'Command + 3');
  assert.equal(voiceShortcut({ ...press, code: 'Space' }), 'Control+Alt+Space');
  assert.equal(voiceShortcut({ ...press, code: 'AltLeft' }), null);
  assert.equal(voiceShortcut({ ...press, altKey: false, ctrlKey: false, shiftKey: true }), null);
  assert.equal(voiceShortcut({ ...press, altKey: false, ctrlKey: false }), null);
});

test('Command with an arrow records and displays the two hold shortcuts', () => {
  const keys = { ctrlKey: false, altKey: false, metaKey: true, shiftKey: false };
  for (const [code, symbol] of [
    ['ArrowUp', '↑'],
    ['ArrowDown', '↓']
  ] as const) {
    const shortcut = voiceShortcut({ ...keys, code });
    assert.equal(shortcut, 'Command+' + code);
    assert.equal(shortcutLabel(shortcut!), 'Command + ' + symbol);
    assert.equal(voiceShortcut({ ...keys, code, metaKey: false }), null);
  }
});

test('Home and the walkthrough only show keys registered for that action', () => {
  const both = {
    shown: false,
    active: true,
    voice: 'Alt+KeyV',
    dictationActive: true,
    dictation: 'Command+ArrowUp'
  };
  assert.equal(activeShortcut(undefined, 'dictation'), null);
  assert.equal(activeShortcut({ ...both, voice: null }, 'voice'), null);
  assert.equal(activeShortcut({ ...both, dictation: null }, 'dictation'), null);
  assert.equal(activeShortcut({ ...both, active: false }, 'voice'), null);
  assert.equal(activeShortcut({ ...both, active: false }, 'dictation'), 'Command + ↑');
  assert.equal(activeShortcut({ ...both, dictationActive: false }, 'dictation'), null);
  assert.equal(activeShortcut({ ...both, dictationActive: false }, 'voice'), 'Option + V');
});

test('native dictation strips the sample rate and keeps the first and last samples', async () => {
  const clip = new Float32Array([16000, -0.25, 0, 0.5]);
  const samples = await monoSamples(new Uint8Array(clip.buffer));
  assert.deepEqual(samples, new Float32Array([-0.25, 0, 0.5]));
  await assert.rejects(monoSamples(new Uint8Array([micState.opening])), /Incomplete/);
  clip[0] = NaN;
  await assert.rejects(monoSamples(new Uint8Array(clip.buffer)), /Invalid input rate/);
});

test('microphone feedback distinguishes permission, startup and a silent input', () => {
  const message = (status: number) => micMessage(status, 'Uuli Dev');
  assert.match(message(micState.permission), /when macOS asks/);
  assert.match(message(micState.denied), /Uuli Dev.*Microphone/);
  assert.match(message(micState.opening), /still opening/);
  assert.match(message(micState.silent), /input device/);
  assert.equal(micState.interrupted, 7);
  assert.match(message(micState.interrupted), /interrupted.*higher note/);
  assert.match(message(micState.disconnected), /disconnected/);
});

test('only Dictation in the external Warp app uses the terminal input path', () => {
  const target = { pid: 42, app: 'Warp', bundle: 'dev.warp.Warp-Stable', own: false };
  assert.equal(warpDictation({ kind: 'dictation', target }), true);
  assert.equal(warpDictation({ kind: 'agent', target }), false);
  assert.equal(warpDictation({ kind: 'dictation', target: { ...target, own: true } }), false);
  assert.equal(
    warpDictation({ kind: 'dictation', target: { ...target, bundle: 'com.example.warp' } }),
    false
  );
  assert.equal(warpDictation({ kind: 'dictation', target: null }), false);
});

test('a custom Cancel replaces plain Escape and does not take Force Quit', () => {
  const plain = { code: 'Escape', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  assert.ok(cancelShortcutMatches(plain, 'Escape'));
  assert.ok(!cancelShortcutMatches({ ...plain, metaKey: true, altKey: true }, 'Escape'));
  assert.ok(!cancelShortcutMatches(plain, 'Control+KeyX'));
  assert.ok(cancelShortcutMatches({ ...plain, ctrlKey: true, code: 'KeyX' }, 'Control+KeyX'));
});

test('record a lone modifier on release and never fall back to it after another key', () => {
  const r = new ModifierRecorder();
  for (const [key, flag, expected] of [
    ['Meta', 'metaKey', 'Command'],
    ['Alt', 'altKey', 'Alt'],
    ['Control', 'ctrlKey', 'Control'],
    ['Shift', 'shiftKey', 'Shift']
  ] as const) {
    const up = {
      key,
      code: key + 'Left',
      type: 'keyup',
      metaKey: false,
      altKey: false,
      ctrlKey: false,
      shiftKey: false
    };
    const down = { ...up, type: 'keydown', [flag]: true };
    assert.equal(r.record(up), null);
    assert.equal(r.record(down), null);
    assert.equal(r.record(up), expected);
    r.record(down);
    r.record({ ...down, key: 'c', code: 'KeyC' });
    assert.equal(r.record(up), null);
    r.record(down);
    r.record({ ...down, key: 'Control', code: 'ControlRight', ctrlKey: true });
    assert.equal(r.record(up), null);
  }
});

test('native retry status keeps callback timing separate from readiness', () => {
  assert.deepEqual(micProgress(Uint8Array.of(8, 0x21, 0x2d, 1)), {
    status: micState.retrying,
    cause: 'retry-stalled',
    attempt: 1,
    partial: false,
    firstFrame: 300
  });
  assert.equal(micProgress(Uint8Array.of(2)).firstFrame, undefined);
  assert.equal(micProgress(Uint8Array.of(8, 0x10)).cause, 'retry-stopped');
  assert.equal(micProgress(Uint8Array.of(8, 0x30)).cause, 'retry-silent');
  assert.match(micMessage(micState.retrying, 'Uuli'), /reconnecting/);
  assert.match(micMessage(micState.stalled, 'Uuli'), /stopped sending/);
});

test('partial microphone buffers are flagged for review and retain samples', async () => {
  const bytes = new Uint8Array(Float32Array.of(16000, 0.25).buffer);
  assert.equal(recordingPayload(bytes).partial, false);
  const { partial, audio } = recordingPayload(Uint8Array.of(...bytes, micState.partial));
  assert.equal(partial, true);
  assert.deepEqual(await monoSamples(audio), Float32Array.of(0.25));
  assert.equal(micProgress(Uint8Array.of(8, 0x18)).partial, true);
});
