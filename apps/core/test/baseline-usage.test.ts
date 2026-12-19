import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tokenCounts } from '../src/lib/server/ai/call-log.ts';

// One request per batch. Each invocation (including a retry or web child) has
// its own slot. Updates are ordered cumulative snapshots, never deltas.
type Snapshot = {
  attempt: number;
  purpose: 'chat' | 'web-search';
  outcome: 'ok' | 'cancelled' | 'failed';
  cli: 'codex' | 'claude';
  usage?: Record<string, number>;
};

function summarize(events: Snapshot[]) {
  const latest = new Map<number, Snapshot>();
  for (const event of events) {
    const previous = latest.get(event.attempt);
    const usage =
      tokenCounts(event.usage, event.cli).tokens === null ? previous?.usage : event.usage;
    latest.set(event.attempt, { ...event, usage });
  }
  const sums = { chat: 0, web: 0, cancelled: 0, failed: 0, unknown: 0, known: 0 };
  for (const { purpose, outcome, cli, usage } of latest.values()) {
    const { tokens } = tokenCounts(usage, cli);
    if (tokens === null) {
      sums.unknown++;
      continue;
    }
    const bucket = outcome !== 'ok' ? outcome : purpose === 'chat' ? 'chat' : 'web';
    sums[bucket] += tokens;
    sums.known += tokens;
  }
  return sums;
}

test('Claude result usage adds separate cache reads and writes once', () => {
  const usage = {
    input_tokens: 10,
    cache_read_input_tokens: 30,
    cache_creation_input_tokens: 5,
    output_tokens: 3
  };
  assert.deepEqual(tokenCounts(usage, 'claude'), { inputTokens: 45, outputTokens: 3, tokens: 48 });
  // Codex App Server forwards cumulative input, output and total only.
  // Cached input is already included. No cache split survives the adapter.
  assert.deepEqual(tokenCounts({ ...usage, cached_input_tokens: 8 }, 'codex'), {
    inputTokens: 10,
    outputTokens: 3,
    tokens: 13
  });
});

test('missing usage is unknown and a reported zero is real', () => {
  assert.deepEqual(tokenCounts(undefined, 'claude'), { tokens: null });
  assert.deepEqual(tokenCounts({}, 'codex'), { tokens: null });
  assert.deepEqual(tokenCounts({ total_tokens: 0 }, 'codex'), { tokens: 0 });
  assert.deepEqual(tokenCounts({ output_tokens: 4 }, 'claude'), { outputTokens: 4, tokens: 4 });
});

test('one request counts cumulative updates once per attempt and keeps interrupted work separate', () => {
  const chat: Snapshot = {
    attempt: 1,
    purpose: 'chat',
    outcome: 'ok',
    cli: 'codex',
    usage: { input_tokens: 90, output_tokens: 10, total_tokens: 100 }
  };
  const web: Snapshot = {
    attempt: 2,
    purpose: 'web-search',
    outcome: 'ok',
    cli: 'claude',
    usage: {
      input_tokens: 5,
      cache_read_input_tokens: 12,
      cache_creation_input_tokens: 2,
      output_tokens: 1
    }
  };
  const result = summarize([
    { ...chat, usage: { total_tokens: 25 } },
    web,
    web,
    chat,
    chat,
    { ...chat, outcome: 'cancelled', usage: undefined },
    { ...chat, attempt: 3, outcome: 'failed', usage: { total_tokens: 7 } },
    { ...chat, attempt: 4 },
    { ...chat, attempt: 5, outcome: 'cancelled', usage: undefined }
  ]);
  assert.deepEqual(result, {
    chat: 100,
    web: 20,
    cancelled: 100,
    failed: 7,
    unknown: 1,
    known: 227
  });
});
