import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('token-usage', { closeMemory: true });
const { tokenCounts } = await import('#lib/server/ai/call-log.ts');
const { bucketStarts, tokenReport } = await import('#lib/server/ai/usage.ts');
const { memory } = await import('@uuli/memory');
const { GET } = await import('../src/routes/api/usage/+server.ts');

test('cache is counted once, missing is distinct from zero and invalid fields are ignored', () => {
  assert.deepEqual(
    tokenCounts({ input_tokens: 100, cached_input_tokens: 70, output_tokens: 20 }, 'codex'),
    { tokens: 120, inputTokens: 100, outputTokens: 20 }
  );
  assert.deepEqual(
    tokenCounts(
      {
        input_tokens: 30,
        cache_creation_input_tokens: 10,
        cache_read_input_tokens: 60,
        output_tokens: 20
      },
      'claude'
    ),
    { tokens: 120, inputTokens: 100, outputTokens: 20 }
  );
  assert.deepEqual(
    tokenCounts({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }, 'grok'),
    { tokens: 5, inputTokens: 3, outputTokens: 2 }
  );
  assert.deepEqual(tokenCounts({ output_tokens: 0 }, 'claude'), { tokens: 0, outputTokens: 0 });
  assert.deepEqual(tokenCounts({ total_tokens: 40 }, 'grok'), { tokens: 40 });
  for (const usage of [
    null,
    {},
    'missing',
    { input_tokens: -2, output_tokens: 1.2 },
    { input_tokens: Infinity, output_tokens: '4' }
  ])
    assert.deepEqual(tokenCounts(usage, 'claude'), { tokens: null });
});

test('provider cache fields count once regardless of whether total includes them', () => {
  const inclusive = {
    tokens: 120,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 60,
    cacheWriteTokens: 10
  };
  for (const total_tokens of [50, 120]) {
    const common = { input_tokens: 30, output_tokens: 20, total_tokens };
    assert.deepEqual(
      tokenCounts({ ...common, cache_read_tokens: 60, cache_write_tokens: 10 }, 'agy', true),
      inclusive
    );
    for (const cli of ['agy', 'claude'] as const)
      assert.deepEqual(
        tokenCounts(
          { ...common, cache_read_input_tokens: 60, cache_creation_input_tokens: 10 },
          cli,
          true
        ),
        inclusive
      );
  }
  assert.deepEqual(
    tokenCounts({ input_tokens: 100, output_tokens: 20, cached_input_tokens: 60 }, 'codex', true),
    { tokens: 120, inputTokens: 100, outputTokens: 20, cacheReadTokens: 60 }
  );
});

test('24 hourly intervals and local calendar days including today, including clock changes', () => {
  for (const now of [new Date(2026, 2, 9, 11, 23), new Date(2026, 10, 2, 11, 23)]) {
    const hours = bucketStarts('24h', now);
    assert.equal(hours.length, 24);
    assert.equal(hours[0], +now - 86400000);
    for (const n of [7, 30] as const) {
      const starts = bucketStarts(n === 7 ? '7d' : '30d', now);
      assert.equal(starts.length, n);
      starts.forEach((s, i) =>
        assert.equal(s, +new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1 - n + i))
      );
    }
  }
});

test('whole ledger, provider filters, top five, partial counts, boundaries and no profile data', async () => {
  const mem = await memory();
  const now = new Date();
  const hour = 3600000;
  async function write(
    purpose: string,
    to: string,
    age: number,
    tokens: number | null,
    input?: number,
    output?: number,
    ok: boolean | null = true
  ) {
    const id = await mem.startEgress({
      to,
      purpose,
      profile: 'private-path',
      tools: false,
      bytes: 3,
      withheld: [],
      pieces: null,
      model: 'test-model'
    });
    await mem.db.query('update egress set at=$2 where id=$1', [
      id,
      new Date(+now - age).toISOString()
    ]);
    if (ok !== null)
      await mem.finishEgress(id, { ok, tokens, inputTokens: input, outputTokens: output, ms: 1 });
  }
  await write('chat', 'claude', 24 * hour, 100, 80, 20);
  await write('chat', 'codex', 24 * hour + 1, 900);
  await write('sort', 'codex', 2 * hour, null, undefined, undefined, false);
  await write('read', 'claude', hour, 200);
  await write('sort', 'codex', 2 * hour, 25, 10, 15, false);
  await write('chat', 'grok', 2 * hour, null);
  await write('live:read_file', 'claude', 0, 2000);
  await write('provider-login', 'codex', 0, null);
  await write('chat', 'other', 0, 300);
  await write('chat', 'codex', 0, null, undefined, undefined, null);
  await write('chat', 'codex', -1, 30);
  for (let i = 0; i < 55; i++) await write('make', 'codex', i, 1, 1, 0);
  const report = await tokenReport('24h', now);
  const [view] = report.views;
  assert.equal(view.totals.tokens, 380);
  assert.equal(view.totals.unsplit, 200);
  assert.equal(view.totals.reported, 58);
  assert.equal(view.totals.requests, 60);
  assert.equal(view.totals.failedWithoutCount, 1);
  const sorting = view.features.find((f) => f.name === 'Sorting messages')!;
  assert.deepEqual(
    [sorting.requests, sorting.reported, sorting.failedWithoutCount, sorting.tokens],
    [2, 1, 1, 25]
  );
  assert.equal(view.buckets.at(-2)?.failedWithoutCount, 1);
  assert.equal(report.views.find((v) => v.name === 'Grok Build')?.totals.failedWithoutCount, 0);
  assert.equal(view.totals.input, 145);
  assert.equal(view.totals.output, 35);
  assert.equal(view.buckets[0].tokens, 100);
  assert.equal(view.buckets.at(-1)?.tokens, 255);
  assert.deepEqual(
    view.largest.map((r) => r.tokens),
    [200, 100, 25, 1, 1]
  );
  assert.deepEqual(
    view.features.map((r) => r.tokens),
    [200, 100, 55, 25]
  );
  assert.deepEqual(
    report.views.map((r) => r.totals.tokens),
    [380, 300, 80, 0, 0, 0, 0, 0]
  );
  assert.equal(JSON.stringify(report).includes('private-path'), false);
  assert.equal((await tokenReport('7d', now)).views[0].totals.tokens, 1280);
  await write('chat', 'lmstudio', hour, 12, 8, 4);
  const local = await tokenReport('24h', now);
  assert.equal(local.views[0].totals.tokens, 392);
  assert.equal(local.views.find((v) => v.name === 'LM Studio')?.totals.tokens, 12);
  assert.equal(local.views.find((v) => v.name === 'Ollama')?.totals.tokens, 0);
  await write('chat', 'acp', hour, 8, 6, 2);
  const withAcp = await tokenReport('24h', now);
  assert.equal(withAcp.views[0].totals.tokens, 400);
  assert.equal(withAcp.views.find((v) => v.name === 'Unknown ACP agent')?.totals.tokens, 8);
  assert.equal(JSON.stringify(withAcp).includes('private-path'), false);
  const response = await GET({
    url: new URL('http://localhost/api/usage?period=30d')
  } as Parameters<typeof GET>[0]);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).views[0].buckets.length, 30);
  await assert.rejects(
    () =>
      GET({ url: new URL('http://localhost/api/usage?period=12y') } as Parameters<typeof GET>[0]),
    { status: 400 }
  );
});
