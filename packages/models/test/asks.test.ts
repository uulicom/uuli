// The ask reader's loading: a head scores a vector the way tools/asks/train.py fitted it, a head
// for another embedding model is never used, and under the test runner no head and no model load
// unless a test sets a stand-in. Every head here is a toy made in the test.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASKS_DIR, loadAskHead, scoreAsk, type AskHead } from '../src/asks.ts';
import { readAsk, readAsks, useAskReader } from '../src/index.ts';

afterEach(() => useAskReader(null));

const KINDS = ['ask', 'promise', 'moved', 'called_off'] as AskHead['kinds'];
const THRESHOLDS = { ask: 0.5, promise: 0.5, moved: 0.9, called_off: 0.5 };

test('a logistic head scores each kind as a sigmoid and keeps the kinds over their threshold', () => {
  const head: AskHead = {
    version: 1,
    embedder: 'multilingual-e5-small',
    kinds: KINDS,
    thresholds: THRESHOLDS,
    type: 'logistic',
    weights: [
      [2, 0],
      [0, 2],
      [1, 1],
      [-1, -1]
    ],
    bias: [0, 0, 0, 0]
  };
  const read = scoreAsk(head, [1, 0]);
  assert.equal(read.scores.ask, 1 / (1 + Math.exp(-2)));
  assert.equal(read.scores.promise, 0.5);
  // moved scores 0.73, under its 0.9: a kind is read only over its own threshold.
  assert.deepEqual(read.kinds, ['ask', 'promise']);
});

test('an mlp head runs its hidden layer with ReLU first', () => {
  const head: AskHead = {
    version: 1,
    embedder: 'multilingual-e5-small',
    kinds: KINDS,
    thresholds: THRESHOLDS,
    type: 'mlp',
    hidden: {
      weights: [
        [1, 0],
        [0, 1]
      ],
      bias: [0, -5]
    },
    weights: [
      [3, 0],
      [0, 3],
      [0, 0],
      [0, 0]
    ],
    bias: [-1, -1, 0, -1]
  };
  // Hidden: [1, max(0, 1 - 5)] = [1, 0]; ask 3 - 1 = 2, promise -1.
  const read = scoreAsk(head, [1, 1]);
  assert.equal(read.scores.ask, 1 / (1 + Math.exp(-2)));
  assert.equal(read.scores.promise, 1 / (1 + Math.exp(1)));
  assert.deepEqual(read.kinds, ['ask']);
});

test('a head is found by the embedding model in use, and one made for another model is never used', () => {
  const assets = mkdtempSync(join(tmpdir(), 'uuli-asks-'));
  mkdirSync(join(assets, ASKS_DIR), { recursive: true });
  const head = (embedder: string) => ({
    version: 1,
    embedder,
    kinds: KINDS,
    thresholds: THRESHOLDS,
    type: 'logistic',
    weights: [[0], [0], [0], [0]],
    bias: [0, 0, 0, 0]
  });
  writeFileSync(
    join(assets, ASKS_DIR, 'asks-multilingual-e5-small.json'),
    JSON.stringify(head('multilingual-e5-small'))
  );
  // A file named for one model that says it was made on another is refused.
  writeFileSync(
    join(assets, ASKS_DIR, 'asks-bge-small-en.json'),
    JSON.stringify(head('multilingual-e5-small'))
  );
  assert.equal(loadAskHead(assets, 'multilingual-e5-small')?.embedder, 'multilingual-e5-small');
  assert.equal(loadAskHead(assets, 'bge-small-en'), null);
  assert.equal(loadAskHead(assets, 'multilingual-e5-base'), null);
});

test('under the test runner the reader is null with no stand-in, so the patterns read every line', async () => {
  assert.ok(process.env.NODE_TEST_CONTEXT);
  assert.equal(await readAsk('can you send the invoice?'), null);
  assert.deepEqual(await readAsks(['a', 'b']), [null, null]);
});

test('a stand-in set with useAskReader answers every line', async () => {
  useAskReader(async (text) =>
    text.includes('?')
      ? { scores: { ask: 1, promise: 0, moved: 0, called_off: 0 }, kinds: ['ask'] }
      : null
  );
  assert.deepEqual((await readAsk('kannst du?'))?.kinds, ['ask']);
  assert.deepEqual(
    (await readAsks(['ok', 'tu peux ?'])).map((r) => r?.kinds ?? null),
    [null, ['ask']]
  );
});
