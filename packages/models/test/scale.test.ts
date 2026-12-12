// The two embedding models and the score scale: the English model's scores pass
// unchanged; the multilingual model's are put on the English scale, so every threshold keeps its
// meaning; a threshold maps back for a query; and readQuestion refuses under a test like embed.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  embedderName,
  offScale,
  onScale,
  readQuestion,
  setEmbedder,
  similarity,
  useQuestionReader
} from '../src/index.ts';

afterEach(() => {
  setEmbedder('bge-small-en');
  useQuestionReader(null);
});

test('the English model is the default, and its scores pass unchanged', () => {
  assert.equal(embedderName(), 'bge-small-en');
  for (const s of [-0.2, 0.3, 0.52, 0.66, 0.92]) {
    assert.equal(onScale(s), s);
    assert.equal(offScale(s), s);
  }
});

test("the multilingual model's scores go onto the English scale, in order, and back", () => {
  setEmbedder('multilingual-e5-small');
  assert.equal(embedderName(), 'multilingual-e5-small');
  // RELEVANT (0.52 on the English scale) is a higher raw score on the multilingual one.
  assert.ok(offScale(0.52) > 0.75 && offScale(0.52) < 0.85, String(offScale(0.52)));
  let last = -Infinity;
  for (let s = 0.5; s <= 1.0001; s += 0.01) {
    const v = onScale(s);
    assert.ok(v >= last, `in order at ${s}`);
    last = v;
  }
  for (const t of [0.4, 0.52, 0.56, 0.66, 0.72, 0.85, 0.92])
    assert.ok(Math.abs(onScale(offScale(t)) - t) < 1e-6, `round trip at ${t}`);
  // similarity reads on the English scale too.
  const a = [1, 0];
  const b = [Math.cos(0.6), Math.sin(0.6)];
  assert.ok(Math.abs(similarity(a, b) - onScale(Math.cos(0.6))) < 1e-9);
});

test('under the test runner readQuestion refuses with no stand-in, and a stand-in answers', async () => {
  await assert.rejects(readQuestion('what is on tomorrow?'), /useQuestionReader/);
  useQuestionReader(async () => ({
    shape: 'agenda',
    shapeScore: 0.9,
    act: false,
    actScore: 0.1,
    when: 'tomorrow',
    whenScore: 0.9
  }));
  assert.equal((await readQuestion('¿qué tengo mañana?'))?.when, 'tomorrow');
});
