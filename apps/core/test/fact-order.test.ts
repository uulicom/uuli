// The Memory map's detail lists a node's facts in reading order: a repo's commits (how many, the
// first, the last), then its lines and folders, whatever order memory hands the keys back in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { factName, factValue, orderedFacts, sayDate } from '../src/lib/memory-map/neighbours.ts';

/** The labels a detail shows, in order. */
const labels = (facts: Record<string, unknown>) =>
  orderedFacts(facts).map(([key]) => factName(key));

test('a repo with all six facts reads commits, first, last, lines added, lines removed, then folders', () => {
  // Postgres jsonb gives keys back shortest first, then by bytes: this is how memory returns them.
  const asStored = {
    commits90d: 42,
    lastCommit: '2026-11-24',
    topFolders: 'apps/core, packages/memory',
    firstCommit: '2026-09-01',
    linesAdded90d: 1200,
    linesRemoved90d: 300
  };
  assert.deepEqual(labels(asStored), [
    'Commits 90d',
    'First commit',
    'Last commit',
    'Lines added 90d',
    'Lines removed 90d',
    'Most changed in'
  ]);
  // Values stay with their keys.
  assert.deepEqual(orderedFacts(asStored)[1], ['firstCommit', '2026-09-01']);
});

test('a repo with no commits of the user shows its last commit, with its other facts in order', () => {
  assert.deepEqual(labels({ lastCommit: '2026-10-02', commits90d: 0, branch: 'main' }), [
    'Commits 90d',
    'Last commit',
    'Branch'
  ]);
});

test('a node that is not a repo keeps its facts in the order they came', () => {
  assert.deepEqual(labels({ visits30d: 12, lastVisit: '2026-11-20', site: 'example.org' }), [
    'Visits 30d',
    'Last visit',
    'Site'
  ]);
});

test('a day reads as a date, and a top folder that is a file is not called a folder', () => {
  assert.equal(factValue('2026-09-01'), 'Sep 1, 2026');
  assert.equal(sayDate('2026-11-27'), 'Nov 27, 2026');
  // Anything else stays as it came, a date that is not one included.
  assert.equal(sayDate('2026-02-30'), '2026-02-30');
  assert.equal(factValue('apps/core, CONTRIBUTING.md'), 'apps/core, CONTRIBUTING.md');
  assert.equal(factValue(12840), (12840).toLocaleString());
  assert.equal(factName('topFolders'), 'Most changed in');
});
