import assert from 'node:assert/strict';
import { test } from 'node:test';
import { usageFor } from '../src/lib/chats/turn-trace-view.ts';
import type { TracedCall } from '../src/lib/chats/turn-trace.ts';
test('counts only top-level calls and shows gaps including interrupted requests', () => {
  const totals = usageFor([
    { kind: 'ai', tokens: 13, inputTokens: 10, outputTokens: 3 },
    { kind: 'model', tokens: 13 },
    { kind: 'local', tokens: null },
    { kind: 'ai', tokens: null },
    { kind: 'ai', tokens: 7, inputTokens: 7, outputTokens: 0 }
  ] as TracedCall[]);
  assert.deepEqual(totals, {
    count: 3,
    total: { value: 20, known: 2 },
    input: { value: 17, known: 2 },
    output: { value: 3, known: 2 }
  });
  assert.equal(usageFor([]).total.value, null);
});
