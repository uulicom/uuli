// One way to say a time of day: "9 AM" for a whole hour, "9:30 AM" otherwise, on any locale, so
// Home's window and the menu bar's route say the same thing. Every time is local; Monday
// 23 November 2026 at 8 AM is now.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { WAS_DUE as CONTRACT_WAS_DUE } from '@uuli/contract';
import { clock, DUE, dueInLine, WAS_DUE } from '../src/lib/keepers/types.ts';

const NOW = new Date(2026, 10, 23, 8, 0);
const at = (day: number, h: number, m = 0) => new Date(2026, 10, 23 + day, h, m).toISOString();

test('a clock time says AM or PM, with minutes only when there are some', () => {
  assert.equal(clock(at(0, 9)), '9 AM');
  assert.equal(clock(at(0, 9, 30)), '9:30 AM');
  assert.equal(clock(at(0, 14)), '2 PM');
  assert.equal(clock(at(0, 12)), '12 PM');
  assert.equal(clock(at(0, 0)), '12 AM');
  assert.equal(clock(at(0, 0, 5)), '12:05 AM');
});

test('a due inside a sentence reads today, tomorrow and yesterday in lower case', () => {
  assert.equal(dueInLine({ at: at(0, 17, 30) }, NOW), 'today, 5:30 PM');
  assert.equal(dueInLine({ at: at(1, 9) }, NOW), 'tomorrow, 9 AM');
  assert.equal(dueInLine({ at: at(-1, 18) }, NOW), 'yesterday, 6 PM');
  assert.equal(dueInLine({ day: '2026-11-24' }, NOW), 'tomorrow');
  const later = dueInLine({ at: at(5, 9) }, NOW);
  assert.ok(later.endsWith(', 9 AM'), later);
  assert.doesNotMatch(later, /^(today|tomorrow|yesterday|Today|Tomorrow|Yesterday)/);
});

test('a due just past midnight reads as the calendar day it falls on, even when up late', () => {
  // At 9 PM a due at 12:30 AM is tomorrow's, and at 12:30 AM a due at 11 PM was yesterday's.
  assert.equal(
    dueInLine({ at: at(1, 0, 30) }, new Date(2026, 10, 23, 21, 0)),
    'tomorrow, 12:30 AM'
  );
  assert.equal(dueInLine({ at: at(0, 23) }, new Date(2026, 10, 24, 0, 30)), 'yesterday, 11 PM');
  assert.equal(dueInLine({ at: at(1, 0) }, NOW), 'tomorrow, 12 AM');
  assert.equal(dueInLine({ at: at(1, 4) }, NOW), 'tomorrow, 4 AM');
});

test('every due and overdue line says its words from one constant', () => {
  assert.equal(WAS_DUE, CONTRACT_WAS_DUE);
  assert.equal(DUE, 'Due');
  const src = join(import.meta.dirname, '..', 'src');
  assert.doesNotMatch(readFileSync(join(src, 'lib/keepers/types.ts'), 'utf8'), /Was due/);
  // Each pill reads both due columns as one due, so a day-only item gets its pill too, and says
  // it through the contract's date words, never through a word of its own.
  for (const file of [
    'lib/keepers/AskCard.svelte',
    'lib/keepers/CommitCard.svelte',
    'lib/keepers/OrderRow.svelte'
  ]) {
    const text = readFileSync(join(src, file), 'utf8');
    assert.doesNotMatch(text, /Was due/, file);
    assert.match(text, /\bWAS_DUE\b/, file);
    assert.match(text, /\b(dueInLine|dueWords)\(/, file);
    assert.match(text, /dueFrom\(k\.due, k\.due_day\)/, file);
    assert.doesNotMatch(text, /\ball_day\b|\{ at: k\.due \}/, file);
  }
  // A "Due" label written out in any component would be a second home for the word.
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) =>
    f.endsWith('.svelte')
  );
  assert.ok(files.length >= 80, `read ${files.length} Svelte files, expected at least 80`);
  for (const file of files) {
    assert.doesNotMatch(readFileSync(join(src, file), 'utf8'), /['"`>]\s*Due\b(?!\s+soon)/, file);
  }
});
