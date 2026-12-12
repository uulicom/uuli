import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEAD_IN_MS, withLeadIn } from '../src/lib/server/wav.ts';

/** A mono 16-bit PCM WAV at 24 kHz whose every sample is `value`. */
function wav(samples: number, value: number): Buffer {
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(value, i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVE', 8, 'ascii');
  head.write('fmt ', 12, 'ascii');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(24_000, 24);
  head.writeUInt32LE(48_000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii');
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

test('a spoken clip starts after a beat of silence, with a soft first sound', () => {
  const before = wav(2_400, 10_000);
  const after = withLeadIn(before);
  const pad = Math.round((24_000 * LEAD_IN_MS) / 1000);
  assert.equal(after.readUInt32LE(4), after.length - 8, 'the RIFF size covers the whole file');
  assert.equal(after.readUInt32LE(40), (pad + 2_400) * 2, 'the data size covers the silence too');
  assert.equal(after.readInt16LE(44), 0, 'it starts silent');
  assert.equal(after.readInt16LE(44 + (pad - 1) * 2), 0, 'silent to the end of the lead-in');
  const first = after.readInt16LE(44 + pad * 2);
  assert.ok(first < 10_000, 'the first sound is softened');
  assert.equal(after.readInt16LE(after.length - 2), 10_000, 'the rest is untouched');
});

test('anything that is not a WAV comes back unchanged', () => {
  const mp3 = Buffer.from('ID3 not a wav at all');
  assert.equal(withLeadIn(mp3), mp3);
});
