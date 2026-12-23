import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readHeroes, splitNumbers, valueBreaks } from '../src/lib/reveal/sources.ts';

test('3D files is the label for a count, even next to another file type', () => {
  assert.deepEqual(
    readHeroes(['34', '3D files', '1', 'spreadsheet']).map((h) => [h.figure, h.label]),
    [
      ['34', '3D files'],
      ['1', 'spreadsheet']
    ]
  );
});

test('a line with ISO dates keeps each date as one part, marked as a date, beside its count', () => {
  assert.deepEqual(
    splitNumbers('23 commits from 2026-11-19 to 2026-11-24, last commit 2026-11-23.'),
    [
      { text: '23', kind: 'number' },
      { text: ' commits from ', kind: 'words' },
      { text: '2026-11-19', kind: 'date' },
      { text: ' to ', kind: 'words' },
      { text: '2026-11-24', kind: 'date' },
      { text: ', last commit ', kind: 'words' },
      { text: '2026-11-23', kind: 'date' },
      { text: '.', kind: 'words' }
    ]
  );
});

test('counts, times, percents and a month name are cut as numbers and words, as before dates', () => {
  const numbers = (line: string) =>
    splitNumbers(line).map((p) => (p.kind === 'words' ? p.text : `[${p.text}:${p.kind}]`));
  assert.deepEqual(numbers('3,904 tracks'), ['[3,904:number]', ' tracks']);
  assert.deepEqual(numbers('up at 7am'), ['up at ', '[7am:number]']);
  assert.deepEqual(numbers('40% of your time'), ['[40%:number]', ' of your time']);
  assert.deepEqual(numbers('12x more'), ['[12x:number]', ' more']);
  assert.deepEqual(numbers('1.5k visits'), ['[1.5k:number]', ' visits']);
  assert.deepEqual(numbers('last seen Nov 18'), ['last seen Nov ', '[18:number]']);
  assert.deepEqual(numbers('v2 and mp3'), ['v2 and mp3']);
});

test('a highlight that starts with a date is never read as a number figure', () => {
  const heroes = readHeroes(['2026-11-19 first commit', '412 commits']);
  assert.deepEqual(
    heroes.map((h) => h.figure),
    ['412']
  );
  assert.equal(heroes[0].label, '2026-11-19 first commit');
  assert.deepEqual(readHeroes(['2026-11-19 first commit']), [
    { figure: '2026-11-19 first commit', unit: '', label: '', value: null }
  ]);
});

test('a value breaks only after a "/", "." or "_", never inside a word, and its parts are its text', () => {
  assert.deepEqual(valueBreaks('CONTRIBUTING.md'), ['CONTRIBUTING.', 'md']);
  assert.deepEqual(valueBreaks('src/lib, docs_site'), ['src/', 'lib, docs_', 'site']);
  assert.deepEqual(valueBreaks('2026-11-19'), ['2026-11-19']);
  assert.deepEqual(valueBreaks('823'), ['823']);
  for (const value of ['CONTRIBUTING.md', 'src/lib, docs_site', '.env', 'a/'])
    assert.equal(valueBreaks(value).join(''), value);
});
