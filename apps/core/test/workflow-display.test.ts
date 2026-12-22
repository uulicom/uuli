import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatShare,
  formatDuration,
  formatCompactTokens,
  exactTokens
} from '../src/lib/ui/format.ts';
import { runTotals } from '../src/lib/chats/token-mix.ts';

test('run labels preserve small durations, hours and exact counts', () => {
  assert.deepEqual(
    [-1, 0, 1, 999, 1000, 59999, 60000, 842000, 3600000, 13152000].map(formatDuration),
    ['0s', '0s', '<1s', '<1s', '1s', '59s', '1m', '14m 2s', '1h', '3h 39m']
  );
  assert.equal(formatShare(1, 500), '<1%');
  assert.equal(formatShare(499, 500), '>99%');
  assert.equal(formatShare(0, 0), '0%');
  assert.equal(formatCompactTokens(842), '842');
  if (Intl.NumberFormat().resolvedOptions().locale.startsWith('en')) {
    assert.equal(formatCompactTokens(43024642), '43.0M');
    assert.equal(formatCompactTokens(916700), '916.7K');
  }
  assert.equal(exactTokens(43024642), (43024642).toLocaleString() + ' tokens');
});

test('pass totals count cache only once and separate rework and missing data', () => {
  const step = { agent: 'Byte', stage: 'build', attempt: 1, tokens: 100, ms: 4000 };
  const result = runTotals([
    { ...step, inputTokens: 80, cacheReadTokens: 60, cacheWriteTokens: 15, outputTokens: 20 },
    { ...step, attempt: 2, tokens: 25, ms: 300 }
  ]);
  assert.equal(result.hit, 75);
  assert.deepEqual(
    result.parts.map((p) => p.count),
    [60, 15, 5, 20, 25]
  );
  assert.deepEqual(result.initial, { tokens: 100, ms: 4000 });
  assert.deepEqual(result.rework, { tokens: 25, ms: 300 });
  assert.equal(result.tokens, 125);
  assert.equal(runTotals([]).hit, null);
});
