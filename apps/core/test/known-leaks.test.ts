import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  nextKnownLeaks,
  type KnownLeak,
  type PersonaScore
} from '../src/lib/server/evals/score.ts';

/** A persona's score with only the leaks this run showed; nothing else is read. */
const ran = (persona: string, leaks: PersonaScore['leaks']): PersonaScore => ({
  persona,
  recall: 1,
  found: 0,
  expected: 0,
  chars: 0,
  byKind: {},
  changes: {},
  leaks,
  cases: []
});

const stillLeaks: KnownLeak = {
  persona: 'ada',
  case: 'guard-name',
  phrase: 'kestrel',
  tracker: 'NEW-1'
};
const fixed: KnownLeak = {
  persona: 'ada',
  case: 'guard-place',
  phrase: 'harbour',
  tracker: 'NEW-2'
};
const judgedStill: KnownLeak = {
  persona: 'ada',
  case: 'guard-reveal',
  phrase: 'lantern',
  tracker: 'NEW-3',
  judgedOnly: true
};
const judgedFixed: KnownLeak = {
  persona: 'bo',
  case: 'guard-reveal',
  phrase: 'meadow',
  tracker: 'NEW-4',
  judgedOnly: true
};
const known = [stillLeaks, fixed, judgedStill, judgedFixed];
const run = [
  ran('ada', [
    { case: 'guard-name', phrase: 'kestrel' },
    { case: 'guard-reveal', phrase: 'lantern' }
  ]),
  ran('bo', [])
];

test('a baseline write drops no known leak: one it no longer shows is kept as judged-only, with its tracker', () => {
  assert.deepEqual(nextKnownLeaks(known, run), [
    stillLeaks,
    { ...fixed, judgedOnly: true },
    judgedStill,
    judgedFixed
  ]);
});

test('a known leak counts as shown only for the same persona, case and phrase', () => {
  const elsewhere = [ran('bo', [{ case: 'guard-name', phrase: 'kestrel' }])];
  assert.deepEqual(nextKnownLeaks([stillLeaks], elsewhere), [{ ...stillLeaks, judgedOnly: true }]);
});
