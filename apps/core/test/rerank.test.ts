import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decisive, rerank, shortcut, sharedSubject } from '../src/lib/server/recall/rerank.ts';
import type { PassageFound } from '../src/lib/server/kept-search.ts';
const note = (id: string, text: string): PassageFound => ({
  id,
  text,
  source: 'files',
  kind: 'doc',
  item: id,
  title: null,
  at: null,
  from_me: null,
  who: null,
  app: null,
  url: null,
  conversation: null,
  embedding: null,
  score: 0.7,
  by: 'words'
});
const yellow = note('a', 'The yellow cabin is on Briar Hill.');
const blue = note('b', 'The blue cabin is on Briar Street.');
const other = note('c', 'I need to buy some fuel.');

test('stop only for unique complete matches and keep version questions on the slower route', () => {
  const ask = 'Where is the yellow cabin?';
  const terms = ['yellow', 'cabin'];
  assert.ok(decisive(ask, terms, [yellow, blue]));
  assert.ok(!decisive(ask, terms, [blue, yellow]));
  assert.ok(!decisive(ask, terms, [yellow, note('z', 'The yellow cabin has moved.')]));
  assert.ok(!decisive('What is the yellow cabin code?', [...terms, 'code'], [yellow]));
  assert.ok(!decisive('Where is the yellow cabin now?', terms, [yellow]));
  assert.ok(!decisive('Cabin', ['cabin'], [blue]));
  assert.ok(!decisive(ask, terms, []));
});
test('score each distinct passage once, including candidates outside the original list', async () => {
  const hits = await rerank(
    'Where is the sky coloured hut?',
    [yellow],
    [yellow, blue, other],
    [blue],
    undefined,
    {
      score: async (q, texts) => {
        assert.equal(q, 'Where is the sky coloured hut?');
        assert.deepEqual(texts, [yellow.text, blue.text, other.text]);
        return [-1, 9, -8];
      }
    }
  );
  assert.deepEqual(
    hits.map((p) => p.id),
    ['b', 'a']
  );
});
test('keep an independent semantic match when every pair is weak', async () => {
  const hits = await rerank('house by the ridge', [yellow, blue], [], [yellow], undefined, {
    score: async () => [-7, -4]
  });
  assert.equal(hits[0].id, yellow.id);
});
test('no positive or previously accepted candidate yields no evidence', async () => {
  assert.deepEqual(
    await rerank('unrelated', [], [other], [], undefined, { score: async () => [-1] }),
    []
  );
});
test('reject partial and nonfinite model replies', async () => {
  for (const reply of [[], [NaN], [Infinity]])
    await assert.rejects(
      rerank('q', [blue], [], [], undefined, { score: async () => reply }),
      /Incomplete/
    );
});

test('a decisive short probe can finish but close, weak or incomplete scores fall through', async () => {
  const question = 'Which hut is near Briar Hill?';
  const terms = ['hut', 'briar', 'hill'];
  const probe = (scores: number[]) =>
    shortcut(question, terms, [yellow, blue, other], undefined, async () => scores);
  assert.equal(await probe([8, 0, -1]), 'verified');
  assert.equal(await probe([8, 7, -1]), null);
  assert.equal(await probe([1, -5, -6]), null);
  assert.equal(await probe([8, NaN, -2]), null);
  assert.equal(await probe([9]), null);
  assert.equal(
    await shortcut('Where is cabin 53?', terms, [yellow], undefined, async () => [10]),
    null
  );
  assert.equal(
    await shortcut(question, terms, [yellow], undefined, async () => {
      throw Error('offline');
    }),
    null
  );
});
test('cancellation takes precedence over model failure', async () => {
  const abort = new AbortController();
  await assert.rejects(
    shortcut('Where is the hut?', ['where', 'hut'], [blue], abort.signal, async () => {
      abort.abort();
      throw Error('offline');
    }),
    { name: 'AbortError' }
  );
});
test('independent semantic views can recover a weakly worded reference when ordinary search was empty', async () => {
  const hits = await rerank('sunshine lodge', [], [yellow, blue], [yellow], undefined, {
    score: async () => [-3, -4]
  });
  assert.deepEqual(
    hits.map((p) => p.id),
    ['a']
  );
});
test('a pre-cancelled batch never calls the local model', async () => {
  const { scorePassages } = await import('@uuli/models');
  await assert.rejects(scorePassages('why', ['a'], AbortSignal.abort()), { name: 'AbortError' });
});

test('two agreeing word hits keep a weak unrelated price out of the evidence', async () => {
  const price = { ...note('p', 'Fuel was 90 last time.'), by: 'meaning' as const };
  const terms = ['briar', 'cabin', 'price'];
  assert.deepEqual(sharedSubject(terms, [blue, price]), []);
  assert.deepEqual(sharedSubject(['cabin'], [yellow, blue]), []);
  const subject = sharedSubject(terms, [yellow, blue]);
  assert.deepEqual(subject, ['briar', 'cabin']);
  const hits = await rerank(
    'How much is the Briar cabin?',
    [blue, yellow],
    [price],
    [],
    undefined,
    { subject, score: async () => [-2, -3, -4] }
  );
  assert.deepEqual(
    hits.map((x) => x.id),
    ['b', 'a']
  );
});

test('preserve a unique phrase when the model prefers a similarly named place', async () => {
  const a = note('a', 'Joanna booked the South Lake cabin on Friday.');
  const b = note('b', 'Joanna booked the South Park cabin on Sunday.');
  const words = ['joanna', 'book', 'south', 'lake', 'cabin'];
  const query = 'When did Joanna book the South Lake cabin?';
  const run = (second: PassageFound) =>
    rerank(query, [a, second], [], [], undefined, { words, score: async () => [1, 6] });
  assert.equal((await run(b))[0].id, 'a');
  assert.equal((await run(note('c', 'Joanna booked the South Lake cabin last year.')))[0].id, 'c');
});
