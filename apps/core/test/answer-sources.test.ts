// What a chat answer rested on: the AI declares the numbered lines in its answer's sources field,
// and the sources are only the lines it names. Nothing is read from the answer's words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Recalled } from '../src/lib/server/recall/index.ts';
import { recallParts } from '../src/lib/server/recall/prompt.ts';
import { sourcesUsed } from '../src/lib/server/recall/used.ts';

const recalled: Recalled = {
  omitted: [],
  gaps: [],
  evidence: [
    { text: 'You keep bees.', cite: 'claim:c:b1', n: 1 },
    { text: 'Hive notes: two boxes', cite: 'node:hive', label: 'Hive notes', n: 2 },
    { text: 'Sam: your partner', cite: 'people', n: 3 },
    { text: 'Hive notes again', cite: 'node:hive2', label: 'hive notes', n: 4 },
    { text: 'Ten tabs of synth music', cite: 'topic:synth', label: 'Synth music', n: 5 }
  ],
  withheld: []
};

test('the sources are the used lines, named once, and unused lines never show', () => {
  assert.deepEqual(sourcesUsed(recalled, [2, 3, 4, 9]), ['Hive notes', 'Your people, from Photos']);
  assert.deepEqual(sourcesUsed(recalled, []), []);
});

test('numbered background carries each line its number', () => {
  const text = JSON.stringify(recallParts(recalled, { numbered: true }));
  assert.match(text, /"\[2\] Hive notes: two boxes"/);
  assert.match(text, /"\[5\] Ten tabs of synth music"/);
  assert.doesNotMatch(JSON.stringify(recallParts(recalled)), /\[\d\]/);
});

/** Line 2, a labelled line, was held: the lines sent keep their own numbers around it. */
const held: Recalled = {
  ...recalled,
  evidence: [
    { text: 'Hive notes: two boxes', cite: 'node:hive', label: 'Hive notes', n: 1 },
    { text: 'You keep bees.', cite: 'claim:c:b1', label: 'Bee log', n: 3 },
    { text: 'Sam: your partner', cite: 'people', n: 4 }
  ]
};

test('a Used number whose line the gate held shows no source and cites nothing', () => {
  assert.deepEqual(sourcesUsed(held, [2]), []);
  assert.deepEqual(sourcesUsed(held, [3]), ['Bee log']);
});

test('a number the answer declared whose line the gate held shows no source', () => {
  assert.deepEqual(sourcesUsed(held, [2, 4]), ['Your people, from Photos']);
});
