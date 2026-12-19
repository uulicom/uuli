import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('token-metrics');
const { metricsEnabled, observeTokens, splitUsage, catalogSize } =
  await import('#lib/server/ai/token-metrics.ts');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { trace, withHistory } = await import('#lib/server/diagnostics.ts');
const { aiEvents } = await import('#lib/server/diagnostic-ai.ts');

test('metrics require Dev, diagnostics and explicit opt in', () => {
  const env = {
    UULI_APP: '1',
    VITE_UULI_DESKTOP_DEV: 'daily',
    UULI_DIAGNOSTICS: '1',
    UULI_TOKEN_METRICS: '1'
  };
  assert.ok(metricsEnabled(env));
  for (const key of Object.keys(env)) assert.equal(metricsEnabled({ ...env, [key]: '0' }), false);
});
test('cache splits preserve unknowns and provider semantics', () => {
  assert.deepEqual(
    splitUsage('codex-app', { inputTokens: 90, cachedInputTokens: 60, outputTokens: 3 }),
    { input: 90, uncached: 30, read: 60, write: null, output: 3 }
  );
  assert.deepEqual(
    splitUsage('claude-sdk', {
      input_tokens: 30,
      cache_read_input_tokens: 50,
      cache_creation_input_tokens: 10,
      output_tokens: 0
    }),
    { input: 90, uncached: 30, read: 50, write: 10, output: 0 }
  );
  assert.equal(splitUsage('claude-sdk', { input_tokens: 1 }).input, null);
  assert.equal(splitUsage('codex-app', { inputTokens: 1, cachedInputTokens: 2 }).uncached, null);
  for (const n of [-1, Infinity, 1.2, '5', 2 ** 32])
    assert.equal(splitUsage('codex-app', { inputTokens: n }).input, null);
});
test('repeated usage, updates and partial attempts stay separate without content or identifiers', (t) => {
  const db = openHistory(join(root, 'counts'));
  t.after(() => db.close());
  const secret = 'private-canary';
  withHistory(db, () =>
    trace(() => {
      const a = observeTokens('codex-app');
      const first = { inputTokens: 21, cachedInputTokens: 0, outputTokens: 3, secret };
      a({ last: first, total: first });
      a({ last: first, total: first });
      a({ last: first, total: { inputTokens: 42, outputTokens: 6 } });
      const b = observeTokens('claude-sdk');
      for (const n of [1, 2])
        b({
          type: 'assistant',
          message: { id: secret, content: secret, usage: { input_tokens: n } }
        });
      b({ type: 'result', usage: { input_tokens: 2 } });
    })
  );
  const rows = db.read(0).filter((r) => r.event === 'ai.tokenUsage');
  assert.equal(rows.length, 7);
  assert.equal(new Set(rows.map((r) => r.request)).size, 1);
  assert.ok(!JSON.stringify(rows).includes(secret));
  assert.deepEqual(
    rows.map((r) => (r.data as { ordinal: number }).ordinal).sort(),
    [0, 1, 1, 1, 1, 2, 2]
  );
  assert.ok(!aiEvents['ai.tokenUsage'].safeParse({ ...rows[0].data, content: secret }).success);
});
test('matched inert inventories measure UTF-8 payload only', () => {
  const tools = Array.from({ length: 50 }, (_, i) => ({
    name: 'fixture_' + i,
    description: 'Inert café fixture',
    inputSchema: { type: 'object', properties: {} }
  }));
  for (const size of [2, 50]) {
    const list = tools.slice(0, size);
    assert.deepEqual(catalogSize(list), {
      definitions: size,
      bytes: Buffer.byteLength(JSON.stringify(list))
    });
  }
  assert.equal(catalogSize(undefined), null);
});

test('listing the local catalog preserves the response and only records counts when enabled', async (t) => {
  const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
  const { handleLocalMcp } = await import('#lib/server/live/server.ts');
  const agent = { cli: 'claude' as const };
  const access = { agent, aiReadsText: true, liveReads: true, sources: {}, folders: [] };
  const turn = openTurn({ agent, access, firstLine: 1, now: new Date() })!;
  const db = openHistory(join(root, 'inventory'));
  const env = { ...process.env };
  t.after(() => {
    closeTurn(turn);
    db.close();
    process.env = env;
  });
  process.env = {
    ...env,
    UULI_APP: '1',
    VITE_UULI_DESKTOP_DEV: 'daily',
    UULI_DIAGNOSTICS: '1',
    UULI_TOKEN_METRICS: '0'
  };
  async function list() {
    const res = await withHistory(db, () =>
      handleLocalMcp(
        new Request('http://127.0.0.1/mcp/local?scope=lookups', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: 'Bearer ' + turn.token,
            'mcp-protocol-version': '2025-06-18'
          },
          body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1, params: {} })
        })
      )
    );
    assert.equal(res.status, 200);
    return (await res.json()).result.tools;
  }
  const initial = await list();
  assert.ok(initial.length);
  const rows = () => db.read(0).filter((r) => r.event === 'ai.toolCatalog');
  assert.equal(rows().length, 0);
  process.env.UULI_TOKEN_METRICS = '1';
  assert.deepEqual(await list(), initial);
  assert.equal(rows().length, 1);
  assert.partialDeepStrictEqual(rows()[0].data, { ...catalogSize(initial), group: 'lookups' });
  assert.ok(!JSON.stringify(rows()).includes(initial[0].name));
});
