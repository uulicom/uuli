// Names kept whole: a studio called "New Leaf Studio" is never the keywords "leaf" and "studio".
// Every name here is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namePatterns, shownWord, tokenize } from '../src/keywords.ts';

test('a name of two or more words stays one keyword, however it is written', () => {
  const names = namePatterns(['Harbor Robotics', 'New Leaf Studio', 'solo']);
  const said = (t: string) => tokenize(t, names).map(shownWord);
  assert.deepEqual(said('Merged into Harbor-Robotics/tidewatch'), [
    'merged',
    'harbor robotics',
    'tidewatch'
  ]);
  assert.deepEqual(said('harborrobotics.com pricing'), ['harbor robotics', 'pricing']);
  assert.deepEqual(said('New Leaf Studio opening'), ['new leaf studio', 'opening']);
  assert.deepEqual(said('a new leaf'), ['leaf'], 'a part of a name is only its word');
  assert.deepEqual(
    tokenize('Harbor Robotics'),
    ['harbor', 'robotics'],
    'no names given: as before'
  );
});
