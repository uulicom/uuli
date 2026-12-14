// Uuli's own voice: the breaks added before Pocket TTS reads a line, and how each
// voice is given its words. The model itself is not run here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HARD_RUN, pace } from '../src/lib/server/pace.ts';
import { sayable, voiceKey } from '../src/lib/server/voice.ts';

test('punctuated text passes unchanged', () => {
  const text = 'Good morning. You have three things today, and the first is at ten.';
  assert.equal(pace(text), text);
  assert.equal(pace('Is it done? Yes!'), 'Is it done? Yes!');
});

test('a long run without punctuation is cut before a joining word', () => {
  const out = pace(
    'so this morning I went through the list and moved the two calls to tomorrow because the client asked for more time'
  );
  assert.equal(
    out,
    'so this morning I went through the list, and moved the two calls to tomorrow because the client asked for more time.'
  );
});

test('a short run keeps its joining words whole', () => {
  assert.equal(pace('salt and pepper'), 'salt and pepper.');
});

test('a run with no joining word is cut where it reaches the limit', () => {
  const words = Array.from({ length: 40 }, () => 'word');
  const pieces = pace(words.join(' '))
    .split(/[,.]\s*/)
    .filter(Boolean);
  assert.ok(pieces.every((p) => p.split(' ').length <= HARD_RUN));
  assert.equal(pieces.join(' ').split(' ').length, 40);
});

test('each line that ends without punctuation becomes a sentence', () => {
  assert.equal(
    pace('buy milk\ncall the dentist\n\nsend the deck'),
    'buy milk. call the dentist. send the deck.'
  );
  assert.equal(pace('first item,\nsecond item'), 'first item. second item.');
});

test('a word in quotes or after one counts as it reads', () => {
  assert.equal(pace('“and” is a word.'), '“and” is a word.');
  assert.equal(pace('She said "fine." Then she left.'), 'She said "fine." Then she left.');
});

test("Uuli's own voice hears the name respelled and the breaks; ElevenLabs gets the words as written", () => {
  const text =
    'Uuli moved the call to tomorrow because the client asked for more time and nobody minded';
  assert.equal(
    sayable(text, { provider: 'uuli' }),
    'Oolee moved the call to tomorrow because the client asked for more time, and nobody minded.'
  );
  const legacy = { provider: 'uuli' as const, nameAs: 'Oo-lee' };
  assert.equal(sayable('Hi, Uuli here.', legacy), 'Hi, Oolee here.');
  assert.equal(sayable('Hi, Uuli here', { provider: 'uuli' }), 'Hi, Oolee here.');
  assert.equal(sayable('Hi, Uuli here', { provider: 'elevenlabs' }), 'Hi, Uuli here');
});

test("the greeting's cache key names Uuli's own voice apart from the others", () => {
  assert.match(voiceKey({ provider: 'uuli' }), /^uuli-/);
  assert.match(voiceKey({ provider: 'elevenlabs' }), /^eleven-v2-/);
});

test('fresh profiles and retired system voice settings select local speech', async () => {
  const { useThrowawayHome } = await import('./home.ts');
  useThrowawayHome('voice-default');
  const { memory } = await import('@uuli/memory');
  const { saveVoice, voiceChoice } = await import('../src/lib/server/voice.ts');
  assert.equal((await voiceChoice()).provider, 'uuli');
  await (await memory()).setSetting('voice', { provider: 'mac', nameAs: 'Ooh-lee' });
  assert.deepEqual(await voiceChoice(), { provider: 'uuli' });
  const legacy = { provider: 'uuli' as const, nameAs: 'Other' };
  await (await memory()).setSetting('voice', legacy);
  assert.deepEqual(await voiceChoice(), { provider: 'uuli' });
  await saveVoice(legacy);
  assert.deepEqual(await (await memory()).getSetting('voice'), { provider: 'uuli' });
});
