// The embedding seam: under the test runner nothing reaches the model, and a fake set with
// useEmbedder answers every embed and embedOne in the process.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { embed, embedOne, useEmbedder } from '../src/index.ts';

afterEach(() => useEmbedder(null));

test('the test runner marks this process, so the refusal below is the one a test meets', () => {
  // Run outside node --test, an embed with no fake would load the real model instead.
  assert.ok(process.env.NODE_TEST_CONTEXT);
});

test('under the test runner an embed with no embedder set refuses, naming useEmbedder', async () => {
  await assert.rejects(embed(['a']), /useEmbedder/);
});

test('a set embedder answers embed and embedOne, and sees the texts and the query flag', async () => {
  const seen: { texts: string[]; query?: boolean }[] = [];
  useEmbedder(async (texts, opts) => {
    seen.push({ texts, query: opts.query });
    return texts.map((t) => [t.length, 1]);
  });
  assert.deepEqual(await embed(['a', 'bb']), [
    [1, 1],
    [2, 1]
  ]);
  assert.deepEqual(await embedOne('ccc', { query: true }), [3, 1]);
  assert.deepEqual(seen, [
    { texts: ['a', 'bb'], query: undefined },
    { texts: ['ccc'], query: true }
  ]);
});

test('under the test runner an embed can answer only while a fake is set', async () => {
  const { canEmbed } = await import('../src/index.ts');
  assert.equal(canEmbed(), false);
  useEmbedder(async (texts) => texts.map(() => [0]));
  assert.equal(canEmbed(), true);
  useEmbedder(null);
  assert.equal(canEmbed(), false);
});

test('setting the embedder back to null restores the refusal', async () => {
  useEmbedder(async (texts) => texts.map(() => [0]));
  assert.deepEqual(await embed(['a']), [[0]]);
  useEmbedder(null);
  await assert.rejects(embed(['a']), /useEmbedder/);
});

test('under the test runner a reaction read with no reactor set refuses, naming useReactor', async () => {
  const { reactionScores, useReactor } = await import('../src/index.ts');
  await assert.rejects(reactionScores('We closed the deal!'), /useReactor/);
  useReactor(async (text) => ({ scores: { '🎉': text.length / 100 }, serious: 0 }));
  assert.deepEqual(await reactionScores('ok'), { scores: { '🎉': 0.02 }, serious: 0 });
  useReactor(null);
});

test('a reaction read passes the earlier lines, and the input pairs them as training does', async () => {
  const { reactionInput, reactionScores, useReactor } = await import('../src/index.ts');
  let got: string[] = [];
  useReactor(async (_t, context) => ((got = context), null));
  await reactionScores('now', ['a', 'b']);
  assert.deepEqual(got, ['a', 'b']);
  useReactor(null);
  assert.deepEqual(reactionInput('now', ['a', 'b', 'c']), ['b\nc', 'now']);
  assert.deepEqual(reactionInput('now', []), ['', 'now']);
  assert.equal(reactionInput('x'.repeat(700), ['y'.repeat(400)])[1].length, 600);
  assert.equal(reactionInput('x', ['y'.repeat(400)])[0].length, 300);
});

test('under the test runner a moment read with no reader set refuses, naming useMomentReader', async () => {
  const { readMoment, useMomentReader, momentInput } = await import('../src/index.ts');
  await assert.rejects(readMoment('shorter please'), /useMomentReader/);
  useMomentReader(async (text, before) => ({
    scores: { format: 0.9 },
    kinds: before ? ['format', 'correction'] : ['format']
  }));
  assert.deepEqual((await readMoment('shorter please', 'Here is the summary.'))?.kinds, [
    'format',
    'correction'
  ]);
  useMomentReader(null);
  assert.deepEqual(momentInput('x'.repeat(700), 'y'.repeat(400)), [
    'y'.repeat(300),
    'x'.repeat(600)
  ]);
});
