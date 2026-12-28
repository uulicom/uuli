import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankRevisions } from '../src/lib/server/recall/revisions.ts';

function order(query: string, ...passages: string[]) {
  const ranks = new Map(passages.map((_, i) => [i, 0.9 - i / 10]));
  rankRevisions(
    query,
    passages.map((passage, n) => ({ n, passage: { passage, mine: true } })),
    ranks
  );
  return [...ranks].sort((a, b) => b[1] - a[1]).map(([n]) => n);
}

test('keep the revised plan ahead of incidental matches and retain the earlier plan', () => {
  const old = 'Original pickup for Westbrook supplies was noon.';
  const now = 'Updated pickup for Westbrook supplies is six.';
  assert.deepEqual(
    order('When is the Westbrook supplies pickup?', old, 'More Westbrook news', now),
    [2, 1, 0]
  );
  assert.deepEqual(order('What was the original Westbrook supplies pickup?', now, old), [1, 0]);
});

test('keep distinct orders and unrelated or unconfirmed changes apart', () => {
  assert.deepEqual(
    order('What happened to TX-382?', 'Final fix for TX-383', 'Notes on TX382'),
    [1, 0]
  );
  assert.deepEqual(
    order('Show TX-382 and TX-383', 'Original TX-382 plan', 'Updated TX-383 plan'),
    [0, 1]
  );
  assert.deepEqual(
    order('Camp schedule', 'First plan for camp schedule', 'Camp schedule is not confirmed'),
    [0, 1]
  );
  assert.deepEqual(order('Camp schedule', 'Original camp schedule', 'New camp director'), [0, 1]);
});

test('an excluded alternative stays available behind the requested subject', () => {
  assert.deepEqual(
    order('Travel reimbursement rather than meals', 'Meals reimbursement', 'Travel reimbursement'),
    [1, 0]
  );
});
test('a withheld or unranked line cannot promote or displace a passage', () => {
  const ranks = new Map([
    [0, 0.8],
    [2, 0.5]
  ]);
  rankRevisions(
    'Meadow shuttle',
    [
      { n: 0, passage: { mine: true, passage: 'Original Meadow shuttle plan' } },
      { n: 1, passage: { mine: true, passage: 'Updated Meadow shuttle plan' } },
      { n: 2 }
    ],
    ranks
  );
  assert.deepEqual(
    [...ranks],
    [
      [0, 0.8],
      [2, 0.5]
    ]
  );
});
