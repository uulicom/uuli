import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('diagnostic-ai', { scan: true, closeMemory: true });
const { fakeCli, sealedAsk, claudeStream } = await import('./fake-cli.ts');
const { memory } = await import('@uuli/memory');
const { withHistory, trace, record } = await import('#lib/server/diagnostics.ts');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { cliVersion, packageVersion, useCliRunner } = await import('#lib/server/ai/run.ts');
const { callAi } = await import('#lib/server/ai/call.ts');
const { openTurn } = await import('#lib/server/live/turn.ts');
const { handleLocalMcp } = await import('#lib/server/live/server.ts');
const { openGate } = await import('#lib/server/gate/index.ts');
const { recorded } = await import('#lib/server/ai/ledger.ts');

const secret = 'made-up-canary@example.invalid';
const agent = { cli: 'claude' as const };
const access = {
  agent,
  aiReadsText: true,
  liveReads: true,
  agentOwnSetup: true,
  sources: {},
  folders: []
};
const mem = await memory();
await mem.setSetting('access', access);

test('a tool on another request resumes the AI call without its bearer token, path or content', async (t) => {
  const dir = join(root, 'traces');
  const db = openHistory(dir);
  t.after(() => {
    useCliRunner(null);
    db.close();
  });
  const live = openTurn({ agent, access, firstLine: 1, now: new Date() })!;
  writeFileSync(join(root, 'home', secret + '.md'), secret);
  let response: Response | undefined;
  useCliRunner(
    fakeCli(async () => {
      response = await trace(() =>
        handleLocalMcp(
          new Request('http://127.0.0.1/mcp/local', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              authorization: 'Bearer ' + live.token,
              'mcp-protocol-version': '2025-06-18'
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: 'read_file', arguments: { path: '~/' + secret + '.md' } }
            })
          })
        )
      );
      return {
        stream: [
          { type: 'system', subtype: 'api_retry', error: secret, error_status: secret },
          {
            type: 'system',
            subtype: 'api_retry',
            error: 'authentication_failed',
            error_status: 401
          },
          ...claudeStream({
            text: secret,
            tools: [
              { name: 'mcp__' + secret + '__' + secret, input: { text: secret }, result: secret }
            ]
          })
        ],
        usage: { input_tokens: 3, output_tokens: 7, cache_read_input_tokens: 2 }
      };
    }).runner
  );
  const out = await withHistory(db, () =>
    trace(async () =>
      callAi({
        ...(await sealedAsk('chat', secret, secret)),
        agent,
        model: secret,
        live,
        ms: 5000,
        onLine: () => {}
      })
    )
  );
  assert.ok(out.ok);
  assert.equal(response?.status, 200);
  const rows = db.read(0);
  const get = (event: string) => {
    const row = rows.find((r) => r.event === event);
    assert.ok(row, event);
    return row;
  };
  const ai = get('ai.started');
  assert.equal(get('ai.ended').span, ai.span);
  assert.equal(get('cli.ended').parent, ai.span);
  assert.equal(get('mcp.live').parent, ai.span);
  assert.equal(new Set(rows.map((r) => r.request)).size, 1);
  assert.partialDeepStrictEqual(ai.data, { model: 'other', purpose: 'chat', provider: 'claude' });
  assert.partialDeepStrictEqual(get('mcp.live').data, { tool: 'read_file', reason: 'read' });
  assert.partialDeepStrictEqual(get('ai.ended').data, {
    tokens: 12,
    inputTokens: 5,
    outputTokens: 7,
    reason: 'ok',
    toolCalls: 1,
    toolsDone: 1,
    liveCalls: 1
  });
  assert.partialDeepStrictEqual(get('provider.retries').data, {
    retries: 2,
    lastRetryReason: 'authentication_failed',
    lastRetryStatus: 401
  });
  for (const canary of [secret, live.token, root, out.ledgerId])
    assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(canary));
});

test('exit, sign-in, cooldown, timeout and recovery keep reasons and timings only', async (t) => {
  const dir = join(root, 'errors');
  const db = openHistory(dir);
  t.after(() => {
    useCliRunner(null);
    db.close();
  });
  const request = {
    ...(await sealedAsk('panel', secret, secret)),
    agent,
    model: 'sonnet',
    ms: 5000
  };
  await withHistory(db, async () => {
    useCliRunner(async () => ({
      code: 1,
      stdout: '',
      stderr: 'authentication failed ' + secret,
      timedOut: false
    }));
    await callAi(request);
    useCliRunner(fakeCli(() => ({ timedOut: true })).runner);
    await callAi(request);
    useCliRunner(fakeCli(() => ({ text: secret })).runner);
    await callAi(request);
    useCliRunner(async () => {
      throw Object.assign(Error(secret), { code: 'EACCES' });
    });
    await callAi(request);
    for (const [exit, to] of [
      ['provider-login', 'login:claude'],
      ['provider-models', 'claude'],
      ['mcp:my_day', 'mcp']
    ] as const) {
      const gate = await openGate(exit);
      await recorded(
        { gate, to, profile: secret, model: null, tools: false, bytes: 0, pieces: 0 },
        async () => ({ ok: true, tokens: null })
      );
    }
  });
  const rows = db.read(0);
  const data = (event: string) => rows.filter((r) => r.event === event).map((r) => r.data);
  assert.partialDeepStrictEqual(data('ai.started')[0], { model: 'sonnet' });
  assert.partialDeepStrictEqual(data('provider.health'), [
    { reason: 'sign-in', failures: 1, retryInMs: 300000 },
    { reason: 'sign-in', failures: 2, retryInMs: 600000 },
    { reason: 'recovered' }
  ]);
  assert.partialDeepStrictEqual(data('cli.ended'), [
    { code: 1, reason: 'exit' },
    { reason: 'timeout' },
    { reason: 'ok' },
    { reason: 'permission' }
  ]);
  assert.partialDeepStrictEqual(data('ai.ended'), [
    { reason: 'sign-in' },
    { reason: 'timeout' },
    { reason: 'ok' },
    { reason: 'failed' }
  ]);
  assert.partialDeepStrictEqual(data('provider.action')[1], {
    operation: 'models',
    provider: 'claude',
    reason: 'ok'
  });
  assert.partialDeepStrictEqual(data('provider.action')[0], {
    operation: 'login',
    provider: 'claude',
    reason: 'ok'
  });
  assert.partialDeepStrictEqual(data('mcp.answer')[0], { tool: 'my_day', reason: 'ok' });
  assert.ok(rows.some((r) => r.reference));
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
});

test('version banners, model names, and MCP names are closed sets at the storage boundary', () => {
  assert.equal(cliVersion('codex-cli 1.24.6\n'), '1.24.6');
  assert.equal(cliVersion('2.8.1 (Claude Code)'), '2.8.1');
  assert.equal(cliVersion('grok 1.0.77 (build)'), '1.0.77');
  assert.equal(cliVersion('grok 1.0.77 (50ca579fa996) [stable]'), '1.0.77');
  assert.equal(cliVersion('grok 1.0.77 (50ca579fa996)'), '1.0.77');
  assert.equal(cliVersion('grok 1.0.92 (b06756fd6256)'), '1.0.92');
  assert.equal(cliVersion('grok 1.0.116 (d45bc0d81417)'), '1.0.116');
  assert.equal(cliVersion('grok 2.0.31 (6601fc1d2a9d, public 1.0.122) [unified]\n'), '2.0.31');
  for (const banner of [
    secret,
    secret + ' 1.2.3',
    '1.2.3\n' + secret,
    '123456.7.8',
    'grok 2.0.31 (' + secret + ') [unified]',
    'grok 2.0.31 (6601fc1d2a9d, public 1.0.122) [unified]\n' + secret
  ])
    assert.equal(cliVersion(banner), null);
  const db = openHistory(join(root, 'closed'));
  withHistory(db, () => {
    record('cli.version', { provider: 'codex', version: secret });
    // @ts-expect-error arbitrary tool
    record('mcp.answer', { tool: secret, ms: 10, reason: 'ok' });
    record('ai.started', {
      provider: 'claude',
      purpose: 'chat',
      // @ts-expect-error unrecognized model
      model: secret,
      timeoutMs: 1,
      structured: false,
      pictures: 0
    });
  });
  assert.deepEqual(db.read(0), []);
  db.close();
});

test('npm version checks require the exact provider package, entry and numeric version', async () => {
  const dir = join(root, 'npm', 'node_modules', '@openai', 'codex');
  mkdirSync(join(dir, 'bin'), { recursive: true });
  const file = join(dir, 'bin', 'codex.js');
  writeFileSync(file, secret);
  const pkg = { name: '@openai/codex', version: '0.177.4', bin: { codex: 'bin/codex.js' } };
  const write = (value: unknown) => writeFileSync(join(dir, 'package.json'), JSON.stringify(value));
  write(pkg);
  assert.equal(await packageVersion('codex', file), '0.177.4');
  assert.equal(await packageVersion('claude', file), null);
  for (const change of [
    { name: secret },
    { version: '1.2.3 ' + secret },
    { bin: { codex: secret } },
    { version: [1, 2, 3] }
  ]) {
    write({ ...pkg, ...change });
    assert.equal(await packageVersion('codex', file), null);
  }
});

test('a foreground CLI timeout preserves provider health and only records timing categories', async (t) => {
  const db = openHistory(join(root, 'idle'));
  const { providerHealth } = await import('#lib/server/ai/health.ts');
  const agent = { cli: 'codex' as const };
  t.after(() => {
    useCliRunner(null);
    db.close();
  });
  const request = {
    ...(await sealedAsk('chat', secret, secret)),
    agent,
    ms: 150000,
    permit: { scope: 'chat:demo', chat: 'demo', where: 'A chat' }
  };
  await mem.setSetting('access', { ...access, agent });
  t.after(async () => {
    await mem.setSetting('access', access);
  });
  const previous = providerHealth(agent);
  useCliRunner(async (run) => {
    if (!run.driver) return { code: 0, timedOut: false, stdout: '', stderr: '' };
    assert.ok(run.turnTime);
    run.onLine?.(
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: secret } })
    );
    return { timedOut: true, code: null, stdout: '', stderr: '' };
  });
  await withHistory(db, async () => {
    const result = await callAi(request);
    assert.ok(!result.ok && result.why === 'timeout');
  });
  assert.equal(providerHealth(agent), previous);
  const rows = db.read(0);
  assert.ok(
    rows.some(
      (r) => r.event === 'cli.ended' && 'lastActivity' in r.data && r.data.lastActivity === 'output'
    )
  );
  assert.ok(!rows.some((r) => r.event === 'provider.health'));
  assert.ok(!JSON.stringify(rows).includes(secret));
});

test('cli.ended records stdout size and closed JSON format without retaining stdout content', async (t) => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'stdout-shape');
  const db = openHistory(dir);
  const agent = { cli: 'claude' as const, profileDir: 'fictional-stdout' };
  const { trackRequest } = await import('#lib/server/ai/health.ts');
  t.after(() => {
    useCliRunner(null);
    trackRequest(agent)({ ok: true });
    db.close();
  });
  const cases = [
    { stdout: '', expected: 'empty' },
    { stdout: JSON.stringify({ type: 'result', result: secret }), expected: 'object' },
    { stdout: JSON.stringify([{ type: 'result', result: secret }]), expected: 'array' },
    {
      stdout: `banner ${secret}\n${JSON.stringify({ type: 'result', result: secret })}\n`,
      expected: 'lines'
    },
    { stdout: `plain failure ${secret}`, expected: 'invalid' }
  ] as const;
  await withHistory(db, async () => {
    for (const c of cases) {
      useCliRunner(async () => ({ code: 0, stdout: c.stdout, stderr: '', timedOut: false }));
      await callAi({ ...(await sealedAsk('sort', 's', 'p')), agent, ms: 5000 });
    }
  });
  const cliRows = db.read(0).filter((r) => r.event === 'cli.ended');
  assert.equal(cliRows.length, cases.length);
  for (let i = 0; i < cases.length; i++) {
    assert.partialDeepStrictEqual(cliRows[i].data, {
      stdoutBytes: Buffer.byteLength(cases[i].stdout, 'utf8'),
      stdoutJson: cases[i].expected
    });
  }
  const report = await bundle(db, { action: 'export', range: 'day' });
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(secret));
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(secret));
});
