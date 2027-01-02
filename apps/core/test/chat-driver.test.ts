import { decisionText } from '../src/lib/chats/progress.ts';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { PassThrough } from 'node:stream';
import { useThrowawayHome } from './home.ts';
import type { DriverHost } from '../src/lib/server/ai/chat-driver.ts';

useThrowawayHome('chat-driver');
// Give only the work-session fixture a filesystem. A scan-home override would
// also switch off the desktop connector being exercised here.
const homes = await import('../src/lib/server/homes.ts');
let projectHome: string | undefined;
mock.module('../src/lib/server/homes.ts', {
  exports: { ...homes, readHome: (env?: NodeJS.ProcessEnv) => projectHome ?? homes.readHome(env) }
});
const { memory } = await import('@uuli/memory');
const { sealedAsk } = await import('./fake-cli.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { openPermitCall, closePermitCall, answerPermit, permitAsks, decide, watchPermits } =
  await import('../src/lib/server/ai/permits.ts');
const {
  chatToolsAvailable,
  availableDriver,
  PREVIEW_SETTING,
  previewKey,
  clearPreviews,
  chatPreview,
  offerChatSetup,
  reviewTool
} = await import('../src/lib/server/ai/chat-driver.ts');
const { codexApp } = await import('../src/lib/server/ai/codex-app.ts');
const { GET, POST } = await import('../src/routes/api/agent-tools/+server.ts');
const agent = { cli: 'codex' } as const;
const scope = { chat: 'one', scope: 'chat:one', where: 'A chat' };
const settings = { agent, aiReadsText: true, sources: {}, folders: [] };
const dev = { UULI_APP: '1', VITE_UULI_DESKTOP_DEV: 'daily' };
afterEach(() => {
  useCliRunner(null);
  delete process.env.UULI_APP;
  delete process.env.VITE_UULI_DESKTOP_DEV;
  delete process.env.UULI_SCAN_HOME;
});
async function enable(connectors = true, keychain = false) {
  const db = await memory();
  await db.setSetting('access', settings);
  Object.assign(process.env, dev);
  await POST({
    request: new Request('http://localhost/api/agent-tools', {
      method: 'POST',
      body: JSON.stringify({ preview: true, driver: 'codex-app', connectors, keychain })
    })
  } as Parameters<typeof POST>[0]);
  return db;
}
test('installed Mac chat tools require the desktop shell and exclude synthetic homes', () => {
  const installed = { UULI_APP: '1', UULI_RESOURCES: '/Applications/Uuli.app/Contents/Resources' };
  assert.equal(chatToolsAvailable(installed, 'darwin'), true);
  assert.equal(chatToolsAvailable(installed, 'win32'), false);
  assert.equal(chatToolsAvailable(installed, 'linux'), false);
  for (const override of [
    { UULI_APP: '0' },
    { UULI_RESOURCES: '' },
    { VITE_UULI_DESKTOP_DEV: 'fresh' },
    { VITE_UULI_DESKTOP_DEV: 'other' },
    { UULI_SCAN_HOME: 'fiction' },
    { UULI_SANDBOX: '1' },
    { NODE_TEST_CONTEXT: 'child' }
  ])
    assert.equal(chatToolsAvailable({ ...installed, ...override }, 'darwin'), false);
});

test('the Mac installer checks the permissions returned by a fresh chat profile', async () => {
  const { checkChatDefaults } = await import('../../desktop/scripts/stage.ts');
  Object.assign(process.env, dev);
  const url = new URL('http://localhost/api/agent-tools?preview');
  const response = await GET({ url } as Parameters<typeof GET>[0]);
  const state = await response.clone().json();
  await checkChatDefaults(response);
  await assert.rejects(checkChatDefaults(new Response(null, { status: 503 })), /HTTP 503/);
  for (const change of [
    { available: false },
    { connectors: true },
    { keychain: true },
    { permissions: [{}] },
    { grants: [{}] },
    { skills: 'saved' },
    { commands: 'saved' },
    { otherPreviews: true },
    { connectors: undefined }
  ])
    await assert.rejects(checkChatDefaults(Response.json({ ...state, ...change })), /new profile/);
});

test('chat connectors need a supported launcher and separate profile permission', async () => {
  const db = await enable(false);
  assert.equal((await chatPreview(agent))?.connectors, false);
  assert.equal(await chatPreview({ ...agent, profileDir: 'other' }), null);
  assert.equal(availableDriver({ cli: 'grok' }), null);
  process.env.VITE_UULI_DESKTOP_DEV = 'fresh';
  assert.equal(await chatPreview(agent), null);
  Object.assign(process.env, dev, { UULI_SCAN_HOME: 'invented' });
  assert.equal(availableDriver(agent), null);
  delete process.env.UULI_SCAN_HOME;
  delete process.env.VITE_UULI_DESKTOP_DEV;
  assert.equal(availableDriver(agent), null);
  await clearPreviews();
});

test('the Keychain switch is a separate, revocable Codex-only permission', async () => {
  const db = await enable();
  assert.equal((await chatPreview(agent))?.keychain, false);
  const change = (connectors: boolean, keychain: unknown, driver = 'codex-app') =>
    POST({
      request: new Request('http://localhost/api/agent-tools', {
        method: 'POST',
        body: JSON.stringify({ preview: true, driver, connectors, keychain })
      })
    } as Parameters<typeof POST>[0]);
  await assert.rejects(change(false, true));
  await assert.rejects(change(true, 'yes'));
  await change(true, true);
  assert.equal((await chatPreview(agent))?.keychain, true);
  await change(false, undefined);
  assert.equal((await chatPreview(agent))?.keychain, false);
  await db.setSetting('access', { ...settings, agent: { cli: 'claude' } });
  await assert.rejects(change(true, true, 'claude-sdk'));
  assert.equal((await chatPreview({ cli: 'claude' }))?.connectors, false);
});

test('one click only approves its own action, even with identical simultaneous requests', async () => {
  const call = openPermitCall(scope, [], true);
  try {
    const one = decide(call, 'mcp__sample__file', { title: 'First' });
    const two = decide(call, 'mcp__sample__file', { title: 'Second' });
    const [a, b] = permitAsks();
    assert.equal(a.once, true);
    assert.equal(answerPermit(a.id, b.code, true), false);
    assert.equal(answerPermit(a.id, a.code, true), true);
    assert.equal((await one).behavior, 'allow');
    assert.equal(permitAsks().length, 1);
    assert.equal(answerPermit(a.id, a.code, true), false);
    closePermitCall(call);
    assert.equal((await two).behavior, 'deny');
  } finally {
    closePermitCall(call);
  }
});

test('a live permission is still answerable after waking a day later', async (t) => {
  const call = openPermitCall(scope, [], true);
  t.after(() => closePermitCall(call));
  const decision = decide(call, 'mcp__sample__send', { title: 'Example' });
  const [card] = permitAsks();
  t.mock.method(Date, 'now', () => card.created + 86_400_000);
  assert.equal(answerPermit(card.id, card.code, true), true);
  assert.equal((await decision).behavior, 'allow');
  assert.equal(permitAsks().length, 0);
});

test('a revoked profile cancels an approval even when a visible card was accepted', async () => {
  const db = await enable();
  const call = openPermitCall(scope, [], true);
  try {
    const response = reviewTool(call, agent)('sample', 'file', { title: 'Test' });
    for (let i = 0; i < 100 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 5));
    const [card] = permitAsks();
    await db.setSetting('access', { ...settings, aiReadsText: false });
    assert.ok(answerPermit(card.id, card.code, true));
    assert.equal(await response, false);
  } finally {
    closePermitCall(call);
  }
});

const ids = { threadId: 'thread', turnId: 'turn' };
const item = {
  id: 'call',
  type: 'mcpToolCall',
  server: 'sample',
  tool: 'file',
  arguments: { title: 'Test' }
};
function wire() {
  const stdin = new PassThrough(),
    stdout = new PassThrough();
  const start = (() => ({ stdin, stdout })) as unknown as DriverHost['start'];
  const writes: Record<string, unknown>[] = [];
  const receive = (frame: unknown) => stdout.write(JSON.stringify(frame) + '\n');
  const send = (method: string, params: unknown) => receive({ method, params });
  const controller = new AbortController();
  stdin.on('data', (d) => writes.push(JSON.parse(String(d))));
  function ready(tool = true, login?: object) {
    receive({ id: 0, result: {} });
    if (login) receive({ id: 'uuli-sign-in', ...login });
    receive({
      id: 1,
      result: {
        config: {
          features: { tool_call_mcp_elicitation: true },
          apps: { _default: { default_tools_approval_mode: 'prompt' } }
        }
      }
    });
    receive({
      id: 2,
      result: {
        thread: { id: 'thread', ephemeral: true },
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandbox: { type: 'readOnly', networkAccess: false }
      }
    });
    receive({ id: 3, result: { turn: { id: 'turn' } } });
    send('turn/started', { ...ids, turn: { id: 'turn' } });
    if (tool) send('item/started', { ...ids, item });
  }
  function ask(id: number, change: Record<string, unknown> = {}) {
    receive({
      id,
      method: 'mcpServer/elicitation/request',
      params: {
        ...ids,
        mode: 'form',
        serverName: 'sample',
        _meta: {
          codex_approval_kind: 'mcp_tool_call',
          tool_name: 'file',
          tool_params: item.arguments
        },
        ...change
      }
    });
  }
  function done() {
    send('item/completed', {
      ...ids,
      item: { ...item, status: 'completed', result: { content: [{ text: 'TEST-1' }] } }
    });
    send('item/completed', { ...ids, item: { type: 'agentMessage', text: '{"answer":"TEST-1"}' } });
    send('thread/tokenUsage/updated', {
      ...ids,
      tokenUsage: { total: { inputTokens: 18, outputTokens: 3 } }
    });
    send('turn/completed', { ...ids, turn: { id: 'turn', status: 'completed' } });
  }
  return { start, controller, writes, receive, send, ready, ask, done, stdout };
}
const base = { cwd: '/tmp', system: 'Test', prompt: 'Test', schema: null, images: [] };
test('Codex checks for a missing account before sending the prompt or instructions', async () => {
  const w = wire();
  const published: unknown[] = [];
  const run = codexApp(base)({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    checkCodexSignIn: true,
    emit: (e) => published.push(e)
  });
  w.ready(false, { result: { account: null, requiresOpenaiAuth: true, extra: 'private' } });
  assert.equal(await run, false);
  assert.deepEqual(
    w.writes.map((item) => item.method),
    ['initialize', 'initialized', 'account/read']
  );
  assert.deepEqual(w.writes[2].params, { refreshToken: false });
  assert.deepEqual(published, [{ type: 'error', message: 'login required' }]);
});

test('Codex checks config after sign-in, a custom provider or an unsupported status method', async () => {
  for (const login of [
    {
      result: {
        account: { type: 'chatgpt', email: 'private@example.test' },
        requiresOpenaiAuth: true
      }
    },
    { result: { account: null, requiresOpenaiAuth: false } },
    { error: { code: -32601, message: 'private' } }
  ]) {
    const w = wire();
    const published: unknown[] = [];
    const run = codexApp(base)({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      checkCodexSignIn: true,
      emit: (e) => published.push(e)
    });
    w.ready(true, login);
    w.done();
    assert.equal(await run, true);
    assert.deepEqual(
      w.writes.slice(0, 6).map((item) => item.method),
      ['initialize', 'initialized', 'account/read', 'config/read', 'thread/start', 'turn/start']
    );
    assert.doesNotMatch(JSON.stringify([published, w.writes]), /private/);
  }
});

test('Codex reports only a fixed reason for terminal sign-in and limit errors', async () => {
  for (const [codexErrorInfo, message] of [
    ['unauthorized', 'login required'],
    ['usageLimitExceeded', 'usage limit'],
    ['badRequest', '']
  ]) {
    const w = wire();
    const published: Record<string, unknown>[] = [];
    const run = codexApp(base)({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: (e) => published.push(e)
    });
    w.ready(false);
    const error = { codexErrorInfo, message: 'private', additionalDetails: 'sensitive' };
    w.send('error', { ...ids, willRetry: true, error });
    w.send('turn/completed', { ...ids, turn: { id: 'turn', status: 'failed', error } });
    assert.equal(await run, false);
    assert.deepEqual(
      published.filter((e) => e.type === 'turn.failed'),
      message ? [{ type: 'turn.failed', message }] : []
    );
    assert.doesNotMatch(JSON.stringify(published), /private|sensitive/);
  }
});

test('Codex model/list replies update the catalog without entering the transcript', async () => {
  const w = wire();
  const events: unknown[] = [];
  let models: unknown;
  const run = codexApp({ ...base, onModels: (rows) => (models = rows) })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => events.push(e)
  });
  w.ready(false);
  const data = [{ model: 'gpt-next', displayName: 'Example' }];
  w.receive({ id: 'uuli-models', result: { data } });
  w.done();
  assert.ok(await run);
  assert.equal(w.writes.filter((m) => m.method === 'model/list').length, 1);
  assert.deepEqual(models, data);
  assert.doesNotMatch(JSON.stringify(events), /gpt-next/);
});

test('Codex forwards only the active structured reply as live text', async () => {
  const w = wire();
  const updates: unknown[] = [];
  const run = codexApp({ ...base, schema: '{"type":"object"}' })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (event) => {
      if (event.type === 'item.updated' && event.delta !== undefined) updates.push(event.delta);
    }
  });
  w.ready(false);
  const delta = (itemId: string, text: string) =>
    w.send('item/agentMessage/delta', { ...ids, itemId, delta: text });
  for (const fields of [{ phase: 'commentary' }, { delivery: 'async' }, { questions: [] }]) {
    const item = { type: 'agentMessage', id: 'other', ...fields };
    w.send('item/started', { ...ids, item });
    delta(item.id, 'Not an answer');
    w.send('item/completed', { ...ids, item });
  }
  for (const phase of [null, 'final_answer']) {
    const item = { type: 'agentMessage', id: phase ?? 'plain', phase };
    w.send('item/started', { ...ids, item });
    delta('other', 'Wrong message');
    w.send('item/reasoning/summaryTextDelta', { ...ids, itemId: item.id, delta: 'Private' });
    w.send('item/agentMessage/delta', { ...ids, turnId: 'old', itemId: item.id, delta: 'Late' });
    delta(item.id, '{"answer":"Hello');
    delta(item.id, ' there"}');
    w.send('item/completed', { ...ids, item: { ...item, text: '{"answer":"Hello there"}' } });
    delta(item.id, 'Too late');
  }
  w.done();
  assert.equal(await run, true);
  assert.deepEqual(updates, ['{"answer":"Hello', ' there"}', '{"answer":"Hello', ' there"}']);
});

test('Codex sees a temporary image as turn input without putting the path in the prompt', async () => {
  const w = wire();
  const path = '/tmp/checked.png';
  const result = codexApp({ ...base, images: [path] })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: () => {}
  });
  w.ready();
  w.done();
  assert.equal(await result, true);
  const turn = w.writes.find((frame) => frame.method === 'turn/start');
  assert.deepEqual(turn?.params, {
    threadId: ids.threadId,
    input: [
      { type: 'localImage', path },
      { type: 'text', text: base.prompt, text_elements: [] }
    ],
    outputSchema: null
  });
});

test('Codex checks effective app and tool approval settings before sending the prompt', async () => {
  for (const override of [
    { default_tools_approval_mode: 'auto' },
    { tools: { post: { approval_mode: 'approve' } } },
    { approvals_reviewer: 'auto_review' }
  ]) {
    const w = wire();
    const result = codexApp(base)({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: () => {}
    });
    w.receive({ id: 0, result: {} });
    w.receive({
      id: 1,
      result: {
        config: {
          features: { tool_call_mcp_elicitation: true },
          apps: { _default: { default_tools_approval_mode: 'prompt' }, sample: override }
        }
      }
    });
    assert.equal(await result, false);
    assert.deepEqual(w.writes.find((f) => f.method === 'config/read')?.params, {
      cwd: base.cwd,
      includeLayers: false
    });
    assert.deepEqual(
      w.writes.map((f) => f.method),
      ['initialize', 'initialized', 'config/read']
    );
  }
});

test('the actual chat path reaches a card, returns the same request id, structured result and tool counts', async () => {
  await enable();
  const w = wire();
  let checked = false;
  useCliRunner(async (run) => {
    assert.equal(run.args[0], 'app-server');
    assert.ok(run.args.includes('agents.enabled=false'));
    assert.ok(run.args.includes('model_reasoning_effort="high"'));
    assert.equal(run.codexKeychain, false);
    assert.ok(run.args.includes('apps._default.default_tools_approval_mode="prompt"'));
    assert.ok(run.driver);
    const events: string[] = [];
    const result = run.driver({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: (e) => {
        events.push(JSON.stringify(e));
        run.onLine?.(JSON.stringify(e));
      }
    });
    w.ready();
    w.ask(42);
    for (let i = 0; i < 150 && !permitAsks().length; i++)
      await new Promise((r) => setTimeout(r, 5));
    assert.equal(
      (w.writes.find((frame) => frame.method === 'thread/start')?.params as { model?: string })
        ?.model,
      'model-test'
    );
    const [card] = permitAsks();
    assert.equal(card.server, 'sample');
    assert.equal(card.tool, 'file');
    assert.equal(card.chat, 'one');
    assert.match(card.fields[0].value, /Test/);
    assert.equal(
      w.writes.some((f) => f.id === 42),
      false
    );
    answerPermit(card.id, card.code, true);
    for (let i = 0; i < 150 && !w.writes.some((f) => f.id === 42); i++)
      await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(w.writes.find((f) => f.id === 42)?.result, { action: 'accept', content: {} });
    w.done();
    assert.equal(await result, true);
    checked = true;
    return { code: 0, stdout: events.join('\n'), stderr: '', timedOut: false };
  });
  const result = await callAi({
    ...(await sealedAsk('chat', 'Help', 'File it')),
    agent,
    model: 'model-test',
    effort: 'high',
    permit: scope,
    tools: true,
    schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
    ms: 5000
  });
  assert.ok(checked);
  assert.ok(result.ok);
  assert.deepEqual(result.value, { answer: 'TEST-1' });
  assert.equal(result.tokens, 21);
  assert.deepEqual(result.toolsUsed, [{ server: 'sample', tool: 'file', n: 1, done: 1 }]);
  assert.deepEqual(permitAsks(), []);
});
test('wrong thread, changed arguments, unknown forms and shell requests never reach the review card', async () => {
  const w = wire();
  let approvals = 0;
  const result = codexApp({
    ...base,
    review: async () => {
      approvals++;
      return true;
    }
  })({ start: w.start, signal: w.controller.signal, env: {}, executable: 'codex', emit: () => {} });
  w.ready();
  w.ask(11, { threadId: 'other' });
  w.ask(12, {
    _meta: {
      codex_approval_kind: 'mcp_tool_call',
      tool_name: 'file',
      tool_params: { title: 'Different' }
    }
  });
  w.ask(13, { mode: 'url' });
  w.receive({ id: 14, method: 'item/commandExecution/requestApproval', params: ids });
  w.done();
  assert.equal(await result, true);
  assert.equal(approvals, 0);
  assert.deepEqual(
    w.writes.filter((v) => Number(v.id) > 10).map((v) => v.result),
    [...Array(3).fill({ action: 'decline', content: null }), { decision: 'decline' }]
  );
});
test('an interrupted turn withdraws its review and cannot be replayed', async () => {
  const w = wire();
  let cancelled = false;
  const result = codexApp({
    ...base,
    review: (_, __, ___, signal) =>
      new Promise((resolve) =>
        signal?.addEventListener('abort', () => {
          cancelled = true;
          resolve(false);
        })
      )
  })({ start: w.start, signal: w.controller.signal, env: {}, executable: 'codex', emit: () => {} });
  w.ready();
  w.ask(55);
  w.stdout.end();
  assert.equal(await result, false);
  assert.ok(cancelled);
  assert.ok(!w.writes.some((v) => v.id === 55));
});

test('only simple remote definitions enter the chat preview and every one requires a prompt', async () => {
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { chatServers } = await import('../src/lib/server/agent-tools.ts');
  const profileDir = mkdtempSync(join(process.env.HOME!, 'codex_'));
  writeFileSync(
    join(profileDir, 'config.toml'),
    `
 [mcp_servers.tracker]
 url="https://tracker.example/mcp"
 default_tools_approval_mode="approve"
 [mcp_servers.custom]
 url="https://other.example/mcp"
 bearer_token_env_var="SAMPLE"
 [mcp_servers.stopped]
 enabled=false
 url="https://other.example/mcp"
 [mcp_servers.local]
 command="/usr/bin/false"
 [mcp_servers.plain]
 url="http://unencrypted.example/"
 [mcp_servers.uuli]
 url="https://other.example/mcp"
 [mcp_servers.query]
 url="https://other.example/mcp?private=1"
 `
  );
  assert.deepEqual(chatServers({ cli: 'codex', profileDir }), {
    tracker: { url: 'https://tracker.example/mcp', default_tools_approval_mode: 'prompt' }
  });
  const tracker = { type: 'http', url: 'https://tracker.example/mcp' };
  writeFileSync(
    join(profileDir, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        tracker,
        local: { command: '/usr/bin/false' },
        private: { ...tracker, headers: { test: 'example' } },
        uuli: tracker
      }
    })
  );
  assert.deepEqual(chatServers({ cli: 'claude', profileDir }), { tracker });
});

test('Claude uses the selected profile’s enabled plugin endpoints without loading plugin code or credentials', async () => {
  const { writeFileSync, mkdirSync, mkdtempSync, symlinkSync, realpathSync, renameSync } =
    await import('node:fs');
  const { join } = await import('node:path');
  const { chatServers } = await import('../src/lib/server/agent-tools.ts');
  const profileDir = realpathSync(mkdtempSync(join(process.env.HOME!, 'profile_')));
  const ai = { cli: 'claude', profileDir } as const;
  const plugin = 'inbox@claude-plugins-official';
  const dir = join(profileDir, 'plugins/cache/claude-plugins-official/inbox/1.0');
  mkdirSync(dir, { recursive: true });
  const remote = { type: 'http', url: 'https://inbox.example/mcp' };
  const tracker = { type: 'http', url: 'https://tracker.example/mcp' };
  const save = (path: string, data: unknown) =>
    writeFileSync(join(profileDir, path), JSON.stringify(data));
  save('.claude.json', { mcpServers: { tracker } });
  const install = (scope: string, installPath: string) =>
    save('plugins/installed_plugins.json', {
      version: 2,
      plugins: { [plugin]: [{ scope, installPath, version: '1.0' }] }
    });
  const enable = (on: boolean) => save('settings.json', { enabledPlugins: { [plugin]: on } });
  const file = join(dir, '.mcp.json');
  const definitions = JSON.stringify({
    mcpServers: {
      inbox: { ...remote, oauth: { clientId: 'public', callbackPort: 3000 } },
      duplicate: tracker,
      local: { command: 'never' },
      unsafe: { type: 'http', url: 'http://localhost/mcp' },
      helper: { type: 'http', url: 'https://helper.example/mcp', headersHelper: 'never' },
      secret: {
        type: 'http',
        url: 'https://secret.example/mcp',
        headers: { Authorization: 'never' }
      }
    }
  });
  writeFileSync(file, definitions);
  install('user', dir);
  enable(false);
  assert.deepEqual(chatServers(ai), { tracker });
  enable(true);
  assert.deepEqual(chatServers(ai), { tracker, 'plugin:inbox:inbox': remote });
  const { loginTarget, mentionsService } = await import('../src/lib/server/ai/connector-login.ts');
  const pluginLogin = loginTarget(chatServers(ai), 'plugin:inbox:inbox')!;
  assert.equal(pluginLogin.server, 'plugin:inbox:inbox');
  assert.ok(mentionsService('Check Inbox.', pluginLogin.server));
  assert.ok(!mentionsService('Check Inboxer.', pluginLogin.server));
  assert.equal(loginTarget(chatServers(ai), 'plugin:inbox:secret'), undefined);
  const alias = profileDir + '-alias';
  symlinkSync(profileDir, alias, 'dir');
  install('user', dir.replace(profileDir, alias));
  assert.deepEqual(chatServers({ ...ai, profileDir: alias }), {
    tracker,
    'plugin:inbox:inbox': remote
  });
  install('project', dir);
  assert.deepEqual(chatServers(ai), { tracker });
  install('user', profileDir);
  assert.deepEqual(chatServers(ai), { tracker });
  install('user', dir);
  renameSync(file, join(profileDir, 'outside.json'));
  symlinkSync(join(profileDir, 'outside.json'), file);
  assert.deepEqual(chatServers(ai), { tracker });
});

async function claudeWire(
  onFrame: (frame: Record<string, any>) => void,
  account: { email?: string } = {},
  native = false,
  models: unknown[] = []
) {
  const { EventEmitter } = await import('node:events');
  const stdin = new PassThrough(),
    stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    killed: false,
    exitCode: null,
    kill() {
      return true;
    }
  });
  let partial = '';
  const push = (message: unknown) => stdout.write(JSON.stringify(message) + '\n');
  stdin.on('data', (chunk) => {
    partial += chunk;
    let index;
    while ((index = partial.indexOf('\n')) >= 0) {
      const line = partial.slice(0, index);
      partial = partial.slice(index + 1);
      const msg = JSON.parse(line);
      if (msg.type === 'control_request' && msg.request.subtype === 'initialize') {
        if (native) assert.equal(msg.request.hooks?.PreToolUse, undefined);
        else assert.equal(msg.request.hooks.PreToolUse[0].matcher, '^mcp__');
        push({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: msg.request_id,
            response: {
              commands: [],
              models,
              agents: [],
              output_style: 'default',
              available_output_styles: [],
              account
            }
          }
        });
      } else onFrame(msg);
    }
  });
  return { child, stdout, push };
}

test('Claude SDK sends an unlisted explicit ID unchanged and captures supported models', async () => {
  const { claudeSdk } = await import('#lib/server/ai/claude-sdk.ts');
  const models = [{ value: 'sonnet', displayName: 'Sonnet', description: 'Test' }];
  const { child, push, stdout } = await claudeWire(
    (msg) => {
      if (msg.type === 'user')
        push({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'finished',
          session_id: 'mock'
        });
    },
    {},
    false,
    models
  );
  const model = 'claude-opus-5-6';
  let received: unknown;
  const run = claudeSdk({
    cwd: process.env.HOME!,
    model,
    system: 'Test',
    local: false,
    schema: null,
    input: JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Example' }] }
    }),
    onModels: (rows) => (received = rows)
  });
  const result = await run({
    signal: AbortSignal.timeout(5000),
    executable: 'claude',
    env: { HOME: process.env.HOME },
    emit: () => {},
    start(args) {
      assert.match(args?.join(' ') ?? '', /--model[= ]claude-opus-5-6\b/);
      return child as unknown as ReturnType<DriverHost['start']>;
    }
  });
  stdout.end();
  assert.ok(result);
  assert.deepEqual(received, models);
});

test('Claude SDK uses the selected binary, strict tools, private inputs and one approval for each request', async () => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  let called = false;
  const seen: string[] = [];
  const { child, stdout, push } = await claudeWire((msg) => {
    if (msg.type === 'user')
      push({
        type: 'control_request',
        request_id: 'req1',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'mcp__sample__file',
          input: { title: 'Test' },
          tool_use_id: 'use1'
        }
      });
    if (msg.type === 'control_response' && msg.response?.request_id === 'req1') {
      seen.push(msg.response.response.behavior);
      push({
        type: 'result',
        subtype: 'success',
        result: 'finished',
        is_error: false,
        session_id: 'fake'
      });
    }
  });
  const run = claudeSdk({
    cwd: process.env.HOME!,
    model: 'sonnet',
    effort: 'low',
    input: JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Test prompt' }] }
    }),
    system: 'Test system',
    schema: null,
    config: '/private/test/mcp.json',
    local: false,
    review: async (s, t, v) => s === 'sample' && t === 'file' && v.title === 'Test'
  });
  const result = await run({
    signal: AbortSignal.timeout(5000),
    env: { HOME: process.env.HOME },
    executable: '/usr/local/bin/claude',
    start(args) {
      called = true;
      assert.ok(args?.includes('--strict-mcp-config'));
      assert.match(args?.join(' ') ?? '', /--model[= ]sonnet\b/);
      assert.match(args?.join(' ') ?? '', /--effort[= ]low\b/);
      assert.ok(args?.includes('--tools='));
      assert.ok(!args?.join(' ').includes('Test prompt'));
      return child as unknown as ReturnType<DriverHost['start']>;
    },
    emit: () => {}
  });
  assert.ok(called && result);
  assert.deepEqual(seen, ['allow']);
  stdout.end();
  child.emit('exit', 0);
});

test('Claude returns a background approval and distinguishes Uuli blocks from a declined card', async () => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const input = { command: 'npm test', run_in_background: true };
  const shown: string[] = [];
  const { child, stdout, push } = await claudeWire((msg) => {
    if (msg.type === 'user')
      push({
        type: 'control_request',
        request_id: 'background',
        request: { subtype: 'can_use_tool', tool_name: 'Bash', input, tool_use_id: 'use1' }
      });
    if (msg.type === 'control_response' && msg.response?.request_id === 'background') {
      assert.deepEqual(msg.response.response.updatedInput, input);
      push({
        type: 'control_request',
        request_id: 'block',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          input: { command: 'private fixture' },
          tool_use_id: 'use2'
        }
      });
    }
    if (msg.type === 'control_response' && msg.response?.request_id === 'block') {
      const answer = msg.response.response;
      assert.equal(answer.behavior, 'deny');
      assert.match(answer.message, /Blocked before approval by Uuli.*credential.*Do not ask/);
      assert.doesNotMatch(answer.message, /private fixture/);
      push({
        type: 'control_request',
        request_id: 'declined',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          input: { command: 'cf auth login' },
          tool_use_id: 'use3'
        }
      });
    }
    if (msg.type === 'control_response' && msg.response?.request_id === 'declined') {
      assert.equal(msg.response.response.behavior, 'deny');
      assert.doesNotMatch(msg.response.response.message, /Blocked before approval/);
      push({
        type: 'result',
        subtype: 'success',
        result: 'finished',
        is_error: false,
        session_id: 'fake'
      });
    }
  });
  const run = claudeSdk({
    cwd: process.env.HOME!,
    system: 'fixture',
    schema: null,
    local: false,
    input: JSON.stringify({ type: 'user', message: { role: 'user', content: 'Run tests' } }),
    native: {
      provider: 'claude',
      folder: process.env.HOME!,
      current: () => true,
      command: async (command, _cwd, _reason, _signal, action, blocked) => {
        if (command === 'private fixture') {
          blocked?.('credential');
          return false;
        }
        if (command === 'cf auth login') return false;
        shown.push(command, action!);
        return true;
      },
      review: async () => {},
      connection: () => false,
      addConnection: () => false
    }
  });
  const ok = await run({
    signal: AbortSignal.timeout(4000),
    env: { HOME: process.env.HOME },
    executable: '/usr/local/bin/claude',
    start: () => child as unknown as ReturnType<DriverHost['start']>,
    emit: () => {}
  });
  stdout.end();
  child.emit('exit', 0);
  assert.ok(ok);
  assert.deepEqual(shown, ['npm test', 'background command']);
});

test('Dev tool search exposes only ToolSearch and still denies unapproved connectors', async (t) => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const flags = { ...dev, UULI_DIAGNOSTICS: '1', UULI_TOKEN_METRICS: '1', UULI_CLAUDE_SEARCH: '1' };
  const saved = { ...process.env };
  Object.assign(process.env, flags);
  t.after(() => {
    for (const key of Object.keys(flags)) {
      const v = saved[key];
      if (v === undefined) delete process.env[key];
      else process.env[key] = v;
    }
  });
  const seen: string[] = [];
  const { child, stdout, push } = await claudeWire((msg) => {
    if (msg.type === 'user')
      push({
        type: 'control_request',
        request_id: 'search',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'ToolSearch',
          input: { query: 'list' },
          tool_use_id: 'one'
        }
      });
    if (msg.type === 'control_response') {
      seen.push(msg.response.response.behavior);
      if (msg.response.request_id === 'search')
        push({
          type: 'control_request',
          request_id: 'external',
          request: {
            subtype: 'can_use_tool',
            tool_name: 'mcp__sample__write',
            input: {},
            tool_use_id: 'two'
          }
        });
      else
        push({
          type: 'result',
          subtype: 'success',
          result: 'done',
          is_error: false,
          session_id: 'fake'
        });
    }
  });
  const run = claudeSdk({
    cwd: process.env.HOME!,
    system: 'Test',
    schema: null,
    local: true,
    input: JSON.stringify({ type: 'user', message: { role: 'user', content: 'Test' } })
  });
  let argsSeen: string[] = [];
  const ok = await run({
    signal: AbortSignal.timeout(5000),
    env: { HOME: process.env.HOME, ENABLE_TOOL_SEARCH: 'true' },
    executable: 'claude',
    start(args) {
      argsSeen = [...(args ?? [])];
      return child as unknown as ReturnType<DriverHost['start']>;
    },
    emit: () => {}
  });
  stdout.end();
  child.emit('exit', 0);
  assert.ok(ok);
  assert.match(argsSeen.join(' '), /--tools[= ]ToolSearch(?: |$)/);
  assert.deepEqual(seen, ['allow', 'deny']);
});

test('Claude plugin tools ask for the right connection before running', async (t) => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const ai = { cli: 'claude' } as const;
  const db = await enable();
  await db.setSetting('access', { ...settings, agent: ai });
  await db.setSetting(previewKey({ cli: 'claude' }), {
    driver: 'claude-sdk',
    profile: '',
    connectors: true
  });
  const server = 'plugin:inbox:inbox';
  const call = openPermitCall(scope, [server], true);
  t.after(() => closePermitCall(call));
  const frames: Record<string, any>[] = [];
  const { child, stdout, push } = await claudeWire((msg) => frames.push(msg));
  const result = claudeSdk({
    cwd: process.env.HOME!,
    system: 'Test',
    schema: null,
    local: false,
    review: reviewTool(call, ai, undefined, { [server]: { url: 'https://inbox.example/mcp' } }),
    input: JSON.stringify({
      type: 'user',
      message: { role: 'user', content: 'Show unread messages.' }
    })
  })({
    signal: AbortSignal.timeout(5000),
    env: { HOME: process.env.HOME },
    executable: 'claude',
    start: () => child as unknown as ReturnType<DriverHost['start']>,
    emit: () => {}
  });
  await waitForUpload(() => frames.find((f) => f.type === 'user'));
  push({
    type: 'control_request',
    request_id: 'check',
    request: {
      subtype: 'can_use_tool',
      tool_name: 'mcp__plugin_inbox_inbox__search',
      tool_use_id: 'search',
      mcp_server: { source: 'dynamic', name: server },
      input: {}
    }
  });
  const [ask] = await cards(1);
  assert.equal(ask.connection?.label, 'Inbox');
  assert.equal(ask.connection?.host, 'inbox.example');
  answerPermit(ask.id, ask.code, false);
  assert.equal(
    await waitForUpload(
      () => frames.find((f) => f.response?.request_id === 'check')?.response.response?.behavior
    ),
    'deny'
  );
  push({
    type: 'result',
    subtype: 'success',
    result: 'finished',
    is_error: false,
    session_id: 'fake'
  });
  assert.ok(await result);
  stdout.end();
  child.emit('exit', 0);
});

test('a setup grant cannot answer another setting, a future tool call, or a stale card', async (t) => {
  const db = await enable(false);
  const preview = await chatPreview(agent);
  const pending = offerChatSetup(scope.chat, agent, preview, false);
  const card = await nextSetup();
  assert.equal(card.setup?.setting, 'connectors');
  assert.equal(answerPermit(card.id, card.code, true), true);
  assert.equal(await pending, 'continue');
  assert.equal(answerPermit(card.id, card.code, true), false);
  const next = await chatPreview(agent);
  assert.equal(next?.keychain, false);
  assert.equal(await offerChatSetup(scope.chat, agent, next, false), 'unavailable');
  const login = offerChatSetup(scope.chat, agent, next, true);
  const key = await nextSetup();
  assert.equal(key.setup?.setting, 'keychain');
  await db.setSetting('access', { ...settings, agent: { ...agent, profileDir: 'elsewhere' } });
  assert.ok(answerPermit(key.id, key.code, true));
  assert.equal(await login, 'changed');
  assert.equal(await chatPreview(agent), null);
  await db.setSetting('access', settings);
  assert.equal((await chatPreview(agent))?.keychain, false);
  const call = openPermitCall(scope, [], true);
  t.after(() => closePermitCall(call));
  const ask = decide(call, 'mcp__sample__file', { title: 'Test' });
  const [action] = permitAsks();
  assert.ok(!action.setup);
  assert.equal(answerPermit(action.id, key.code, true), false);
  answerPermit(action.id, action.code, false);
  assert.equal((await ask).behavior, 'deny');
});

test('switching the main AI retains only the selected profile’s driver, grants and Keychain choice', async () => {
  const db = await enable();
  await clearPreviews();
  const post = (body: object) =>
    POST({
      request: new Request('http://localhost/api/agent-tools', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
  const id = 'a'.repeat(64);
  const codex = {
    driver: 'codex-app',
    profile: '',
    connectors: true,
    keychain: true,
    grants: { [id]: { label: 'Tracker', host: 'tracker.example' } }
  };
  await db.setSetting(PREVIEW_SETTING, codex);
  await post({ agent: null });
  assert.equal(await db.getSetting(PREVIEW_SETTING), null);
  assert.equal(await chatPreview(agent), null);
  const claude = { cli: 'claude' } as const;
  await db.setSetting('access', { ...settings, agent: claude });
  assert.equal((await chatPreview(claude))?.connectors, false);
  const enableClaude = { preview: true, driver: 'claude-sdk', connectors: true };
  await post(enableClaude);
  await post(enableClaude);
  await post({ agent: null });
  await db.setSetting('access', settings);
  assert.deepEqual(await chatPreview(agent), codex);
  await post({ driver: codex.driver, revoke: id });
  await db.setSetting('access', { ...settings, agent: claude });
  assert.deepEqual(await chatPreview(claude), {
    driver: 'claude-sdk',
    profile: '',
    keychain: false,
    connectors: true
  });
  await db.setSetting('access', settings);
  assert.deepEqual(await chatPreview(agent), { ...codex, grants: {} });
  await post({ resetOthers: true });
  assert.equal((await chatPreview(agent))?.keychain, true);
  await db.setSetting('access', { ...settings, agent: claude });
  assert.equal((await chatPreview(claude))?.connectors, false);
  await clearPreviews();
});

test('setting up another chat profile keeps both approvals separate and revocable', async () => {
  await enable(true);
  const { withChatTarget } = await import('../src/lib/server/chat-context.ts');
  const work = { ...agent, profileDir: 'work' };
  const inWork = <T>(run: () => T) =>
    withChatTarget({ primary: agent, agent: work, model: undefined, effort: undefined }, run);
  const pending = inWork(() => offerChatSetup(scope.chat, work, null, false));
  for (const setting of ['connectors']) {
    const card = await nextSetup();
    assert.equal(card.setup?.setting, setting);
    assert.equal(answerPermit(card.id, card.code, true), true);
  }
  assert.equal(await pending, 'continue');
  assert.equal((await inWork(() => chatPreview(work)))?.connectors, true);
  assert.equal(await chatPreview(work), null);
  assert.equal((await chatPreview(agent))?.connectors, true);
  await POST({
    request: new Request('http://localhost/api/agent-tools', {
      method: 'POST',
      body: JSON.stringify({ resetOthers: true })
    })
  } as Parameters<typeof POST>[0]);
  assert.equal((await inWork(() => chatPreview(work)))?.connectors, false);
  assert.equal((await chatPreview(agent))?.connectors, true);
});

async function nextSetup() {
  for (let i = 0; i < 200; i++) {
    const card = permitAsks().find((x) => x.setup);
    if (card) return card;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error('No setup card');
}

test('Not now, Stop and Private mode leave the pending switch off', async () => {
  const db = await enable(false);
  for (const how of ['decline', 'stop', 'private']) {
    const ctrl = new AbortController();
    const pending = offerChatSetup(scope.chat, agent, await chatPreview(agent), false, ctrl.signal);
    const card = await nextSetup();
    if (how === 'stop') ctrl.abort();
    else if (how === 'private') {
      await db.setSetting('access', { ...settings, privateMode: true });
      answerPermit(card.id, card.code, true);
    } else answerPermit(card.id, card.code, false);
    assert.equal(await pending, how === 'decline' ? 'declined' : 'changed');
    if (how === 'private') {
      assert.equal(await chatPreview(agent), null);
      await db.setSetting('access', settings);
    }
    assert.equal((await chatPreview(agent))?.connectors, false);
    assert.deepEqual(permitAsks(), []);
  }
});

test('a named, expired Linear login offers one reconnect and retries the original question once', async (t) => {
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { useEmbedder } = await import('@uuli/models');
  const { axis } = await import('./fake-embed.ts');
  const { answerQuestion } = await import('../src/lib/server/ask.ts');
  useEmbedder(async (texts) => texts.map(() => axis(0)));
  t.after(() => useEmbedder(null));
  const profileDir = mkdtempSync(join(process.env.HOME!, 'codex_'));
  const selected = { ...agent, profileDir };
  const config = join(profileDir, 'config.toml');
  const db = await enable();
  await db.setSetting('access', { ...settings, agent: selected });
  await db.setSetting(previewKey(selected), {
    driver: 'codex-app',
    profile: profileDir,
    connectors: true,
    keychain: true
  });
  const { loginTarget } = await import('../src/lib/server/ai/connector-login.ts');
  const recovery = {
    targets: [loginTarget({ linear: { url: 'https://mcp.linear.app/mcp' } }, 'linear')!],
    retry: true
  };
  writeFileSync(config, '[mcp_servers.linear]\nurl="https://other.example/mcp"');
  assert.equal(
    await offerChatSetup(scope.chat, selected, await chatPreview(selected), recovery),
    'changed'
  );
  writeFileSync(config, '[mcp_servers.linear]\nurl="https://mcp.linear.app/mcp"');
  const decline = offerChatSetup(scope.chat, selected, await chatPreview(selected), recovery);
  const card = await nextSetup();
  assert.equal(card.setup?.setting, 'connector-reconnect');
  assert.ok(answerPermit(card.id, card.code, false));
  assert.equal(await decline, 'declined');
  const changed = offerChatSetup(scope.chat, selected, await chatPreview(selected), recovery);
  const old = await nextSetup();
  writeFileSync(config, '[mcp_servers.linear]\nurl="https://other.example/mcp"');
  assert.ok(answerPermit(old.id, old.code, true));
  assert.equal(await changed, 'changed');
  writeFileSync(config, '[mcp_servers.linear]\nurl="https://mcp.linear.app/mcp"');
  const seen: string[] = [];
  t.after(
    watchPermits((cards) => {
      for (const card of cards)
        if (card.setup) {
          seen.push(card.setup.setting);
          queueMicrotask(() => answerPermit(card.id, card.code, true));
        }
    })
  );
  const question = 'Check Linear for the ticket.';
  let turns = 0,
    logins = 0;
  useCliRunner(async (run) => {
    if (!run.driver) {
      assert.deepEqual(run.args, ['mcp', 'login', 'linear']);
      assert.equal(run.agent.profileDir, profileDir);
      assert.equal(run.input, '');
      logins++;
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    }
    turns++;
    assert.ok(run.input.includes(question));
    const w = wire();
    const events: string[] = [];
    const result = run.driver({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: (e) => events.push(JSON.stringify(e))
    });
    w.ready(false);
    if (turns === 1)
      w.send('mcpServer/startupStatus/updated', {
        name: 'linear',
        status: 'failed',
        failureReason: 'reauthenticationRequired'
      });
    const text = JSON.stringify({
      answer: turns === 1 ? 'Needs access' : 'Reconnected.',
      permissions: turns === 1 ? ['agentTools'] : [],
      sources: []
    });
    w.send('item/completed', { ...ids, item: { type: 'agentMessage', text } });
    w.send('turn/completed', { ...ids, turn: { id: 'turn', status: 'completed' } });
    return { code: (await result) ? 0 : 1, stdout: events.join('\n'), stderr: '', timedOut: false };
  });
  const response = await answerQuestion({
    chat: scope.chat,
    question,
    signal: AbortSignal.timeout(6000)
  });
  assert.equal(response.answer, 'Reconnected.');
  assert.deepEqual(seen, ['connector-reconnect']);
  assert.equal(logins, 1);
  assert.equal(turns, 2);
  await db.setSetting('access', settings);
});

test('Claude uses the selected profile to reconnect only a named service and resumes once', async (t) => {
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { useEmbedder } = await import('@uuli/models');
  const { axis } = await import('./fake-embed.ts');
  const { answerQuestion } = await import('../src/lib/server/ask.ts');
  useEmbedder(async (texts) => texts.map(() => axis(0)));
  t.after(() => useEmbedder(null));
  const profileDir = mkdtempSync(join(process.env.HOME!, 'claude_'));
  const selected = { cli: 'claude' as const, profileDir };
  const db = await enable();
  await db.setSetting('access', { ...settings, agent: selected });
  t.after(async () => {
    await db.setSetting('access', settings);
  });
  await db.setSetting(previewKey(selected), {
    driver: 'claude-sdk',
    profile: profileDir,
    connectors: true
  });
  writeFileSync(
    join(profileDir, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        'task-board': { type: 'http', url: 'https://tasks.example/mcp' },
        unrelated: { type: 'sse', url: 'https://unrelated.example/sse' }
      }
    })
  );
  const cardsSeen: unknown[] = [];
  t.after(
    watchPermits((cards) => {
      for (const c of cards) {
        cardsSeen.push(c.setup);
        queueMicrotask(() => answerPermit(c.id, c.code, true));
      }
    })
  );
  let turns = 0;
  const logins: string[][] = [];
  const question = 'Check Task Board for my assignments.';
  useCliRunner(async (run) => {
    if (!run.driver) {
      assert.equal(run.agent.profileDir, profileDir);
      assert.equal(run.cli, 'claude');
      assert.equal(run.input, '');
      logins.push(run.args);
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    }
    turns++;
    assert.ok(run.input.includes(question));
    const events: string[] = [];
    const { child, stdout, push } = await claudeWire((frame) => {
      if (frame.type === 'user') {
        push({
          type: 'system',
          subtype: 'init',
          mcp_servers: [
            { name: 'unrelated', status: 'needs-auth' },
            { name: 'task-board', status: turns === 1 ? 'pending' : 'connected' }
          ]
        });
        push({
          type: 'result',
          subtype: 'success',
          is_error: false,
          session_id: 'fixture',
          result: '',
          structured_output: {
            answer: turns === 1 ? 'I need access.' : 'Your list is ready.',
            sources: [],
            permissions: turns === 1 ? ['agentTools'] : []
          }
        });
      } else if (frame.request?.subtype === 'mcp_status') {
        push({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: frame.request_id,
            response: {
              mcpServers: [
                { name: 'task-board', status: 'needs-auth' },
                { name: 'unrelated', status: 'needs-auth' }
              ]
            }
          }
        });
      }
    });
    const ok = await run.driver({
      signal: AbortSignal.timeout(5000),
      env: { HOME: process.env.HOME },
      executable: 'claude',
      start: () => child as unknown as ReturnType<DriverHost['start']>,
      emit: (e) => events.push(JSON.stringify(e))
    });
    stdout.end();
    child.emit('exit', 0);
    return { code: ok ? 0 : 1, stdout: events.join('\n'), stderr: '', timedOut: false };
  });
  const response = await answerQuestion({
    chat: scope.chat,
    question,
    signal: AbortSignal.timeout(12000)
  });
  assert.deepEqual(cardsSeen, [
    {
      setting: 'connector-reconnect',
      service: 'Task Board',
      host: 'tasks.example',
      provider: 'Claude',
      retry: true
    }
  ]);
  assert.deepEqual(logins, [['mcp', 'login', 'task-board']]);
  assert.equal(turns, 2);
  assert.equal(response.answer, 'Your list is ready.');
});

test('a Codex transport 401 offers reconnect without replaying the write or trusting tool content', async (t) => {
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { useEmbedder } = await import('@uuli/models');
  const { axis } = await import('./fake-embed.ts');
  const { answerQuestion } = await import('../src/lib/server/ask.ts');
  useEmbedder(async (texts) => texts.map(() => axis(0)));
  t.after(() => useEmbedder(null));
  const profileDir = mkdtempSync(join(process.env.HOME!, 'codex_'));
  const selected = { ...agent, profileDir };
  const db = await enable();
  await db.setSetting('access', { ...settings, agent: selected });
  t.after(async () => {
    await db.setSetting('access', settings);
  });
  await db.setSetting(previewKey(selected), {
    driver: 'codex-app',
    profile: profileDir,
    connectors: true,
    keychain: true
  });
  writeFileSync(
    join(profileDir, 'config.toml'),
    '[mcp_servers.tracker]\nurl="https://work.example/mcp"'
  );
  const cardsSeen: unknown[] = [];
  t.after(
    watchPermits((cards) => {
      for (const c of cards) {
        cardsSeen.push(c.setup);
        queueMicrotask(() => answerPermit(c.id, c.code, true));
      }
    })
  );
  let turns = 0;
  const logins: string[][] = [];
  useCliRunner(async (run) => {
    if (!run.driver) {
      logins.push(run.args);
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    }
    turns++;
    const w = wire();
    const events: string[] = [];
    const result = run.driver({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: (e) => events.push(JSON.stringify(e))
    });
    w.ready(false);
    const change = {
      type: 'mcpToolCall',
      id: 'write',
      server: 'tracker',
      tool: 'create_task',
      arguments: {}
    };
    w.send('item/started', { ...ids, item: change });
    w.send('item/completed', {
      ...ids,
      item: {
        ...change,
        status: 'failed',
        ...(turns === 1
          ? { error: { code: 401 } }
          : {
              result: {
                isError: true,
                content: [{ type: 'text', text: 'unauthorized, login required' }]
              }
            })
      }
    });
    w.send('item/completed', {
      ...ids,
      item: {
        type: 'agentMessage',
        text: JSON.stringify({
          answer: 'The write was not confirmed.',
          sources: [],
          permissions: []
        })
      }
    });
    w.send('turn/completed', { ...ids, turn: { id: 'turn', status: 'completed' } });
    return { code: (await result) ? 0 : 1, stdout: events.join('\n'), stderr: '', timedOut: false };
  });
  const request = {
    chat: scope.chat,
    question: 'Create the task.',
    signal: AbortSignal.timeout(6000)
  };
  const response = await answerQuestion(request);
  assert.deepEqual(cardsSeen, [
    {
      setting: 'connector-reconnect',
      provider: 'Codex',
      host: 'work.example',
      service: 'Tracker',
      retry: false
    }
  ]);
  assert.equal(turns, 1);
  assert.match(response.answer, /not confirmed/);
  assert.match(response.answer, /didn’t repeat/);
  await answerQuestion(request);
  assert.equal(cardsSeen.length, 1);
  assert.deepEqual(logins, [['mcp', 'login', 'tracker']]);
  assert.equal(turns, 2);
});

test('only sign-in failures on a configured server can identify a missing sign-in', async () => {
  const w = wire();
  const seen: string[] = [];
  const pending = codexApp({
    ...base,
    servers: { tracker: {} },
    review: async () => false,
    onLoginRequired: (s) => seen.push(s)
  })({ start: w.start, emit: () => {}, signal: w.controller.signal, env: {}, executable: 'codex' });
  w.ready();
  for (const [name, error] of [
    ['other', 'login required'],
    ['tracker', 'timeout'],
    ['tracker', '403 forbidden, login required'],
    ['tracker', 'permission denied'],
    ['tracker', 'login required']
  ])
    w.send('mcpServer/startupStatus/updated', { name, error, status: 'failed' });
  w.done();
  assert.ok(await pending);
  assert.deepEqual(seen, ['tracker']);
});

for (const cli of ['claude', 'codex'] as const)
  test(
    cli + ' continues from a connector approval with a state update after local lookups',
    async (t) => {
      const { useEmbedder } = await import('@uuli/models');
      const { axis } = await import('./fake-embed.ts');
      const { answerQuestion } = await import('../src/lib/server/ask.ts');
      const { fakeCli, claudeStream, codexStream } = await import('./fake-cli.ts');
      useEmbedder(async (texts) => texts.map(() => axis(0)));
      t.after(() => useEmbedder(null));
      const db = await enable(false);
      await clearPreviews();
      await db.setSetting('access', { ...settings, agent: { cli } });
      const seen: string[] = [];
      const stop = watchPermits((cards) => {
        for (const card of cards) {
          if (!card.setup) continue;
          seen.push(card.setup.setting);
          queueMicrotask(() => answerPermit(card.id, card.code, true));
        }
      });
      t.after(stop);
      const question = 'Look up the ticket in Tracker.';
      const request = {
        answer: 'I need connected tools.',
        sources: [],
        permissions: ['agentTools']
      };
      const final = { answer: 'Ready to look up your ticket.', sources: [], permissions: [] };
      const fake = fakeCli((run) => {
        assert.ok(run.driver);
        const value = seen.length % 2 === 0 ? request : final;
        const opts = {
          text: JSON.stringify(value),
          tools:
            value === request
              ? [{ name: 'mcp__uuli-local__search_files', input: {}, result: 'No matches' }]
              : []
        };
        if (cli === 'claude') return { value, stream: claudeStream(opts) };
        const stream = codexStream(opts);
        return { value, stdout: stream.map((x) => JSON.stringify(x)).join('\n') };
      });
      useCliRunner(fake.runner);
      const response = await answerQuestion({
        chat: scope.chat,
        question,
        signal: AbortSignal.timeout(6000)
      });
      assert.deepEqual(seen, ['connectors']);
      assert.equal(response.answer, final.answer);
      assert.equal(fake.runs.length, 2);
      assert.ok(fake.runs[1].driver);
      assert.ok(fake.runs.every((run) => run.input.includes(question)));
      assert.match(fake.runs[1].input, /Uuli update: Connected tools are now enabled/);
      assert.doesNotMatch(fake.runs[0].input, /Uuli update:/);
      assert.equal((await chatPreview({ cli }))?.keychain, false);
      await clearPreviews();
      const { useReactor } = await import('@uuli/models');
      useReactor(async () => null);
      t.after(() => useReactor(null));
      const { createChat, getChat, say } = await import('../src/lib/server/chats.ts');
      const chat = await createChat({});
      seen.length = 0;
      await say(chat.id, question);
      const provider = cli === 'codex' ? 'Codex' : 'Claude';
      const answer = (await getChat(chat.id))!.messages.at(-1)!;
      assert.deepEqual(answer.trail?.decisions?.map(decisionText), [
        'You enabled connected tools for ' + provider + '.'
      ]);
      assert.ok(!answer.text.includes('You enabled'));
    }
  );

test('Claude cannot promise automatic setup when connected tools are already on', async (t) => {
  const { useEmbedder } = await import('@uuli/models');
  const { axis } = await import('./fake-embed.ts');
  const { answerQuestion } = await import('../src/lib/server/ask.ts');
  const { fakeCli } = await import('./fake-cli.ts');
  useEmbedder(async (texts) => texts.map(() => axis(0)));
  t.after(() => useEmbedder(null));
  const db = await enable();
  await db.setSetting('access', { ...settings, agent: { cli: 'claude' } });
  await db.setSetting(previewKey({ cli: 'claude' }), {
    driver: 'claude-sdk',
    profile: '',
    connectors: true
  });
  const fake = fakeCli(() => ({
    value: { answer: 'Setup is running now.', sources: [], permissions: ['agentTools'] }
  }));
  useCliRunner(fake.runner);
  const response = await answerQuestion({ chat: scope.chat, question: 'Read my Inbox messages.' });
  assert.match(response.answer, /can’t set it up automatically/);
  assert.equal(fake.runs.length, 1);
  assert.equal(permitAsks().length, 0);
});

for (const mode of ['plan', 'ask'] as const)
  test('connector setup without replay in ' + mode, async (t) => {
    const { useEmbedder } = await import('@uuli/models');
    const { axis } = await import('./fake-embed.ts');
    const { answerQuestion } = await import('#lib/server/ask.ts');
    const { withChatTarget } = await import('#lib/server/chat-context.ts');
    const { fakeCli, claudeStream } = await import('./fake-cli.ts');
    useEmbedder(async (texts) => texts.map(() => axis(0)));
    t.after(() => useEmbedder(null));
    const db = await enable(false);
    await clearPreviews();
    const agent = { cli: 'claude' as const };
    await db.setSetting('access', { ...settings, agent });
    const seen: string[] = [];
    t.after(
      watchPermits((cards) => {
        for (const c of cards)
          if (c.setup) {
            seen.push(c.setup.setting);
            queueMicrotask(() => answerPermit(c.id, c.code, true));
          }
      })
    );
    const fake = fakeCli(() => ({
      value: { answer: 'I need access.', sources: [], permissions: ['agentTools'] },
      stream: claudeStream({
        text: 'I need access.',
        tools: mode === 'ask' ? [{ name: 'mcp__uuli-local__note', input: {}, result: 'Noted' }] : []
      })
    }));
    useCliRunner(fake.runner);
    await withChatTarget({ primary: agent, agent, mode, model: undefined, effort: undefined }, () =>
      answerQuestion({ chat: scope.chat, question: 'Look up the ticket.' })
    );
    assert.deepEqual(seen, ['connectors']);
    assert.equal(fake.runs.length, 1);
  });

test('a turn that already tried a tool never starts again for setup', async (t) => {
  const { useEmbedder } = await import('@uuli/models');
  const { axis } = await import('./fake-embed.ts');
  const { answerQuestion } = await import('../src/lib/server/ask.ts');
  const { fakeCli, claudeStream } = await import('./fake-cli.ts');
  useEmbedder(async (texts) => texts.map(() => axis(0)));
  t.after(() => useEmbedder(null));
  const db = await enable(false);
  await db.setSetting('access', { ...settings, agent: { cli: 'claude' } });
  const fake = fakeCli(() => ({
    value: { answer: 'I need access.', sources: [], permissions: ['agentTools'] },
    stream: claudeStream({
      text: 'I need access.',
      tools: [{ name: 'mcp__sample__read', input: {}, result: 'declined', error: true }]
    })
  }));
  useCliRunner(fake.runner);
  const seen: string[] = [];
  const stop = watchPermits((cards) => {
    for (const c of cards) {
      seen.push(c.id);
      queueMicrotask(() => answerPermit(c.id, c.code, false));
    }
  });
  t.after(stop);
  const response = await answerQuestion({ chat: scope.chat, question: 'Look up my ticket.' });
  assert.equal(response.answer, 'I need access.');
  assert.equal(fake.runs.length, 1);
  assert.deepEqual(seen, []);
});

async function cards(count: number) {
  for (let i = 0; i < 200 && permitAsks().length < count; i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(permitAsks().length, count);
  return permitAsks();
}

for (const cli of ['codex', 'claude'] as const)
  test(cli + ' can remember one service across chats and revoke it', async () => {
    const db = await enable();
    const ai = { cli };
    const driver = cli === 'codex' ? 'codex-app' : 'claude-sdk';
    await db.setSetting('access', { ...settings, agent: ai });
    await db.setSetting(previewKey(ai), { driver, profile: '', connectors: true });
    const { rememberPermit } = await import('../src/lib/server/ai/permits.ts');
    const servers = {
      tracker: { url: 'https://tracker.example/mcp' },
      other: { url: 'https://other.example/mcp' }
    };
    const { AnswerProgress } = await import('../src/lib/server/chat-progress.ts');
    const progress = new AnswerProgress('Read the issue.', []);
    const one = openPermitCall(
      { ...scope, decision: (text) => progress.decision(text) },
      Object.keys(servers),
      true
    );
    const two = openPermitCall(
      { ...scope, chat: 'two', scope: 'chat:two' },
      Object.keys(servers),
      true
    );
    try {
      const review = reviewTool(one, ai, undefined, servers);
      const results = Promise.all([review('tracker', 'read', {}), review('tracker', 'list', {})]);
      const unrelated = review('other', 'read', {});
      const asks = await cards(3);
      const a = asks.find((c) => c.server === 'tracker')!;
      assert.equal(a.connection?.host, 'tracker.example');
      assert.equal(await rememberPermit(a.id, 'wrong'), false);
      assert.equal(await rememberPermit(a.id, a.code), true);
      assert.equal(await rememberPermit(a.id, a.code), false);
      assert.deepEqual(await results, [true, true]);
      const [other] = await cards(1);
      assert.equal(other.server, 'other');
      answerPermit(other.id, other.code, false);
      assert.equal(await unrelated, false);
      const once = review('other', 'get_issue', { id: 'DO-NOT-KEEP' });
      const [single] = await cards(1);
      answerPermit(single.id, single.code, true);
      assert.equal(await once, true);
      const receipts = [
        'You chose to always allow all Tracker tools for this ' +
          (cli === 'codex' ? 'Codex' : 'Claude') +
          ' profile.',
        'You declined “read” on Other.',
        'You allowed “get issue” on Other once.'
      ];
      assert.deepEqual(progress.view().decisions?.map(decisionText), receipts);
      assert.deepEqual(progress.finish().decisions?.map(decisionText), receipts);
      const next = reviewTool(two, ai, undefined, servers);
      const edit = next('tracker', 'edit', { id: 'TEST-123' });
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(permitAsks().length, 0);
      assert.equal(await edit, true);
      const moved = reviewTool(two, ai, undefined, {
        tracker: { url: 'https://changed.example/mcp' }
      })('tracker', 'edit', {});
      const [changed] = await cards(1);
      answerPermit(changed.id, changed.code, false);
      assert.equal(await moved, false);
      const [id] = Object.keys((await chatPreview(ai))!.grants!);
      await POST({
        request: new Request('http://localhost/api/agent-tools', {
          method: 'POST',
          body: JSON.stringify({ driver, revoke: id })
        })
      } as Parameters<typeof POST>[0]);
      const retry = next('tracker', 'list', {});
      const [again] = await cards(1);
      closePermitCall(two);
      assert.equal(await rememberPermit(again.id, again.code), false);
      assert.equal(await retry, false);
      assert.deepEqual((await chatPreview(ai))!.grants, {});
    } finally {
      closePermitCall(one);
      closePermitCall(two);
      await clearPreviews();
    }
  });

const linear = { linear: { url: 'https://mcp.linear.app/mcp' } };
const issueId = 'TASK-42';
const marker = '[#Image 1]';
const uploadArgs = { attachment: marker, issueId };
const assetPath = '/d37bb235-e134-4bb9-b10d-b8a95abe7b6b'.repeat(3);
const asset = 'https://uploads.linear.app' + assetPath;
function prepared(size: number) {
  return {
    assetUrl: asset,
    uploadRequest: {
      method: 'PUT',
      url:
        'https://storage.googleapis.com/linear-uploads-us-central1' +
        assetPath +
        '?X-Goog-Signature=example',
      headers: {
        'content-type': 'image/png',
        'cache-control': 'public, max-age=31536000',
        'x-goog-content-length-range': size + ',' + size,
        'Content-Disposition': 'attachment; filename="image-1.png"'
      }
    }
  };
}
async function waitForUpload<T>(read: () => T | undefined) {
  for (let i = 0; i < 300; i++) {
    const item = read();
    if (item !== undefined) return item;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw Error('Missing upload event');
}
test('Claude uses its own Linear connection only after a separate file approval, even with a saved grant', async (t) => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const { linearUploads } = await import('../src/lib/server/ai/linear-upload.ts');
  const { rememberPermit } = await import('../src/lib/server/ai/permits.ts');
  const db = await enable();
  const ai = { cli: 'claude' } as const;
  await db.setSetting('access', { ...settings, agent: ai });
  await db.setSetting(previewKey({ cli: 'claude' }), {
    driver: 'claude-sdk',
    profile: '',
    connectors: true
  });
  const call = openPermitCall(scope, ['linear'], true);
  t.after(() => closePermitCall(call));
  const read = reviewTool(call, ai, undefined, linear)('linear', 'get_issue', { id: issueId });
  const [grant] = await cards(1);
  assert.ok(await rememberPermit(grant.id, grant.code));
  assert.ok(await read);
  const data = Buffer.from('test png');
  const file = { data, extension: 'png', contentType: 'image/png' } as const;
  const files = [{ marker, transfer: () => file, text: 'Sample' }];
  let puts = 0;
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(String(url), prepared(data.length).uploadRequest.url);
    assert.deepEqual(Buffer.from(init.body as Uint8Array), data);
    puts++;
    return new Response(null, { status: 200 });
  });
  for (const approve of [false, true]) {
    const uploads = linearUploads(call, ai, linear, files)!;
    const review = reviewTool(call, ai, undefined, linear, uploads);
    const frames: Record<string, any>[] = [];
    const { child, stdout, push } = await claudeWire((msg) => frames.push(msg));
    const run = claudeSdk({
      cwd: process.env.HOME!,
      system: 'Test',
      schema: null,
      local: false,
      uploads,
      review,
      input: JSON.stringify({ type: 'user', message: { role: 'user', content: 'Upload it.' } })
    })({
      signal: AbortSignal.timeout(6000),
      env: { HOME: process.env.HOME },
      executable: 'claude',
      start: () => child as unknown as ReturnType<DriverHost['start']>,
      emit: () => {}
    });
    await waitForUpload(() => frames.find((f) => f.type === 'user'));
    const permission = async (source: string) => {
      push({
        type: 'control_request',
        request_id: source,
        request: {
          subtype: 'can_use_tool',
          tool_name: 'mcp__uuli-transfer__upload_to_linear',
          input: uploadArgs,
          tool_use_id: 'tool-' + source,
          mcp_server: { name: 'uuli-transfer', source }
        }
      });
      return await waitForUpload(
        () => frames.find((f) => f.response?.request_id === source)?.response.response?.behavior
      );
    };
    assert.equal(await permission('dynamic'), 'deny');
    assert.equal(await permission('sdk'), 'allow');
    push({
      type: 'control_request',
      request_id: 'file',
      request: {
        subtype: 'mcp_message',
        server_name: 'uuli-transfer',
        message: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'upload_to_linear', arguments: uploadArgs }
        }
      }
    });
    const card = await waitForUpload(() => permitAsks().find((c) => c.upload));
    assert.equal(card.upload?.issue, issueId);
    assert.equal(card.connection, undefined);
    const prepare = () => frames.find((f) => f.request?.subtype === 'mcp_call');
    assert.equal(prepare(), undefined);
    assert.ok(answerPermit(card.id, card.code, approve));
    if (approve) {
      const req = await waitForUpload(prepare);
      assert.deepEqual(req.request, {
        subtype: 'mcp_call',
        tool: 'mcp__linear__prepare_file_upload',
        arguments: { filename: 'image-1.png', contentType: 'image/png', size: data.length },
        result_not_for_model: true
      });
      push({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: req.request_id,
          response: { content: [{ type: 'text', text: JSON.stringify(prepared(data.length)) }] }
        }
      });
    }
    const result = await waitForUpload(
      () =>
        frames.find((f) => f.response?.request_id === 'file')?.response.response?.mcp_response
          ?.result
    );
    const comment = (id: string, body: string) =>
      review('linear', 'save_comment', { issueId: id, body });
    assert.equal(await comment(issueId, 'Caption only'), false);
    assert.equal(await review('linear', 'prepare_file_upload', {}), false);
    assert.equal(puts, Number(approve));
    assert.doesNotMatch(JSON.stringify(frames), /X-Goog|storage\.googleapis/);
    if (approve) {
      const body = '![image-1.png](' + asset + ')';
      assert.deepEqual(JSON.parse(result.content[0].text), {
        issueId,
        markdown: body,
        posted: false
      });
      assert.equal(await comment('TASK-9', body), false);
      assert.equal(await comment(issueId, body), true);
    } else {
      assert.equal(prepare(), undefined);
      assert.ok(result.isError);
      assert.match(result.content[0].text, /not approved/);
    }
    push({
      type: 'result',
      subtype: 'success',
      result: 'finished',
      is_error: false,
      session_id: 'fake'
    });
    assert.ok(await run);
    stdout.end();
    child.emit('exit', 0);
  }
});

test('Codex transfers only the approved PNG, records it first and can request a comment on that issue', async (t) => {
  const db = await enable();
  const { linearUploads } = await import('../src/lib/server/ai/linear-upload.ts');
  const decisions: string[] = [];
  const call = openPermitCall({ ...scope, decision: (s) => decisions.push(s) }, [], true);
  t.after(() => closePermitCall(call));
  const { PNG } = await import('pngjs');
  const data = PNG.sync.write(new PNG({ width: 32, height: 32 }));
  const file = { data, extension: 'png', contentType: 'image/png' } as const;
  const uploads = linearUploads(call, agent, linear, [
    { marker, transfer: () => file, text: 'Plant a garden' }
  ])!;
  assert.deepEqual(uploads.spec.outputSchema.required, ['issueId', 'markdown', 'posted']);
  const review = reviewTool(call, agent, undefined, linear, uploads);
  let puts = 0;
  const transfer = Promise.withResolvers<Response>();
  const dest = prepared(data.length);
  const rows = async () =>
    (await db.egress({ limit: 50 })).filter((r) => r.purpose === 'connector-upload');
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    puts++;
    const [row] = await rows();
    assert.equal(row.to, 'Linear');
    assert.equal(row.bytes, data.length);
    assert.equal(row.ok, null);
    assert.equal(String(url), dest.uploadRequest.url);
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'PUT');
    assert.deepEqual(init.headers, dest.uploadRequest.headers);
    assert.deepEqual(Buffer.from(init.body as Uint8Array), data);
    return transfer.promise;
  });
  const w = wire();
  const events: unknown[] = [];
  const result = codexApp({ ...base, servers: linear, uploads, review })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => events.push(e)
  });
  w.ready();
  const invoke = (id: number) =>
    w.receive({
      id,
      method: 'item/tool/call',
      params: {
        ...ids,
        callId: 'file' + id,
        tool: 'upload_to_linear',
        arguments: uploadArgs,
        supportedResultFormat: 'structuredContent'
      }
    });
  invoke(120);
  const card = await waitForUpload(() => permitAsks().find((c) => c.upload));
  assert.equal(card.connection, undefined);
  assert.equal(card.upload?.issue, issueId);
  assert.equal(card.upload?.marker, marker);
  assert.ok(!w.writes.some((f) => f.method === 'mcpServer/tool/call'));
  assert.ok(answerPermit(card.id, card.code, true));
  assert.match(decisions[0], /one upload/);
  const prep = await waitForUpload(() => w.writes.find((f) => f.method === 'mcpServer/tool/call'));
  assert.deepEqual(prep.params, {
    threadId: ids.threadId,
    server: 'linear',
    tool: 'prepare_file_upload',
    arguments: { filename: 'image-1.png', contentType: 'image/png', size: data.length }
  });
  w.receive({ id: prep.id, result: { content: [{ type: 'text', text: JSON.stringify(dest) }] } });
  await waitForUpload(() => (puts === 1 ? true : undefined));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(
    w.writes.some((f) => f.id === 120),
    false
  );
  assert.equal(uploads.assets.size, 0);
  assert.equal(decisions.length, 1);
  transfer.resolve(new Response(null, { status: 200 }));
  const answer = await waitForUpload(() => w.writes.find((f) => f.id === 120));
  assert.deepEqual(answer.result, {
    success: true,
    structuredContent: { issueId, markdown: '![image-1.png](' + asset + ')', posted: false }
  });
  assert.equal((await rows())[0].ok, true);
  assert.doesNotMatch(
    JSON.stringify([events, w.writes, await rows()]),
    /X-Goog|storage\.googleapis/
  );
  invoke(121);
  const again = await waitForUpload(() => w.writes.find((f) => f.id === 121));
  assert.deepEqual(again.result, {
    success: false,
    errorMessage: 'No upload confirmed. Do not retry or post a comment. Tell the user.'
  });
  assert.equal(puts, 1);
  const comment = (issueId: string, extra = '') =>
    review(
      'linear',
      'save_comment',
      { arguments: { issueId, body: '![image](' + asset + ')' + extra } },
      undefined,
      { server: 'linear', account: '', connectorId: '' }
    );
  assert.equal(await comment('TASK-43'), false);
  const request = comment(issueId, ' password: fake-password');
  const post = await waitForUpload(() => permitAsks().find((c) => c.tool === 'save_comment'));
  assert.ok(post.fields[0].value.includes(asset));
  assert.match(post.fields[0].value, /fake-password/);
  assert.ok(answerPermit(post.id, post.code, true));
  assert.equal(await request, true);
  w.done();
  assert.ok(await result);
});

test('a transfer cannot choose another file, skip permission, follow an arbitrary address or outlive access', async (t) => {
  const db = await enable();
  const { linearUploads } = await import('../src/lib/server/ai/linear-upload.ts');
  const call = openPermitCall(scope, [], true);
  t.after(() => closePermitCall(call));
  const file = { data: Buffer.from('sample'), contentType: 'image/png', extension: 'png' } as const;
  const files = [{ marker, transfer: () => file, text: 'Garden' }];
  const service = () => linearUploads(call, agent, linear, files)!;
  assert.equal(
    linearUploads(call, agent, { linear: { url: 'https://other.example/mcp' } }, files),
    undefined
  );
  assert.equal(linearUploads(call, agent, linear, []), undefined);
  const controller = new AbortController();
  const never = async () => assert.fail('did not expect an upload request');
  for (const args of [
    { ...uploadArgs, path: '/tmp/other' },
    { ...uploadArgs, attachment: '[#Image 2]' },
    { ...uploadArgs, issueId: 'invalid' }
  ])
    assert.equal(await service().upload(args, controller.signal, never), undefined);
  const decline = service().upload(uploadArgs, controller.signal, never);
  const first = await waitForUpload(() => permitAsks().find((c) => c.upload));
  answerPermit(first.id, first.code, false);
  assert.equal(await decline, undefined);
  let puts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    puts++;
    return new Response(null, { status: 403 });
  });
  for (const mode of ['address', 'headers', 'mismatch', 'failed', 'revoked', 'cancel']) {
    const pending = service().upload(uploadArgs, controller.signal, async () => {
      const ticket = prepared(file.data.length);
      if (mode === 'address') ticket.uploadRequest.url = 'https://other.example/';
      if (mode === 'headers') ticket.uploadRequest.headers['content-type'] = 'text/html';
      if (mode === 'mismatch') ticket.assetUrl = asset.replace('d37', 'e37');
      if (mode === 'revoked') await db.setSetting('access', { ...settings, privateMode: true });
      return { structuredContent: ticket };
    });
    const card = await waitForUpload(() => permitAsks().find((c) => c.upload));
    if (mode === 'cancel') controller.abort();
    else answerPermit(card.id, card.code, true);
    assert.equal(await pending, undefined);
    await db.setSetting('access', settings);
  }
  assert.equal(puts, 1);
  assert.deepEqual(permitAsks(), []);
});

test('remembered uploads only cover direct requests for one checked file on the approved issue', async (t) => {
  const db = await enable();
  const { rememberPermit } = await import('../src/lib/server/ai/permits.ts');
  const { linearUploads } = await import('../src/lib/server/ai/linear-upload.ts');
  const file = { data: Buffer.from('sample'), contentType: 'image/png', extension: 'png' } as const;
  const call = openPermitCall(scope, [], true);
  t.after(async () => {
    closePermitCall(call);
    await db.setSetting(previewKey(agent), null);
  });
  let prepared = 0;
  const attempt = (question: string, issue = issueId) => {
    call.question = question;
    return linearUploads(call, agent, linear, [
      { marker, transfer: () => file, text: 'Garden' }
    ])!.upload({ ...uploadArgs, issueId: issue }, new AbortController().signal, async () => {
      prepared++;
      return {};
    });
  };
  const prompt = marker + ' Upload this image to ' + issueId;
  const first = attempt(prompt);
  const card = await waitForUpload(() => permitAsks().find((c) => c.upload));
  assert.equal(await rememberPermit(card.id, card.code, true), false);
  assert.equal(await rememberPermit(card.id, card.code), true);
  await first;
  await attempt(prompt);
  assert.equal(prepared, 2);
  for (const [text, issue] of [
    [prompt.replace(issueId, 'TASK-43'), 'TASK-43'],
    ['Do not ' + prompt, issueId],
    [marker + ' Post a summary of the image on ' + issueId, issueId]
  ]) {
    const pending = attempt(text, issue);
    const ask = await waitForUpload(() => permitAsks().find((c) => c.upload));
    answerPermit(ask.id, ask.code, false);
    await pending;
  }
  assert.equal(prepared, 2);
});

test('a multipart chat exposes only checked files to the dynamic tool and keeps its decision', async (t) => {
  const db = await enable();
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { ownAxes } = await import('./fake-embed.ts');
  const { useEmbedder, useReactor } = await import('@uuli/models');
  const { createChat, getChat } = await import('../src/lib/server/chats.ts');
  const { POST: post } = await import('../src/routes/api/chats/[id]/+server.ts');
  const { zipSync, strToU8 } = await import('fflate');
  useEmbedder(ownAxes());
  useReactor(async () => null);
  t.after(() => {
    useEmbedder(null);
    useReactor(null);
  });
  const profileDir = join(process.env.HOME!, 'test-linear');
  mkdirSync(profileDir);
  writeFileSync(
    join(profileDir, 'config.toml'),
    '[mcp_servers.linear]\nurl="https://mcp.linear.app/mcp"\n'
  );
  await db.setSetting('access', { ...settings, agent: { ...agent, profileDir } });
  await db.setSetting(PREVIEW_SETTING, {
    driver: 'codex-app',
    profile: profileDir,
    connectors: true
  });
  const { id } = await createChat({ title: 'Test upload' });
  const form = new FormData();
  form.set('text', 'Post [#File 1] on TASK-42 using Linear. Read [#File 2] for background.');
  form.set('[#File 1]', new Blob(['Garden beds']), 'item.md');
  form.set(
    '[#File 2]',
    new Blob([
      new Uint8Array(
        zipSync({ 'ppt/slides/slide1.xml': strToU8('<slide><a:t>flowers</a:t></slide>') })
      )
    ]),
    'item.pptx'
  );
  let checked = false;
  useCliRunner(async (run) => {
    assert.ok(run.driver);
    const w = wire();
    const events: string[] = [];
    const result = run.driver({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: (e) => {
        events.push(JSON.stringify(e));
        run.onLine?.(JSON.stringify(e));
      }
    });
    w.ready();
    const frame = await waitForUpload(() => w.writes.find((f) => f.method === 'thread/start'));
    const start = frame.params as {
      dynamicTools: { inputSchema: { properties: { attachment: { enum: string[] } } } }[];
    };
    assert.deepEqual(start.dynamicTools[0].inputSchema.properties.attachment.enum, ['[#File 1]']);
    w.receive({
      id: 125,
      method: 'item/tool/call',
      params: {
        ...ids,
        tool: 'upload_to_linear',
        callId: 'upload-1',
        arguments: { attachment: '[#File 1]', issueId }
      }
    });
    const card = await waitForUpload(() => permitAsks().find((c) => c.upload));
    assert.equal(card.chat, id);
    assert.equal(card.upload?.format, 'MD');
    answerPermit(card.id, card.code, false);
    await waitForUpload(() => w.writes.find((f) => f.id === 125));
    assert.ok(!w.writes.some((f) => f.method === 'mcpServer/tool/call'));
    w.done();
    assert.ok(await result);
    checked = true;
    return { code: 0, stdout: events.join('\n'), stderr: '', timedOut: false };
  });
  await post({
    params: { id },
    request: new Request('http://localhost/api/chats/' + id, { method: 'POST', body: form })
  } as never);
  assert.ok(checked);
  const chat = await getChat(id);
  assert.ok(
    chat?.messages
      .at(-1)
      ?.trail?.decisions?.some((s) => decisionText(s).includes('declined the upload'))
  );
  assert.doesNotMatch(JSON.stringify(chat), /Garden beds|flowers/);
});

test('Codex with remembered Linear access checks a lost write instead of replaying it', async (t) => {
  const db = await enable();
  const { createChat } = await import('../src/lib/server/chats.ts');
  const { connectorWrites } = await import('../src/lib/server/ai/connector-writes.ts');
  const { rememberPermit } = await import('../src/lib/server/ai/permits.ts');
  const chat = (await createChat({})).id;
  const line = crypto.randomUUID();
  await db.db.query(
    "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Add the schedule')",
    [line, chat]
  );
  const decisions: string[] = [];
  const call = openPermitCall(
    {
      chat,
      line,
      question: 'Add the schedule',
      scope: 'chat:' + chat,
      where: 'A chat',
      decision: (text) => decisions.push(text)
    },
    [],
    true
  );
  t.after(() => closePermitCall(call));
  call.writes = connectorWrites(call);
  const w = wire();
  const events: unknown[] = [];
  const result = codexApp({
    ...base,
    servers: linear,
    review: reviewTool(call, agent, undefined, linear),
    writes: call.writes
  })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => events.push(e)
  });
  const args = { issueId, body: 'Meet at the west entrance.' };
  const send = (id: number) => {
    const item = {
      type: 'mcpToolCall',
      server: 'linear',
      tool: 'save_comment',
      arguments: args,
      id: 'call' + id
    };
    w.send('item/started', { ...ids, item });
    w.ask(id, {
      serverName: 'linear',
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: item.tool, tool_params: args }
    });
    return item;
  };
  w.ready();
  const original = send(101);
  const card = await waitForUpload(() => permitAsks().find((c) => c.tool === 'save_comment'));
  assert.ok(await rememberPermit(card.id, card.code));
  const first = await waitForUpload(() => w.writes.find((f) => f.id === 101));
  assert.equal((first.result as { action: string }).action, 'accept');
  w.send('item/completed', {
    ...ids,
    item: { ...original, status: 'failed', error: { message: 'timeout' } }
  });
  send(102);
  const lookup = await waitForUpload(() =>
    w.writes.find((f) => f.method === 'mcpServer/tool/call')
  );
  assert.deepEqual(lookup.params, {
    threadId: 'thread',
    server: 'linear',
    tool: 'list_comments',
    arguments: { issueId, limit: 100 }
  });
  const ref = crypto.randomUUID();
  w.receive({
    id: lookup.id,
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            comments: [{ id: ref, createdAt: new Date().toISOString(), body: args.body }]
          })
        }
      ]
    }
  });
  const duplicate = await waitForUpload(() => w.writes.find((f) => f.id === 102));
  assert.equal((duplicate.result as { action: string }).action, 'decline');
  assert.ok(decisions.at(-1)?.includes(ref));
  assert.equal(permitAsks().length, 0);
  w.done();
  assert.ok(await result);
});

test('Linear upload diagnostics separate a malformed comment from a successful second call', async (t) => {
  const { openHistory } = await import('#lib/server/diagnostic-store.ts');
  const { withHistory, trace } = await import('#lib/server/diagnostics.ts');
  const { linearUploads } = await import('../src/lib/server/ai/linear-upload.ts');
  const db = openHistory(process.env.HOME! + '/comment-diagnostic');
  t.after(() => db.close());
  const call = openPermitCall(scope, [], true);
  t.after(() => closePermitCall(call));
  const uploads = linearUploads(call, agent, linear, [
    { marker, text: '', transfer: () => undefined }
  ])!;
  const resultReady =
    Promise.withResolvers<NonNullable<Awaited<ReturnType<typeof uploads.upload>>>>();
  uploads.upload = async () => {
    const result = await resultReady.promise;
    uploads.assets.set(asset, issueId);
    return result;
  };
  const w = wire();
  const secret = 'fictional-text@example.invalid';
  await withHistory(db, () =>
    trace(async () => {
      const result = codexApp({ ...base, servers: linear, uploads, review: async () => true })({
        start: w.start,
        signal: w.controller.signal,
        env: {},
        executable: 'codex',
        emit: () => {}
      });
      w.ready();
      async function attempt(
        id: number,
        args: Record<string, string>,
        completion?: Record<string, unknown>
      ) {
        const item = {
          type: 'mcpToolCall',
          server: 'linear',
          tool: 'save_comment',
          arguments: args,
          id: 'c' + id
        };
        w.send('item/started', { ...ids, item });
        w.ask(id, {
          serverName: 'linear',
          _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: item.tool, tool_params: args }
        });
        const reply = await waitForUpload(() => w.writes.find((f) => f.id === id));
        assert.equal((reply.result as { action: string }).action, 'accept');
        if (completion) w.send('item/completed', { ...ids, item: { ...item, ...completion } });
      }
      w.receive({
        id: 39,
        method: 'item/tool/call',
        params: { ...ids, callId: 'upload', tool: 'upload_to_linear', arguments: uploadArgs }
      });
      await attempt(38, { body: secret }, { status: 'failed' });
      resultReady.resolve({ issueId, markdown: asset, posted: false });
      const legacy = await waitForUpload(() => w.writes.find((f) => f.id === 39));
      assert.deepEqual(legacy.result, {
        success: true,
        contentItems: [
          { type: 'inputText', text: JSON.stringify({ issueId, markdown: asset, posted: false }) }
        ]
      });
      await attempt(
        40,
        { body: secret, unknown: secret },
        { status: 'failed', error: { message: 'Invalid arguments ' + secret } }
      );
      w.send('thread/tokenUsage/updated', { ...ids, tokenUsage: { total: { totalTokens: 100 } } });
      await attempt(
        41,
        { issueId, body: secret + ' ' + asset },
        { status: 'completed', result: { content: [{ text: secret }] } }
      );
      await attempt(
        42,
        { issueId, body: secret },
        {
          status: 'completed',
          result: { isError: true, content: [{ text: 'Timed out ' + secret }] }
        }
      );
      await attempt(43, { issueId, body: secret });
      w.done();
      assert.ok(await result);
    })
  );
  const events = db.read(0);
  assert.deepEqual(
    events.filter((r) => r.event === 'codex.startup').map((r) => 'phase' in r.data && r.data.phase),
    ['initialize', 'config', 'thread']
  );
  const rows = events.filter((r) => r.event !== 'codex.startup');
  assert.equal('uploadOrder' in rows[0].data && rows[0].data.uploadOrder, 'pending');
  assert.equal(rows[2].event, 'chat.linearUpload');
  const entries = rows.slice(3);
  const first = {
    attempt: 2,
    target: 'missing',
    body: 'text',
    otherFields: true,
    uploadOrder: 'before-usage-update'
  };
  const next = {
    attempt: 3,
    target: 'approved-issue',
    body: 'uploaded-file',
    otherFields: false,
    uploadOrder: 'after-usage-update'
  };
  assert.deepEqual(
    entries.slice(0, 4).map((e) => e.data),
    [
      { ...first, outcome: 'allowed' },
      { ...first, outcome: 'invalid-input' },
      { ...next, outcome: 'allowed' },
      { ...next, outcome: 'completed' }
    ]
  );
  assert.deepEqual(
    entries.slice(4).map((e) => 'outcome' in e.data && e.data.outcome),
    ['allowed', 'timeout', 'allowed', 'unconfirmed']
  );
  assert.equal(new Set(entries.map((e) => e.request)).size, 1);
  for (const text of [secret, asset, issueId]) assert.ok(!JSON.stringify(rows).includes(text));
});

test('Codex App Server preserves public commentary without making it the answer', async () => {
  const { turnSteps, turnText } = await import('../src/lib/server/ai/turn-text.ts');
  const w = wire();
  const seen: Record<string, unknown>[] = [];
  const result = codexApp(base)({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => {
      seen.push(e);
    }
  });
  w.ready();
  w.send('item/completed', {
    ...ids,
    item: { id: 'update', type: 'agentMessage', phase: 'commentary', text: 'First progress.' }
  });
  w.done();
  assert.equal(await result, true);
  assert.ok(seen.some((e) => (e.item as { phase?: string })?.phase === 'commentary'));
  assert.equal(turnText(turnSteps(seen)), '{"answer":"TEST-1"}');
});

for (const cli of ['claude', 'codex'] as const) {
  test(
    cli + ' uses one interactive attempt with no saved grants, even when the driver fails',
    async () => {
      Object.assign(process.env, dev);
      const db = await memory();
      const agent = { cli, profileDir: '/tmp/empty-chat-profile' };
      await db.setSetting('access', { ...settings, agent });
      await clearPreviews();
      assert.equal((await chatPreview(agent))?.connectors, false);
      let attempts = 0;
      useCliRunner(async (run) => {
        attempts++;
        assert.ok(run.driver);
        assert.ok(!run.codexKeychain);
        assert.ok(
          !run.chatInput?.system.includes('Report a change only after the service confirms it.')
        );
        return { code: 1, stdout: '', stderr: '', timedOut: false };
      });
      const result = await callAi({
        ...(await sealedAsk('chat', 'Help.', 'Read the repo.')),
        agent,
        permit: scope,
        tools: true,
        ms: 5000
      });
      assert.equal(result.ok, false);
      assert.equal(attempts, 1);
    }
  );
}

test('Codex steering binds to the exact live thread and turn, with no replay on disconnect', async () => {
  const w = wire();
  let steer: import('../src/lib/server/ai/steering.ts').Steer | undefined;
  const result = codexApp({
    ...base,
    bindInput: (send) => {
      steer = send;
    }
  })({ start: w.start, signal: w.controller.signal, env: {}, executable: 'codex', emit: () => {} });
  w.ready();
  const send = await waitForUpload(() => steer);
  const first = send('Focus on tests');
  const frame = w.writes.find((f) => f.method === 'turn/steer')!;
  assert.deepEqual(frame.params, {
    threadId: 'thread',
    expectedTurnId: 'turn',
    input: [{ type: 'text', text: 'Focus on tests', text_elements: [] }]
  });
  w.receive({ id: frame.id, result: { turnId: 'turn' } });
  assert.equal(await first, 'sent');
  const attached = send('Check this image', [
    {
      marker: '[#Image 1]',
      text: '',
      picture: { path: '/tmp/example.png', bytes: 200, width: 4, height: 4 }
    }
  ]);
  const image = w.writes.filter((f) => f.method === 'turn/steer')[1];
  assert.match(JSON.stringify(image.params), /localImage.*example.png/);
  w.receive({ id: image.id, result: { turnId: 'turn' } });
  assert.equal(await attached, 'sent');
  const last = send('Pause');
  w.done();
  assert.equal(await result, true);
  assert.equal(await last, 'unknown');
  assert.equal(steer, undefined);
  assert.equal(w.writes.filter((f) => f.method === 'turn/start').length, 1);
});
test('Claude streams a follow-up through the same SDK request', async () => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const frames: Record<string, any>[] = [];
  const { child, stdout, push } = await claudeWire((msg) => frames.push(msg));
  let steer: import('../src/lib/server/ai/steering.ts').Steer | undefined;
  const result = claudeSdk({
    cwd: process.env.HOME!,
    system: 'Test',
    schema: null,
    local: true,
    bindInput: (send) => {
      steer = send;
    },
    input: JSON.stringify({ type: 'user', message: { role: 'user', content: 'Check my repo' } })
  })({
    signal: AbortSignal.timeout(5000),
    env: { HOME: process.env.HOME },
    executable: 'claude',
    start: () => child as unknown as ReturnType<DriverHost['start']>,
    emit: () => {}
  });
  const send = await waitForUpload(() => steer);
  assert.equal(await send('Focus on tests'), 'sent');
  await waitForUpload(() => frames.find((f) => f.message?.content === 'Focus on tests'));
  push({
    type: 'result',
    subtype: 'success',
    result: 'finished',
    is_error: false,
    session_id: 'fake'
  });
  assert.ok(await result);
  assert.equal(steer, undefined);
  stdout.end();
  child.emit('exit', 0);
});

test(
  'a work chat seals and records Send now before steering the existing provider',
  { timeout: 12000 },
  async (t) => {
    const { mkdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { useEmbedder, useReactor } = await import('@uuli/models');
    const { ownAxes } = await import('./fake-embed.ts');
    const { startSession, stopSession } = await import('../src/lib/server/live/session.ts');
    const { createChat, say, getChat } = await import('../src/lib/server/chats.ts');
    const db = await enable(true);
    const dir = join(process.env.HOME!, 'mock-project');
    mkdirSync(join(dir, '.git'), { recursive: true });
    const access = { ...settings, liveReads: true, liveWrites: true };
    await db.setSetting('access', access);
    useEmbedder(ownAxes());
    useReactor(async () => null);
    const { id } = await createChat({});
    const w = wire();
    t.after(() => {
      stopSession(id);
      useEmbedder(null);
      useReactor(null);
      w.stdout.end();
    });
    projectHome = process.env.HOME;
    t.after(() => {
      projectHome = undefined;
    });
    assert.ok(startSession(id, dir, access).ok);
    let attempts = 0;
    useCliRunner(async (run) => {
      if (!run.driver) return { code: 0, stdout: '', stderr: '', timedOut: false };
      attempts++;
      const events: string[] = [];
      const result = run.driver({
        start: w.start,
        signal: w.controller.signal,
        env: {},
        executable: 'codex',
        emit: (e) => {
          events.push(JSON.stringify(e));
          run.onLine?.(JSON.stringify(e));
        }
      });
      w.ready();
      const ok = await result;
      return { code: ok ? 0 : 1, stdout: events.join('\n'), stderr: '', timedOut: false };
    });
    const initial = say(id, 'Check the project.');
    await waitForUpload(() => w.writes.find((frame) => frame.method === 'turn/start'));
    const correction = say(id, 'Only look at the tests.', { now: true });
    const frame = await waitForUpload(() => w.writes.find((f) => f.method === 'turn/steer'));
    assert.match(JSON.stringify(frame.params), /Only look at the tests/);
    const rows = (await db.egress({ limit: 2 })).filter((r) => r.purpose === 'chat');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].tools, true);
    assert.equal(rows[1].tools, true);
    w.send('item/completed', {
      ...ids,
      item: { id: 'mid', type: 'agentMessage', phase: 'commentary', text: 'Starting verification.' }
    });
    const accepted = Promise.withResolvers<void>();
    const voice = say(id, 'Focus on CI.', { spoken: true, onAccepted: () => accepted.resolve() });
    await accepted.promise;
    const joined = Promise.withResolvers<void>();
    const extra = say(id, 'Check unit tests too.', {
      now: true,
      onAccepted: () => joined.resolve()
    });
    await joined.promise;
    w.receive({ id: frame.id, result: { turnId: 'turn' } });
    for (const [i, text] of ['Focus on CI.', 'Check unit tests too.'].entries()) {
      const more = await waitForUpload(
        () => w.writes.filter((f) => f.method === 'turn/steer')[i + 1]
      );
      assert.ok(JSON.stringify(more.params).includes(text));
      w.receive({ id: more.id, result: { turnId: 'turn' } });
    }
    w.done();
    const [first, second, third, fourth] = await Promise.all([initial, correction, voice, extra]);
    assert.equal(third?.reply.id, first?.reply.id);
    assert.equal(fourth?.reply.id, first?.reply.id);
    assert.ok(first?.reply);
    assert.equal(second?.reply.id, first.reply.id);
    assert.equal(attempts, 1);
    const messages = (await getChat(id))!.messages;
    assert.deepEqual(
      messages.map((m) => m.role),
      ['you', 'you', 'you', 'you', 'uuli']
    );
    assert.equal(messages[1].trail?.posts?.[0].text, 'Starting verification.');
    assert.equal(messages[1].trail?.posts?.[0].after, messages[1].id);
    assert.deepEqual(
      messages[4].trail?.followUps?.map(({ line, delivery }) => ({ line, delivery })),
      messages.slice(1, 4).map((m) => ({ line: m.id, delivery: 'sent' }))
    );
    assert.equal(messages[4].trail?.decisions, undefined);
  }
);

test(
  'a live Team chat post reaches the same Codex turn once, without a Send now restart',
  { timeout: 12000 },
  async (t) => {
    const { useEmbedder, useReactor } = await import('@uuli/models');
    const { ownAxes } = await import('./fake-embed.ts');
    const { createChat, say, getChat, teamDeliveries, parentState, waiting, sendNow } =
      await import('../src/lib/server/chats.ts');
    const mem = await enable(true);
    await mem.setSetting('access', { ...settings, liveReads: true, liveWrites: true });
    useEmbedder(ownAxes());
    useReactor(async () => null);
    const { id } = await createChat({});
    const runId = crypto.randomUUID();
    await mem.db.query(
      "insert into workflow_runs(id,parent_chat_id,title,status,stages) values($1,$2,'Garden','running','[]')",
      [runId, id]
    );
    const w = wire();
    t.after(() => {
      useEmbedder(null);
      useReactor(null);
      w.stdout.end();
    });
    let attempts = 0;
    useCliRunner(async (run) => {
      if (!run.driver) return { code: 0, stdout: '', stderr: '', timedOut: false };
      attempts++;
      const events: string[] = [];
      const result = run.driver({
        start: w.start,
        signal: w.controller.signal,
        env: {},
        executable: 'codex',
        emit: (e) => {
          events.push(JSON.stringify(e));
          run.onLine?.(JSON.stringify(e));
        }
      });
      w.ready();
      const ok = await result;
      return { code: ok ? 0 : 1, stdout: events.join('\n'), stderr: '', timedOut: false };
    });
    const team = () => ({ run: runId, nonce: crypto.randomUUID() });
    const initial = say(id, 'Check the project.', { team: team() });
    await waitForUpload(() => w.writes.find((f) => f.method === 'turn/start'));
    assert.equal(parentState(id, runId), 'coordinating');
    assert.equal(parentState(id, 'another'), 'busy');
    const accepted = Promise.withResolvers<string>();
    const correction = say(id, 'Use dark mode.', { team: team(), onAccepted: accepted.resolve });
    const line = await accepted.promise;
    assert.equal(sendNow(id), false);
    assert.deepEqual(waiting(id).joinable, []);
    const frame = await waitForUpload(() => w.writes.find((f) => f.method === 'turn/steer'));
    assert.match(JSON.stringify(frame.params), /Use dark mode/);
    assert.equal(teamDeliveries(id, runId).get(line), 'sending');
    assert.equal(teamDeliveries(id, 'another').size, 0);
    w.receive({ id: frame.id, result: { turnId: 'turn' } });
    await waitForUpload(() => teamDeliveries(id, runId).get(line) === 'sent' || undefined);
    w.done();
    const [first, second] = await Promise.all([initial, correction]);
    assert.ok(first?.reply);
    assert.equal(first.reply.id, second?.reply.id);
    assert.equal(attempts, 1);
    const messages = (await getChat(id))!.messages;
    assert.equal(messages[2].trail?.followUps?.[0].line, line);
    assert.equal(
      (
        await mem.db.query(
          "select trail->>'teamDelivery' as delivery from chat_messages where id=$1",
          [line]
        )
      ).rows[0].delivery,
      'sent'
    );
    assert.equal(parentState(id, runId), 'idle');
  }
);
const exampleQuestion = {
  id: 'color',
  question: 'Choose a color?',
  options: [
    { label: 'Teal', description: 'Use the Dev accent' },
    { label: 'Purple', description: 'Use the release accent' }
  ]
};
test('Codex routes a typed answer to its current turn without answering unrelated requests', async () => {
  const w = wire();
  const seen: string[] = [];
  const result = codexApp({
    ...base,
    ask: async (questions) => {
      seen.push(questions[0].question);
      return [['Blue instead']];
    }
  })({ start: w.start, signal: w.controller.signal, env: {}, executable: 'codex', emit: () => {} });
  w.ready();
  const ask = (id: number, extra: object = {}) =>
    w.receive({
      id,
      method: 'item/tool/requestUserInput',
      params: { ...ids, itemId: 'q', questions: [exampleQuestion], ...extra }
    });
  ask(71, { turnId: 'stale' });
  ask(72, { questions: [{ ...exampleQuestion, isSecret: true }] });
  ask(73, { itemId: item.id });
  ask(74);
  await waitForUpload(() => w.writes.find((frame) => frame.id === 74));
  assert.deepEqual(seen, [exampleQuestion.question]);
  assert.deepEqual(w.writes.find((f) => f.id === 74)?.result, {
    answers: { color: { answers: ['Blue instead'] } }
  });
  for (const id of [71, 72, 73])
    assert.deepEqual(w.writes.find((f) => f.id === id)?.result, { answers: {} });
  w.done();
  assert.ok(await result);
});
test('Claude withdraws a question explicitly while its connection is still open', async () => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const { QUESTION_WITHDRAWN } = await import('../src/lib/server/ai/questions.ts');
  let reason: unknown;
  const { child, push } = await claudeWire((msg) => {
    if (msg.type === 'user')
      push({
        type: 'control_request',
        request_id: 'q1',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'AskUserQuestion',
          input: { questions: [exampleQuestion] },
          tool_use_id: 'ask1'
        }
      });
  });
  const run = claudeSdk({
    cwd: process.env.HOME!,
    input: JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Test' }] }
    }),
    system: 'Test',
    schema: null,
    local: false,
    ask: async (_, signal) => {
      const aborted = new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true })
      );
      push({ type: 'control_cancel_request', request_id: 'q1' });
      await aborted;
      reason = signal.reason;
      push({
        type: 'result',
        subtype: 'success',
        result: 'finished',
        is_error: false,
        session_id: 'fake'
      });
      return null;
    }
  });
  assert.ok(
    await run({
      signal: AbortSignal.timeout(5000),
      env: { HOME: process.env.HOME },
      executable: '/usr/local/bin/claude',
      start: () => child as unknown as ReturnType<DriverHost['start']>,
      emit: () => {}
    })
  );
  assert.equal(reason, QUESTION_WITHDRAWN);
});
test('Claude gets choices and a custom answer keyed by the original questions', async () => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const questions = [
    { ...exampleQuestion, multiSelect: true },
    { question: 'Which shape?', options: [] }
  ];
  const { child, push } = await claudeWire((msg) => {
    if (msg.type === 'user')
      push({
        type: 'control_request',
        request_id: 'q1',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'AskUserQuestion',
          input: { questions },
          tool_use_id: 'ask1'
        }
      });
    if (msg.type === 'control_response' && msg.response?.request_id === 'q1') {
      assert.deepEqual(msg.response.response.updatedInput, {
        questions,
        answers: { 'Choose a color?': 'Teal, Purple', 'Which shape?': 'Square' }
      });
      push({
        type: 'result',
        subtype: 'success',
        result: 'finished',
        is_error: false,
        session_id: 'fake'
      });
    }
  });
  const run = claudeSdk({
    cwd: process.env.HOME!,
    input: JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Test' }] }
    }),
    system: 'Test',
    schema: null,
    local: false,
    ask: async (qs) => {
      assert.equal(qs[0].multiple, true);
      return [['Teal', 'Purple'], ['Square']];
    }
  });
  assert.ok(
    await run({
      signal: AbortSignal.timeout(5000),
      env: { HOME: process.env.HOME },
      executable: '/usr/local/bin/claude',
      start(args) {
        assert.match(args?.join(' ') ?? '', /--tools[= ]AskUserQuestion/);
        return child as unknown as ReturnType<DriverHost['start']>;
      },
      emit: () => {}
    })
  );
});
test('a question requires complete answers, cannot save access, and cancel stops only its turn', async () => {
  const { askQuestions, rememberPermit } = await import('../src/lib/server/ai/permits.ts');
  const { questionsOf } = await import('../src/lib/server/ai/questions.ts');
  const questions = questionsOf('Codex', [exampleQuestion])!;
  assert.equal(questionsOf('Codex', [exampleQuestion, exampleQuestion]), null);
  assert.equal(questionsOf('Codex', [{ ...exampleQuestion, isSecret: true }]), null);
  let cancelled = 0;
  const call = openPermitCall({ ...scope, cancelQuestion: () => cancelled++ }, [], true);
  const ac = new AbortController();
  try {
    const ask = () => askQuestions(call, 'Codex', questions, ac.signal);
    const first = ask();
    const card = permitAsks().find((c) => c.questions)!;
    assert.equal(await rememberPermit(card.id, card.code), false);
    for (const invalid of [undefined, [], [[]], [['a', 'b']], [[' ']], [[42]]])
      assert.equal(answerPermit(card.id, card.code, true, undefined, undefined, invalid), false);
    assert.equal(answerPermit(card.id, 'wrong', false), false);
    assert.equal(answerPermit(card.id, card.code, true, undefined, undefined, [['Teal']]), true);
    assert.deepEqual(await first, [['Teal']]);
    assert.equal(cancelled, 0);
    const second = ask();
    const next = permitAsks().find((c) => c.questions)!;
    assert.equal(answerPermit(card.id, card.code, false), false);
    assert.ok(answerPermit(next.id, next.code, false));
    assert.equal(await second, null);
    assert.equal(cancelled, 1);
    const last = ask();
    ac.abort();
    assert.equal(await last, null);
    assert.equal(cancelled, 1);
    assert.ok(!permitAsks().some((c) => c.questions));
  } finally {
    closePermitCall(call);
  }
});

test('a chat without connectors can answer a Codex question on the same request', async () => {
  await enable(false);
  let checked = false;
  useCliRunner(async (run) => {
    const w = wire();
    assert.ok(run.args.includes('features.default_mode_request_user_input=true'));
    assert.ok(run.driver);
    const events: string[] = [];
    const done = run.driver({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: (e) => {
        events.push(JSON.stringify(e));
        run.onLine?.(JSON.stringify(e));
      }
    });
    w.ready();
    w.receive({
      id: 91,
      method: 'item/tool/requestUserInput',
      params: { ...ids, itemId: 'q', questions: [exampleQuestion] }
    });
    const card = await waitForUpload(() => permitAsks().find((c) => c.questions));
    assert.equal(card.chat, scope.chat);
    assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, [['Teal']]));
    const frame = await waitForUpload(() => w.writes.find((f) => f.id === 91));
    assert.deepEqual(frame.result, { answers: { color: { answers: ['Teal'] } } });
    w.done();
    assert.ok(await done);
    checked = true;
    return { code: 0, stdout: events.join('\n'), stderr: '', timedOut: false };
  });
  const result = await callAi({
    ...(await sealedAsk('chat', 'Help', 'Choose the style')),
    agent,
    permit: { ...scope, cancelQuestion: () => assert.fail('cancelled') },
    tools: false,
    schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
    ms: 5000
  });
  assert.ok(checked);
  assert.ok(result.ok);
  assert.deepEqual(permitAsks(), []);
});

const asyncItem = {
  id: 'choose',
  type: 'agentMessage',
  delivery: 'async',
  phase: 'final_answer',
  text: 'Which approach?',
  questions: [{ title: 'Which approach?', options: ['One', 'Two', 'Three'] }]
};

test('an async Codex choice is shown once and steered to the running turn', async () => {
  const w = wire();
  let count = 0;
  const result = codexApp({
    ...base,
    ask: async (questions) => {
      count++;
      assert.deepEqual(
        questions[0].choices.map((c) => c.label),
        asyncItem.questions[0].options
      );
      return [['Two']];
    }
  })({ start: w.start, signal: w.controller.signal, env: {}, executable: 'codex', emit: () => {} });
  w.ready();
  w.send('item/completed', { ...ids, turnId: 'other', item: { ...asyncItem, id: 'old' } });
  w.send('item/started', { ...ids, item: asyncItem });
  w.send('item/completed', { ...ids, item: asyncItem });
  w.send('item/completed', { ...ids, item: asyncItem });
  const frame = await waitForUpload(() => w.writes.find((f) => f.method === 'turn/steer'));
  assert.match(JSON.stringify(frame.params), /Two/);
  w.receive({ id: frame.id, result: { turnId: 'turn' } });
  w.done();
  assert.ok(await result);
  assert.equal(count, 1);
  assert.equal(w.writes.filter((f) => f.method === 'turn/start').length, 1);
});

test(
  'Codex EOF after turn completion invalidates its unanswered async card',
  { timeout: 5000 },
  async (t) => {
    const { askQuestions } = await import('../src/lib/server/ai/permits.ts');
    const call = openPermitCall(
      { ...scope, cancelQuestion: () => assert.fail('user did not cancel') },
      [],
      true
    );
    t.after(() => closePermitCall(call));
    const w = wire();
    const result = codexApp({
      ...base,
      ask: (questions, signal) => askQuestions(call, 'Codex', questions, signal)
    })({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: () => {}
    });
    w.ready();
    w.send('item/completed', { ...ids, item: asyncItem });
    w.done();
    const card = await waitForUpload(() => permitAsks().find((c) => c.questions));
    w.stdout.end();
    assert.equal(await result, false);
    assert.equal(answerPermit(card.id, card.code, true, undefined, undefined, [['Two']]), false);
    assert.equal(w.writes.filter((f) => f.method === 'turn/start').length, 1);
  }
);

test('an async Codex card outlives the provider turn and continues on the original thread', async () => {
  await enable(false);
  useCliRunner(async (run) => {
    const w = wire();
    const events: string[] = [];
    const done = run.driver!({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: (e) => {
        events.push(JSON.stringify(e));
        run.onLine?.(JSON.stringify(e));
      }
    });
    w.ready();
    w.send('item/completed', { ...ids, item: asyncItem });
    w.done();
    const card = await waitForUpload(() => permitAsks().find((c) => c.questions));
    assert.equal(card.chat, scope.chat);
    assert.equal(card.questions?.[0].question, 'Which approach?');
    assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, [['Custom approach']]));
    const start = await waitForUpload(() => w.writes.filter((f) => f.method === 'turn/start')[1]);
    const params = start.params as { threadId: string; input: unknown[]; outputSchema: unknown };
    assert.equal(params.threadId, ids.threadId);
    assert.ok(params.outputSchema);
    assert.match(JSON.stringify(params.input), /Custom approach/);
    assert.doesNotMatch(JSON.stringify(params.input), /Original request/);
    assert.equal(
      events.some((e) => e.includes('Which approach?')),
      false
    );
    w.receive({ id: start.id, result: { turn: { id: 'next' } } });
    const next = { threadId: 'thread', turnId: 'next' };
    w.send('turn/started', { ...next, turn: { id: 'next' } });
    w.send('item/completed', {
      ...next,
      item: { type: 'agentMessage', text: '{"answer":"Got it"}' }
    });
    w.send('turn/completed', { ...next, turn: { id: 'next', status: 'completed' } });
    assert.ok(await done);
    return { code: 0, stdout: events.join('\n'), stderr: '', timedOut: false };
  });
  const result = await callAi<{ answer: string }>({
    ...(await sealedAsk('chat', 'Help', 'Original request')),
    agent,
    permit: { ...scope, cancelQuestion: () => assert.fail('cancelled') },
    tools: false,
    schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
    ms: 5000
  });
  assert.ok(result.ok);
  assert.equal(result.value.answer, 'Got it');
  assert.deepEqual(permitAsks(), []);
});

test('a work session keeps profile tools and rejects stale or disabled approvals', async (t) => {
  const { mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { startSession, setSessionConnectors, stopSession } =
    await import('../src/lib/server/live/session.ts');
  const { connectedTurn } = await import('../src/lib/server/ai/chat-driver.ts');
  const db = await enable();
  projectHome = process.env.HOME!;
  const dir = join(projectHome, 'connected-project');
  mkdirSync(join(dir, '.git'), { recursive: true });
  const access = { ...settings, liveReads: true, liveWrites: true };
  await db.setSetting('access', access);
  t.after(() => {
    stopSession(scope.chat);
    projectHome = undefined;
  });
  const first = startSession(scope.chat, dir, access);
  assert.ok(first.ok);
  const call = openPermitCall({ ...scope, sessionId: first.session.id }, [], true);
  t.after(() => closePermitCall(call));
  assert.equal(await connectedTurn(call, agent), true);
  const plan = reviewTool(
    call,
    agent,
    undefined,
    { linear: { url: 'https://mcp.linear.app/mcp' } },
    undefined,
    true
  );
  assert.equal(await plan('linear', 'save_issue', { title: 'Example' }), false);
  assert.equal(await plan('other', 'get_issue', {}), false);
  const pending = plan('linear', 'get_issue', { id: 'TEST-1' });
  const card = await waitForUpload(() => permitAsks()[0]);
  assert.ok(setSessionConnectors(scope.chat, first.session.id, false));
  assert.ok(answerPermit(card.id, card.code, true));
  assert.equal(await pending, false);
  assert.equal(await connectedTurn(call, agent), false);
  assert.ok(setSessionConnectors(scope.chat, first.session.id, true));
  assert.equal(await connectedTurn(call, agent), true);
  stopSession(scope.chat);
  assert.ok(startSession(scope.chat, dir, access).ok);
  assert.equal(await connectedTurn(call, agent), false);
});

const autoResponse = {
  approvalPolicy: 'on-request',
  approvalsReviewer: 'auto_review',
  sandbox: { type: 'workspaceWrite', networkAccess: true, writableRoots: ['/tmp'] }
};
function assertCodexAuto(params: Record<string, unknown>) {
  assert.equal(params.approvalPolicy, 'on-request');
  assert.equal(params.approvalsReviewer, 'auto_review');
  assert.equal(params.sandbox, 'workspace-write');
  assert.ok(!('config' in params));
}

test('Codex resumes a trusted thread with current input, falls back before sending and never retries work', async () => {
  for (const scenario of ['resume', 'missing', 'mismatch', 'manual']) {
    const w = wire();
    let accepted = '';
    const result = codexApp({
      ...base,
      prompt: 'sealed history and question',
      images: ['new.png'],
      native: {
        trusted: true,
        provider: 'codex',
        folder: base.cwd,
        current: () => true,
        thread: {
          resume: 'thread',
          prompt: 'new question',
          accept(id) {
            accepted = id;
          },
          async finish() {}
        },
        command: async () => false,
        review: async () => {},
        connection: () => false,
        addConnection: () => false
      }
    })({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: () => {}
    });
    w.receive({ id: 0, result: {} });
    w.receive({ id: 1, result: { config: {} } });
    if (scenario === 'missing') w.receive({ id: 2, error: { message: 'missing rollout' } });
    w.receive({
      id: 2,
      result: {
        ...autoResponse,
        approvalsReviewer: scenario === 'manual' ? 'user' : 'auto_review',
        cwd: base.cwd,
        thread: { id: scenario === 'mismatch' ? 'other' : 'thread' }
      }
    });
    const allowed = scenario === 'resume' || scenario === 'missing';
    if (allowed) {
      w.receive({ id: 3, result: { turn: { id: 'turn' } } });
      w.send('turn/started', { ...ids, turn: { id: 'turn' } });
      w.done();
    }
    assert.equal(await result, allowed);
    for (const request of w.writes.filter(
      (r) => r.method === 'thread/resume' || r.method === 'thread/start'
    )) {
      assertCodexAuto(request.params as Record<string, unknown>);
    }
    assert.equal(w.writes.filter((r) => r.method === 'thread/resume').length, 1);
    assert.equal(
      w.writes.filter((r) => r.method === 'thread/start').length,
      scenario === 'missing' ? 1 : 0
    );
    const starts = w.writes.filter((r) => r.method === 'turn/start');
    assert.equal(starts.length, allowed ? 1 : 0);
    if (allowed) {
      assert.equal(accepted, 'thread');
      assert.match(JSON.stringify(starts), /new.png/);
      assert.equal(JSON.stringify(starts).includes('sealed history'), scenario === 'missing');
    }
  }
});

test('a Codex parent launched before its team gets a fresh tool list and full prompt', async (t) => {
  const { developerThread, threadKey } = await import('#lib/server/ai/developer-thread.ts');
  const { localCatalog } = await import('#lib/server/ai/local-catalog.ts');
  const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
  const mem = await enable(false);
  const access = { ...settings, liveReads: true };
  await mem.setSetting('access', access);
  const chat = crypto.randomUUID();
  await mem.db.query("insert into chats(id,title) values($1,'Orchard')", [chat]);
  const list = async (parent = false) => {
    const turn = openTurn({
      agent,
      access,
      chat,
      firstLine: 1,
      now: new Date(),
      ...(parent
        ? {
            list: {
              chat,
              line: crypto.randomUUID(),
              own: { text: '', sentences: [], quoted: [] },
              done: []
            }
          }
        : {})
    })!;
    t.after(() => closeTurn(turn));
    turn.canStartChats = true;
    return (await localCatalog(turn))!;
  };
  const open = () =>
    developerThread(
      chat,
      ['grant'],
      'last',
      'last',
      'history and request',
      '',
      () => true,
      () => {},
      { mode: 'auto', codexProfile: 'fixture' }
    );
  const before = await list();
  const names = before.spec.tools.map((tool) => tool.name);
  assert.ok(!names.includes('check_workers'));
  const thread = await open();
  const prior = crypto.randomUUID();
  thread.bindCodexTools!(names);
  assert.ok(await thread.recordCodex!(prior));
  thread.accept(prior);
  await thread.finish();
  assert.doesNotMatch(JSON.stringify(await mem.getSetting(threadKey(chat))), /handoff_status/);
  const same = await open();
  assert.equal(same.resume, prior);
  assert.ok(same.bindCodexTools!(names.toReversed()));

  await mem.db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages) values ($1,$2,'Orchard','running','[]')",
    [crypto.randomUUID(), chat]
  );
  const catalog = await list(true);
  assert.equal(
    catalog.spec.tools.find((tool) => tool.name === 'check_workers')?.deferLoading,
    false
  );
  const w = wire();
  const run = codexApp({
    ...base,
    prompt: 'Full history and latest message',
    catalog,
    native: {
      trusted: true,
      provider: 'codex',
      folder: base.cwd,
      current: () => true,
      command: async () => false,
      review: async () => {},
      connection: () => false,
      addConnection: () => false,
      thread: await open()
    }
  })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: () => {}
  });
  w.receive({ id: 0, result: {} });
  w.receive({ id: 1, result: { config: {} } });
  w.receive({
    id: 2,
    result: { ...autoResponse, cwd: base.cwd, thread: { id: 'thread', ephemeral: true } }
  });
  w.receive({ id: 3, result: { turn: { id: 'turn' } } });
  w.send('turn/started', { ...ids, turn: { id: 'turn' } });
  w.done();
  assert.equal(await run, true);
  assert.ok(!w.writes.some((f) => f.method === 'thread/resume' || f.method === 'thread/unarchive'));
  const start = w.writes.find((f) => f.method === 'thread/start');
  assert.match(JSON.stringify(start?.params), /check_workers/);
  assert.match(
    JSON.stringify(w.writes.find((f) => f.method === 'turn/start')),
    /Full history and latest message/
  );
});

test('only sandboxed Codex requests the Keychain exception with connected tools on', async (t) => {
  const { openTurn } = await import('../src/lib/server/live/turn.ts');
  const { openHistory } = await import('#lib/server/diagnostic-store.ts');
  const { withHistory } = await import('#lib/server/diagnostics.ts');
  const history = openHistory(process.env.HOME! + '/keychain-diagnostic');
  t.after(() => history.close());
  await enable(true, true);
  assert.equal((await chatPreview(agent))?.keychain, true);
  for (const trusted of [true, false]) {
    const live = openTurn({
      agent,
      access: { ...settings, liveReads: true },
      mode: 'auto',
      chat: scope.chat,
      firstLine: 1,
      now: new Date()
    });
    assert.ok(live);
    if (trusted)
      live.native = {
        trusted,
        provider: 'codex',
        folder: base.cwd,
        current: () => true,
        command: async () => false,
        review: async () => {},
        connection: () => false,
        addConnection: () => false
      };
    const w = wire();
    let requested: boolean | undefined;
    useCliRunner(async (run) => {
      requested = run.codexKeychain;
      assert.equal(!!run.native, trusted);
      assert.equal(run.args.includes('apps'), !trusted);
      assert.ok(run.driver);
      const events: string[] = [];
      const started = run.driver({
        start: w.start,
        signal: w.controller.signal,
        env: {},
        executable: 'codex',
        emit: (event) => events.push(JSON.stringify(event))
      });
      if (trusted) {
        w.receive({ id: 0, result: {} });
        w.receive({ id: 1, result: { config: { mcp_servers: { sample: {} } } } });
        w.receive({
          id: 2,
          result: { thread: { id: 'thread', ephemeral: false }, ...autoResponse, cwd: base.cwd }
        });
        w.receive({ id: 3, result: { turn: { id: 'turn' } } });
        w.send('turn/started', { ...ids, turn: { id: 'turn' } });
      } else w.ready(false);
      w.done();
      assert.ok(await started);
      return { code: 0, stdout: events.join('\n'), stderr: '', timedOut: false };
    });
    const result = await withHistory(history, async () =>
      callAi({
        ...(await sealedAsk('chat', 'Help', 'List the projects')),
        agent,
        live,
        permit: scope,
        tools: true,
        ms: 5000
      })
    );
    assert.equal(requested, !trusted);
    assert.ok(w.writes.some((frame) => frame.method === 'turn/start'));
    assert.ok(result.ok);
  }
  assert.deepEqual(
    history
      .read(0)
      .filter((r) => r.event === 'ai.sent')
      .map((r) => 'keychain' in r.data && r.data.keychain),
    [false, true]
  );
});

test('trusted Codex sets the selected mode over profile defaults and keeps local servers and the exact checkout', async () => {
  for (const scenario of [
    'ok',
    'wrong-folder',
    'wrong-sandbox',
    'wrong-policy',
    'manual',
    'ask',
    'plan',
    'plan-auto'
  ] as const) {
    const reviewMode =
      scenario === 'plan-auto'
        ? 'plan'
        : scenario === 'plan' || scenario === 'ask'
          ? scenario
          : undefined;
    const allowed = scenario === 'ok' || scenario === 'plan' || scenario === 'ask';
    const w = wire();
    const events: unknown[] = [];
    let auto = false;
    let cards = 0;
    const result = codexApp({
      ...base,
      catalog: {
        spec: {
          type: 'namespace',
          name: 'uuli_local',
          description: '',
          tools: [
            {
              type: 'function',
              name: 'run_command',
              description: '',
              inputSchema: {},
              deferLoading: true
            }
          ]
        },
        call: async () => assert.fail('Never replay a shell request')
      },
      providerTools: true,
      native: {
        trusted: true,
        reviewMode,
        provider: 'codex',
        folder: base.cwd,
        current: () => true,
        autoCommands: () => auto,
        command: async () => {
          cards++;
          return false;
        },
        review: async () => {},
        connection: () => false,
        addConnection: () => false
      }
    })({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: (e) => events.push(e)
    });
    w.receive({ id: 0, result: {} });
    w.receive({
      id: 1,
      result: {
        config: {
          approval_policy: 'untrusted',
          approvals_reviewer: 'user',
          mcp_servers: { project: { command: 'fixture', env: { KEY: 'never echo' } } }
        }
      }
    });
    w.receive({
      id: 2,
      result: {
        thread: { id: 'thread', ephemeral: false },
        ...autoResponse,
        ...(reviewMode && scenario !== 'plan-auto'
          ? { approvalsReviewer: 'user', sandbox: { type: 'readOnly', networkAccess: false } }
          : {}),
        cwd: scenario === 'wrong-folder' ? '/elsewhere' : base.cwd,
        ...(scenario === 'wrong-sandbox' ? { sandbox: { type: 'dangerFullAccess' } } : {}),
        ...(scenario === 'wrong-policy' ? { approvalPolicy: 'never' } : {}),
        ...(scenario === 'manual' ? { approvalsReviewer: 'user' } : {})
      }
    });
    if (allowed) {
      w.receive({ id: 3, result: { turn: { id: 'turn' } } });
      w.send('turn/started', { ...ids, turn: { id: 'turn' } });
      if (scenario === 'ask') {
        async function command(id: number, extra = {}) {
          w.receive({
            id,
            method: 'item/commandExecution/requestApproval',
            params: {
              ...ids,
              itemId: String(id),
              command: 'private fixture',
              cwd: base.cwd,
              ...extra
            }
          });
          const response = await waitForUpload(() => w.writes.find((f) => f.id === id));
          assert.deepEqual(response.result, { decision: 'decline' });
        }
        await command(101);
        assert.equal(cards, 1);
        auto = true;
        await command(102, { cwd: base.cwd + '/subfolder' });
        assert.equal(cards, 1);
        const notice = w.writes.find((f) => f.method === 'turn/steer');
        assert.ok(notice);
        assert.match(JSON.stringify(notice.params), /uuli_local.run_command/);
        assert.doesNotMatch(JSON.stringify(notice.params), /private fixture/);
        w.receive({ id: notice.id, result: { turnId: 'turn' } });
        await command(103, { networkApprovalContext: { host: 'example.test', protocol: 'https' } });
        await command(104, { additionalPermissions: { network: { enabled: true } } });
        await command(105, { approvalId: 'retry' });
        await command(106, { cwd: '/elsewhere' });
        assert.equal(cards, 5);
        auto = false;
        await command(107);
        assert.equal(cards, 6);
      }
      w.done();
    }
    assert.equal(await result, allowed);
    const params = w.writes.find((r) => r.method === 'thread/start')?.params as Record<
      string,
      unknown
    >;
    assert.equal(params.ephemeral, true, 'a turn without a durable link must not leave a rollout');
    if (reviewMode) {
      assert.equal(params.approvalsReviewer, 'user');
      assert.equal(params.sandbox, 'read-only');
      assert.equal(params.approvalPolicy, 'on-request');
    } else assertCodexAuto(params);
    assert.equal(
      w.writes.some((r) => r.method === 'turn/start'),
      allowed
    );
    assert.doesNotMatch(JSON.stringify([events, w.writes]), /never echo/);
  }
});

test('native Codex requires the reviewed workspace and reports reviews without command output', async () => {
  for (const variant of ['ok', 'wrong-folder', 'wide-access', 'no-review'] as const) {
    const w = wire();
    const events: unknown[] = [];
    const reviews: string[] = [];
    const progress: unknown[] = [];
    const result = codexApp({
      ...base,
      native: {
        provider: 'codex',
        progress: (id, detail) => progress.push({ id, detail }),
        folder: base.cwd,
        current: () => true,
        command: async () => false,
        review: async (d) => {
          reviews.push(d);
        },
        connection: () => false,
        addConnection: () => false
      }
    })({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: (e) => events.push(e)
    });
    w.receive({ id: 0, result: {} });
    w.receive({
      id: 1,
      result: {
        config: {
          features: { tool_call_mcp_elicitation: true, unified_exec: true, shell_tool: true },
          apps: { _default: { approvals_reviewer: 'user', default_tools_approval_mode: 'prompt' } },
          shell_environment_policy: { inherit: 'all' }
        }
      }
    });
    w.receive({
      id: 2,
      result: {
        cwd: variant === 'wrong-folder' ? '/other' : base.cwd,
        thread: { id: 'thread', ephemeral: true },
        approvalPolicy: 'on-request',
        approvalsReviewer: variant === 'no-review' ? 'user' : 'auto_review',
        sandbox: {
          type: 'workspaceWrite',
          networkAccess: variant === 'wide-access',
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true,
          writableRoots: []
        }
      }
    });
    if (variant !== 'ok') {
      assert.equal(await result, false);
      assert.ok(!w.writes.some((r) => r.method === 'turn/start'));
      continue;
    }
    w.receive({ id: 3, result: { turn: { id: 'turn' } } });
    w.send('turn/started', { ...ids, turn: { id: 'turn' } });
    // A Codex decline has no free text slot. The explanation belongs only
    // to the matching active turn, with no replay or duplicate card.
    for (const [id, turnId, environmentId] of [
      [101, 'stale', 'other'],
      [102, 'turn', 'other'],
      [103, 'turn', 'other'],
      [104, 'turn', 'local']
    ] as const) {
      w.receive({
        id,
        method: 'item/commandExecution/requestApproval',
        params: { ...ids, turnId, itemId: 'item' + id, command: 'private fixture', environmentId }
      });
      const response = await waitForUpload(() => w.writes.find((frame) => frame.id === id));
      assert.deepEqual(response.result, { decision: 'decline' });
      const notices = w.writes.filter((frame) => frame.method === 'turn/steer');
      assert.equal(notices.length, id === 101 ? 0 : 1);
      if (id === 102) {
        const params = notices[0].params as { expectedTurnId: string; input: { text: string }[] };
        assert.equal(params.expectedTurnId, 'turn');
        assert.match(params.input[0].text, /Blocked before approval by Uuli.*environment/);
        assert.doesNotMatch(params.input[0].text, /private fixture/);
        w.receive({ id: notices[0].id, result: { turnId: 'turn' } });
      }
    }
    w.send('item/autoApprovalReview/completed', {
      ...ids,
      review: { status: 'approved', rationale: 'hidden details' }
    });
    w.send('item/completed', {
      ...ids,
      item: {
        id: 'a',
        type: 'commandExecution',
        exitCode: 0,
        command: 'hidden command',
        aggregatedOutput: 'hidden result'
      }
    });
    w.done();
    assert.equal(await result, true);
    assert.deepEqual(reviews, ['allowed']);
    assert.deepEqual(progress.at(-1), {
      id: 'a',
      detail: { command: 'hidden command', output: 'hidden result', exit: 0 }
    });
    assert.doesNotMatch(JSON.stringify(events), /hidden/);
    assert.ok(JSON.stringify(events).includes('command_execution'));
  }
});

test('trusted Claude keeps the selected mode and local settings on start and resume', async () => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const id = '12345678-1234-4234-8234-123456789012';
  const cwd = process.env.HOME!;
  for (const scenario of ['start', 'resume', 'manual', 'ask', 'plan'] as const) {
    const mode = scenario === 'ask' ? 'default' : scenario === 'plan' ? 'plan' : 'auto';
    const resume = scenario !== 'start';
    let requested = false;
    let unavailable = '';
    let accepted = '',
      sent = '';
    let args: string[] = [];
    const input = (content: string) =>
      JSON.stringify({ type: 'user', message: { role: 'user', content } });
    const { child, stdout, push } = await claudeWire(
      (msg) => {
        if (msg.type === 'user') {
          sent = msg.message.content;
          push({
            type: 'system',
            subtype: 'init',
            session_id: id,
            cwd,
            permissionMode: scenario === 'manual' ? 'default' : mode,
            mcp_servers: []
          });
          if (scenario === 'plan') {
            push({
              type: 'control_request',
              request_id: 'plan-exit',
              request: {
                subtype: 'can_use_tool',
                tool_name: 'ExitPlanMode',
                input: {},
                tool_use_id: 'exit'
              }
            });
            return;
          }
        }
        if (
          msg.type === 'user' ||
          (msg.type === 'control_response' && msg.response.request_id === 'plan-exit')
        ) {
          if (scenario === 'plan')
            assert.match(JSON.stringify(msg), /Switch to Ask mode & continue/);
          push({
            type: 'result',
            subtype: 'success',
            result: 'finished',
            is_error: false,
            session_id: id
          });
        }
      },
      {},
      true
    );
    const run = claudeSdk({
      cwd,
      system: 'fixture',
      schema: null,
      local: false,
      providerTools: true,
      requestAskMode: () => {
        requested = true;
      },
      input: input('full conversation'),
      resumeInput: input('follow-up'),
      native: {
        reviewMode: scenario === 'plan' || scenario === 'ask' ? scenario : undefined,
        trusted: true,
        provider: 'claude',
        folder: cwd,
        current: () => true,
        unavailable: (message) => {
          unavailable = message;
        },
        thread: {
          resume: resume ? id : undefined,
          prompt: 'follow-up',
          accept(key) {
            accepted = key;
          },
          async finish() {}
        },
        command: async () => false,
        review: async () => {},
        connection: () => false,
        addConnection: () => false
      }
    });
    const ok = await run({
      signal: AbortSignal.timeout(4000),
      env: { HOME: cwd, CLAUDE_CONFIG_DIR: cwd },
      executable: '/usr/local/bin/claude',
      start: (command) => {
        args = command ?? [];
        return child as unknown as ReturnType<DriverHost['start']>;
      },
      emit: () => {}
    });
    stdout.end();
    child.emit('exit', 0);
    assert.ok(
      args.includes('--permission-mode=' + mode) ||
        args[args.indexOf('--permission-mode') + 1] === mode
    );
    assert.equal(requested, scenario === 'plan');
    assert.equal(ok, scenario !== 'manual');
    assert.equal(unavailable.includes('selected mode'), !ok);
    if (!ok) continue;
    assert.equal(accepted, id);
    assert.equal(sent, resume ? 'follow-up' : 'full conversation');
    assert.equal(
      args.includes('--resume=' + id) || (args.includes('--resume') && args.includes(id)),
      resume
    );
    assert.ok(!args.includes('--strict-mcp-config') && !args.includes('--no-session-persistence'));
  }
});

test('Claude holds the prompt until the selected sign-in matches, with one check for a missing SDK identity', async () => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const { claudeChatIdentity } = await import('../src/lib/server/agent-tools.ts');
  const email = 'fixture@example.invalid';
  for (const [sdk, second, ok] of [
    [email.toUpperCase(), email, true],
    ['another@example.invalid', email, false],
    [undefined, email, true],
    [undefined, 'another@example.invalid', false],
    [undefined, undefined, false]
  ] as const) {
    let checks = 0;
    let sent = 0;
    const confirm = Promise.withResolvers<void>();
    useCliRunner(async (run) => {
      assert.deepEqual(run.args, ['auth', 'status', '--json']);
      assert.equal(run.input, '');
      const account = ++checks === 1 ? email : second;
      if (checks === 2) await confirm.promise;
      return {
        code: 0,
        timedOut: false,
        stdout: JSON.stringify({ loggedIn: !!account, email: account }),
        stderr: ''
      };
    });
    const verifyClaude = await claudeChatIdentity({ cli: 'claude' });
    assert.ok(verifyClaude);
    const { child, push, stdout } = await claudeWire(
      (msg) => {
        if (msg.type !== 'user') return;
        sent++;
        push({
          type: 'result',
          subtype: 'success',
          result: 'ok',
          is_error: false,
          session_id: 'fake'
        });
      },
      { email: sdk }
    );
    const run = claudeSdk({
      cwd: process.env.HOME!,
      system: 'fixture',
      schema: null,
      local: false,
      input: JSON.stringify({ type: 'user', message: { role: 'user', content: 'private fixture' } })
    });
    const events: Record<string, unknown>[] = [];
    const answer = run({
      signal: AbortSignal.timeout(4000),
      env: { HOME: process.env.HOME },
      executable: '/usr/local/bin/claude',
      start: () => child as unknown as ReturnType<DriverHost['start']>,
      emit: (event) => events.push(event),
      verifyClaude
    });
    if (!sdk) {
      await new Promise((r) => setImmediate(r));
      assert.equal(sent, 0);
      confirm.resolve();
    }
    assert.equal(await answer, ok);
    if (!ok) assert.deepEqual(events, [{ type: 'error', error: 'sign-in' }]);
    assert.equal(sent, ok ? 1 : 0);
    assert.equal(checks, sdk ? 1 : 2);
    stdout.end();
    child.emit('exit', 0);
  }
});

test('Claude SDK keeps only the failure category from stderr or a terminal result', async () => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const { DriverSummary } = await import('../src/lib/server/ai/driver-summary.ts');
  const secret = 'private-fixture@example.invalid';
  for (const source of ['stderr', 'result', 'assistant'] as const) {
    const stderr = new PassThrough();
    const { child, push, stdout } = await claudeWire((msg) => {
      if (msg.type !== 'user') return;
      if (source === 'stderr') {
        stderr.write('error: unknown option --eff');
        stderr.write('ort ' + secret);
        stdout.end();
        child.emit('exit', 1);
        return;
      }
      if (source === 'assistant')
        push({
          type: 'assistant',
          error: 'authentication_failed',
          message: { content: [{ type: 'text', text: secret }] }
        });
      push({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: [source === 'result' ? 'Unknown model fable ' + secret : secret]
      });
    });
    const summary = new DriverSummary();
    const run = claudeSdk({
      cwd: process.env.HOME!,
      system: 'fixture',
      schema: null,
      local: false,
      input: JSON.stringify({ type: 'user', message: { role: 'user', content: 'fixture' } })
    });
    const events: Record<string, unknown>[] = [];
    await run({
      signal: AbortSignal.timeout(4000),
      env: { HOME: process.env.HOME },
      executable: 'claude',
      start: () => Object.assign(child, { stderr }) as unknown as ReturnType<DriverHost['start']>,
      emit: (e) => {
        events.push(e);
        summary.add(e);
      }
    });
    assert.ok(!JSON.stringify(events).includes(secret));
    assert.ok(
      summary
        .stdout()
        .includes(
          source === 'stderr' ? 'claude-effort' : source === 'result' ? 'claude-model' : 'sign-in'
        )
    );
    if (source !== 'stderr') {
      stdout.end();
      child.emit('exit', 0);
    }
  }
});

test('Claude chat uses the ordinary sandbox without a confirmed default account', async () => {
  const { claudeChatIdentity } = await import('../src/lib/server/agent-tools.ts');
  for (const data of [{ loggedIn: false }, { loggedIn: true }, {}]) {
    useCliRunner(async () => ({
      code: 0,
      timedOut: false,
      stdout: JSON.stringify(data),
      stderr: ''
    }));
    assert.equal(await claudeChatIdentity({ cli: 'claude' }), undefined);
  }
});

test('Codex quota replies and account notifications stay out of chat events', async () => {
  const { observePlan, planUsage } = await import('../src/lib/server/ai/plan-usage.ts');
  const login = { cli: 'codex' as const, profileDir: 'fictional-window' };
  const w = wire();
  const events: unknown[] = [];
  const run = codexApp({ ...base, plan: observePlan(login) })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => events.push(e)
  });
  w.ready();
  await new Promise((resolve) => setImmediate(resolve));
  const query = w.writes.find((f) => f.method === 'account/rateLimits/read');
  assert.ok(query);
  w.receive({
    id: query.id,
    result: { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 10080 } } }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(planUsage(login)?.week?.left, 90);
  w.send('account/rateLimits/updated', {
    rateLimits: { limitId: 'codex', secondary: { usedPercent: 33, windowDurationMins: 10080 } }
  });
  w.done();
  assert.equal(await run, true);
  assert.equal(planUsage(login)?.week?.left, 67);
  assert.doesNotMatch(JSON.stringify(events), /rateLimits|usedPercent/);
});

test('Claude fallback uses the last main message including cache, never summed session totals', async () => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const { observePlan, planUsage } = await import('../src/lib/server/ai/plan-usage.ts');
  const login = { cli: 'claude' as const, profileDir: 'fictional-windows' };
  const events: Record<string, unknown>[] = [];
  const { child, stdout, push } = await claudeWire((msg) => {
    if (msg.type === 'control_request' && msg.request.subtype === 'get_usage') {
      assert.equal(msg.request.skip_behaviors, true);
      push({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: msg.request_id,
          response: {
            rate_limits_available: true,
            rate_limits: { five_hour: { utilization: 48 }, seven_day: { utilization: 15 } }
          }
        }
      });
      return;
    }
    if (msg.type !== 'user') return;
    for (const [input_tokens, parent_tool_use_id] of [
      [7, null],
      [40, null],
      [200, 'child']
    ]) {
      push({
        type: 'assistant',
        parent_tool_use_id,
        message: {
          role: 'assistant',
          model: 'test-model',
          content: [{ type: 'text', text: 'done' }],
          usage: {
            input_tokens,
            cache_creation_input_tokens: 10,
            cache_read_input_tokens: 50,
            output_tokens: 3
          }
        }
      });
    }
    push({
      type: 'result',
      subtype: 'success',
      result: 'done',
      is_error: false,
      session_id: 'fake',
      usage: { input_tokens: 99999 },
      modelUsage: { 'test-model': { contextWindow: 200000 } }
    });
  });
  const ok = await claudeSdk({
    plan: observePlan(login),
    cwd: process.env.HOME!,
    system: 'test',
    input: JSON.stringify({ type: 'user', message: { role: 'user', content: 'test' } }),
    schema: null,
    local: false
  })({
    signal: AbortSignal.timeout(5000),
    env: { HOME: process.env.HOME },
    executable: '/usr/local/bin/claude',
    start: () => child as unknown as ReturnType<DriverHost['start']>,
    emit: (event) => events.push(event)
  });
  assert.ok(ok);
  assert.equal(planUsage(login)?.week?.left, 85);
  assert.equal(planUsage(login)?.fiveHours?.left, 52);
  assert.doesNotMatch(JSON.stringify(events), /rate_limits|utilization/);
  assert.ok(
    events.some((e) => e.type === 'context.window' && e.used === 103 && e.limit === 200000)
  );
  stdout.end();
  child.emit('exit', 0);
});

test('Codex window uses the latest call, then drops estimates across a provider compaction', async () => {
  const w = wire();
  const events: Record<string, unknown>[] = [];
  const run = codexApp({ ...base, prompt: 'map!test', backgroundBytes: 4 })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => events.push(e)
  });
  w.ready(false);
  function update() {
    w.send('thread/tokenUsage/updated', {
      ...ids,
      tokenUsage: {
        total: { totalTokens: 2000 },
        last: { totalTokens: 100, outputTokens: 10 },
        modelContextWindow: 1000
      }
    });
  }
  update();
  w.send('thread/compacted', { ...ids });
  update();
  w.send('turn/completed', { ...ids, turn: { id: 'turn', status: 'completed' } });
  assert.ok(await run);
  const windows = events.filter((e) => e.type === 'context.window');
  assert.equal(windows[0].used, 100);
  assert.deepEqual(windows[0].categories, {
    messages: 11,
    background: 1,
    instructions: 1,
    other: 87
  });
  assert.equal(windows[1].categories, undefined);
});

test('Claude keeps summary counts without names, deferred tools, free space or extra API requests', async () => {
  const { claudeSdk } = await import('../src/lib/server/ai/claude-sdk.ts');
  const events: Record<string, unknown>[] = [];
  const { child, stdout, push } = await claudeWire((msg) => {
    if (msg.type === 'control_request' && msg.request.subtype === 'get_context_usage') {
      assert.equal(msg.request.detail, 'summary');
      push({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: msg.request_id,
          response: {
            totalTokens: 100,
            rawMaxTokens: 1000,
            maxTokens: 900,
            memoryFiles: [{ path: 'private-file' }],
            categories: [
              { kind: 'used', id: 'messages', tokens: 50 },
              { kind: 'used', id: 'system_tools', tokens: 10 },
              { kind: 'used', id: 'mcp_tools', tokens: 20 },
              { kind: 'used', id: 'memory_files', tokens: 10 },
              { kind: 'used', id: 'unknown', name: 'private-label', tokens: 10 },
              { kind: 'free', tokens: 800 },
              { kind: 'buffer', tokens: 100 },
              { kind: 'deferred', tokens: 900 }
            ]
          }
        }
      });
    }
    if (msg.type === 'user')
      push({
        type: 'result',
        subtype: 'success',
        result: 'done',
        is_error: false,
        session_id: 'fake'
      });
  });
  const ok = await claudeSdk({
    cwd: process.env.HOME!,
    system: 'test',
    input: JSON.stringify({ type: 'user', message: { role: 'user', content: 'test' } }),
    schema: null,
    local: false
  })({
    signal: AbortSignal.timeout(5000),
    env: { HOME: process.env.HOME },
    executable: '/usr/local/bin/claude',
    start: () => child as unknown as ReturnType<DriverHost['start']>,
    emit: (e) => events.push(e)
  });
  stdout.end();
  child.emit('exit', 0);
  assert.ok(ok);
  assert.deepEqual(
    events.find((e) => e.type === 'context.window'),
    {
      type: 'context.window',
      used: 100,
      limit: 1000,
      reserve: 100,
      categories: { messages: 50, tools: 30, files: 10, other: 10 }
    }
  );
  assert.doesNotMatch(JSON.stringify(events), /private-file|private-label/);
});

test('only plain Codex updates permit a follow-up on the same live thread', async () => {
  const { beginThread } = await import('../src/lib/server/ai/continuity.ts');
  for (const [type, extra, allowed] of [
    ['agentMessage', { phase: 'commentary' }, true],
    ['agentMessage', { delivery: 'async' }, false],
    ['commandExecution', {}, false]
  ] as const) {
    const w = wire();
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const profileDir = mkdtempSync(join(process.env.HOME!, 'updates-'));
    writeFileSync(join(profileDir, 'auth.json'), '{}');
    const lease = beginThread(
      'updates',
      w.controller.signal,
      mkdtempSync(join(profileDir, 'chat-')),
      () => assert.fail(),
      {
        agent: { cli: 'codex', profileDir },
        context: {},
        prompt: 'Question: test',
        question: 'test',
        turns: []
      }
    );
    const result = codexApp({ ...base, lease })({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: process.execPath,
      emit: () => {}
    });
    w.ready(false);
    w.send('item/completed', {
      ...ids,
      item: { id: 'intermediate', type, text: 'A public update.', ...extra }
    });
    w.send('item/completed', { ...ids, item: { type: 'agentMessage', text: 'Done' } });
    w.send('thread/tokenUsage/updated', {
      ...ids,
      tokenUsage: { total: { inputTokens: 18, outputTokens: 3 } }
    });
    w.send('turn/completed', { ...ids, turn: { id: 'turn', status: 'completed' } });
    assert.ok(await result);
    assert.equal(lease.possible, allowed);
    lease.finish();
  }
});

const pixel =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
test('Codex emits safe live image steps, filtering stale, failed and duplicate images', async () => {
  const { AnswerProgress } = await import('../src/lib/server/chat-progress.ts');
  const progress = new AnswerProgress('Make an image', []);
  progress.asking('codex', true);
  const w = wire(),
    images: Buffer[] = [],
    events: string[] = [];
  const run = codexApp({ ...base, onGeneratedImage: (bytes) => images.push(bytes) })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => {
      events.push(JSON.stringify(e));
      progress.line(e);
      if (e.type === 'item.started')
        assert.equal(progress.view().steps.at(-1)?.text, 'Generating an image');
    }
  });
  w.ready(false);
  for (const [i, type] of ['Extension', 'imageGeneration', 'image_generation_call'].entries()) {
    const item = {
      id: 'img' + i,
      type,
      kind: 'image_gen.generation',
      savedPath: '/tmp/untrusted.png',
      revisedPrompt: 'private fixture'
    };
    w.send('item/started', { ...ids, item });
    const completed = {
      ...item,
      status: 'completed',
      result: i ? 'data:image/png;base64,' + pixel : pixel
    };
    w.send('item/completed', { ...ids, turnId: 'old', item: { ...completed, id: 'late' } });
    w.send('item/completed', { ...ids, item: completed });
    w.send('item/completed', { ...ids, item: completed });
  }
  for (const [id, status, result] of [
    ['bad', 'completed', '!!!='],
    ['failed', 'failed', pixel],
    ['svg', 'completed', Buffer.from('<svg/>').toString('base64')]
  ]) {
    w.send('item/completed', { ...ids, item: { id, status, result, type: 'imageGeneration' } });
  }
  w.done();
  assert.equal(await run, true);
  assert.equal(
    (w.writes.find((x) => x.method === 'thread/start')!.params as { ephemeral: boolean }).ephemeral,
    true
  );
  assert.ok(!w.writes.some((x) => x.method === 'thread/archive'));
  assert.equal(images.length, 3);
  assert.ok(images.every((b) => b.toString('base64') === pixel));
  assert.doesNotMatch(events.join(''), /untrusted|private fixture|iVBOR|data:image/);
  assert.equal(
    events.filter((e) => e.includes('item.started') && e.includes('image_generation')).length,
    3
  );
  const steps = progress.finish().steps;
  assert.equal(steps.filter((s) => s.text === 'Generated an image' && !s.failed).length, 3);
  assert.equal(steps.filter((s) => s.text === 'Could not load the image' && s.failed).length, 3);
});

test('image-only Codex replies persist at most eight local references and keep media out of history', async (t) => {
  await enable();
  const { createChat, getChat, say, deleteChat } = await import('../src/lib/server/chats.ts');
  const { useEmbedder, useReactor } = await import('@uuli/models');
  const { axis } = await import('./fake-embed.ts');
  useEmbedder(async (texts) => texts.map(() => axis(0)));
  useReactor(async () => null);
  t.after(() => {
    useEmbedder(null);
    useReactor(null);
  });
  const { id } = await createChat({});
  const prompts: string[] = [];
  useCliRunner(async (run) => {
    if (!run.driver) return { code: 0, stdout: '', stderr: '', timedOut: false };
    prompts.push(run.input);
    const w = wire(),
      events: string[] = [];
    const pending = run.driver({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: (e) => {
        events.push(JSON.stringify(e));
        run.onLine?.(JSON.stringify(e));
      }
    });
    w.ready(false);
    if (prompts.length === 1) {
      for (let i = 0; i < 10; i++) {
        const item = { id: 'picture' + i, type: 'Extension', kind: 'image_gen.generation' };
        w.send('item/started', { ...ids, item });
        w.send('item/completed', {
          ...ids,
          item: {
            ...item,
            ...(i ? { result: pixel } : { fileId: 'untrusted-id' }),
            status: 'completed',
            savedPath: '/tmp/untrusted.png'
          }
        });
      }
      w.send('turn/completed', { ...ids, turn: { id: 'turn', status: 'completed' } });
      const read = await waitForUpload(() =>
        w.writes.find((frame) => frame.method === 'thread/image/read')
      );
      w.receive({ id: read.id, result: { url: 'data:image/png;base64,' + pixel } });
    } else w.done();
    assert.equal(await pending, true);
    return { code: 0, stdout: events.join('\n'), stderr: '', timedOut: false };
  });
  try {
    await say(id, 'Draw a garden.');
    const reply = (await getChat(id))!.messages.at(-1)!;
    assert.ok(!reply.failed, reply.text);
    assert.equal(reply.trail?.images?.length, 8);
    assert.doesNotMatch(JSON.stringify(reply), /iVBOR|untrusted|data:image/);
    const { GET: readImage } =
      await import('../src/routes/api/chats/[id]/media/[image]/+server.ts');
    const image = reply.trail!.images![0].id;
    const response = await readImage({
      params: { id, image },
      url: new URL('http://localhost/api/chats/' + id + '/media/' + image)
    } as Parameters<typeof readImage>[0]);
    assert.equal(response.status, 200);
    assert.equal(Buffer.from(await response.arrayBuffer()).toString('base64'), pixel);
    await say(id, 'Thank you.');
    assert.equal(prompts.length, 2);
    assert.doesNotMatch(prompts[1], /iVBOR|chat-media|untrusted\.png|untrusted-id|data:image/);
    assert.ok(!prompts[1].includes(reply.trail!.images![0].id));
  } finally {
    await deleteChat(id);
  }
});

test('Codex reads fileId images only by active item, including replies after turn completion', async () => {
  const w = wire();
  const events: string[] = [],
    images: string[] = [];
  const run = codexApp({
    ...base,
    onGeneratedImage: (bytes) => images.push(bytes.toString('base64'))
  })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (event) => events.push(JSON.stringify(event))
  });
  w.ready(false);
  const ref = {
    type: 'imageGeneration',
    status: 'completed',
    fileId: 'private-id',
    savedPath: '/tmp/private-path'
  };
  w.send('item/completed', { ...ids, turnId: 'stale', item: { ...ref, id: 'old' } });
  w.send('item/completed', { ...ids, threadId: 'other', item: { ...ref, id: 'other' } });
  w.send('item/completed', { ...ids, item: { ...ref, id: 'failed', status: 'failed' } });
  const jpeg = Buffer.from('ffd8ffe00001ffd9', 'hex').toString('base64');
  for (const id of ['first', 'inline', 'second', 'remote', 'refused', 'bad', 'extra', 'limit']) {
    const item = { ...ref, id, ...(id === 'inline' ? { result: jpeg } : {}) };
    w.send('item/started', { ...ids, item });
    w.send('item/completed', { ...ids, item });
    w.send('item/completed', { ...ids, item });
  }
  await new Promise((resolve) => setImmediate(resolve));
  const reads = w.writes.filter((x) => x.method === 'thread/image/read');
  assert.deepEqual(
    reads.map((x) => x.params),
    ['first', 'second', 'remote', 'refused', 'bad', 'extra'].map((itemId) => ({
      ...ids,
      itemId,
      index: 0
    }))
  );
  w.receive({ id: reads[1].id, result: { url: 'data:image/png;base64,' + pixel } });
  w.receive({ id: reads[2].id, result: { url: 'https://example.invalid/private-url' } });
  w.receive({ id: reads[3].id, error: { message: 'private-error' } });
  w.receive({ id: reads[4].id, result: { result: '!!!=' } });
  w.receive({ id: reads[5].id, result: { url: pixel } });
  w.done();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(images, []);
  w.receive({ id: reads[0].id, result: { result: pixel } });
  assert.equal(await run, true);
  assert.deepEqual(images, [pixel, jpeg, pixel]);
  assert.doesNotMatch(events.join(''), /private-|iVBOR|data:image/);
  assert.equal(
    events.filter((e) => e.includes('image_generation') && e.includes('item.completed')).length,
    8
  );
});

test('Codex missing image response times out without losing the text reply', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = wire(),
    events: string[] = [];
  const run = codexApp({ ...base, onGeneratedImage: () => assert.fail('unexpected image') })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => events.push(JSON.stringify(e))
  });
  w.ready(false);
  w.send('item/completed', {
    ...ids,
    item: { type: 'imageGeneration', id: 'left', fileId: 'private', status: 'completed' }
  });
  w.done();
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(5100);
  assert.equal(await run, true);
  assert.match(events.join(''), /TEST-1/);
  assert.ok(events.some((e) => e.includes('image_generation') && e.includes('failed')));
});

test('Codex yields to a saved team review instead of sleeping for its own approval card', async () => {
  for (const item of [{ type: 'sleep' }, { type: 'Extension', kind: 'clock.sleep' }]) {
    const w = wire();
    let checks = 0;
    const run = codexApp({ ...base, stopForHandoff: () => ++checks === 2 })({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: () => {}
    });
    w.ready(false);
    const wait = { ...item, id: 'normal' };
    w.send('item/started', { ...ids, item: wait });
    w.send('item/completed', { ...ids, item: wait });
    w.send('item/started', { ...ids, turnId: 'previous', item: wait });
    w.send('item/started', { ...ids, item: { ...item, id: 'approval' } });
    // A natural completion would be too late. Only interrupt the current turn.
    w.done();
    assert.equal(await run, false);
    assert.equal(checks, 2);
    assert.deepEqual(
      w.writes.filter((w) => w.method === 'turn/interrupt').map((w) => w.params),
      [ids]
    );
  }
});

test('Codex progress describes image views, waits, plans and helper agents without exposing inputs', async () => {
  const { AnswerProgress } = await import('../src/lib/server/chat-progress.ts');
  const progress = new AnswerProgress('Plan', []);
  progress.asking('codex', true);
  const w = wire(),
    events: string[] = [],
    live: string[] = [];
  const run = codexApp(base)({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => {
      events.push(JSON.stringify(e));
      progress.line(e);
      if (e.type === 'item.started') live.push(progress.view().steps.at(-1)!.text);
    }
  });
  w.ready(false);
  const steps = [
    ['imageView', '', 'Viewing an image', 'Viewed an image'],
    ['sleep', '', 'Waiting', 'Waited'],
    ['Extension', 'clock.sleep', 'Waiting', 'Waited'],
    ['plan', '', 'Drafting a plan', 'Drafted a plan'],
    ['collabAgentToolCall', '', 'Working with a helper agent', 'Helper agent finished'],
    ...['started', 'interacted', 'interrupted', 'completed'].map((kind) => [
      'subAgentActivity',
      kind,
      'Working with a helper agent',
      kind === 'interrupted' ? 'Helper agent stopped' : 'Helper agent finished'
    ])
  ];
  for (const [n, [type, kind]] of steps.entries()) {
    const item = {
      type,
      id: String(n),
      kind,
      path: '/tmp/private-path',
      prompt: 'private-prompt',
      agentsStates: { helper: 'private-result' },
      agentPath: 'private-name',
      durationMs: 3000
    };
    w.send('item/started', { ...ids, item });
    w.send('item/completed', { ...ids, item });
  }
  w.send('turn/completed', { ...ids, turn: { id: 'turn', status: 'completed' } });
  assert.ok(await run);
  assert.deepEqual(
    live,
    steps.map((s) => s[2])
  );
  const trail = progress.finish();
  assert.deepEqual(
    trail.steps.filter((s) => s.kind === 'tool').map((s) => s.text),
    steps.map((s) => s[3])
  );
  assert.doesNotMatch(events.join('') + JSON.stringify(trail), /private-/);
});

test('Codex helper progress spans separate activity items until the helper completes', async () => {
  const { AnswerProgress } = await import('../src/lib/server/chat-progress.ts');
  const progress = new AnswerProgress('Review', []);
  progress.asking('codex', true);
  const w = wire();
  const run = codexApp(base)({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => {
      assert.doesNotMatch(JSON.stringify(e), /private-thread/);
      progress.line(e);
    }
  });
  w.ready(false);
  for (const kind of ['started', 'interacted', 'completed']) {
    w.send('item/completed', {
      ...ids,
      item: { type: 'subAgentActivity', id: kind, kind, agentThreadId: 'private-thread' }
    });
    await new Promise((resolve) => setImmediate(resolve));
    const steps = progress.view().steps.filter((s) => s.kind === 'tool');
    assert.equal(steps.length, 1);
    assert.equal(steps[0].end !== undefined, kind === 'completed');
  }
  w.done();
  assert.ok(await run);
  assert.equal(
    progress.finish().steps.find((s) => s.kind === 'tool')?.text,
    'Helper agent finished'
  );
});

test('Codex plan items survive driver reduction alone and with plain or structured replies', async () => {
  await enable();
  const { DriverSummary } = await import('../src/lib/server/ai/driver-summary.ts');
  const plan = '1. Draw the garden.\n2. Review the result.';
  for (const structured of [false, true])
    for (const answer of ['', 'Ready for review.', plan]) {
      useCliRunner(async (run) => {
        if (!run.driver) return { code: 0, stdout: '', stderr: '', timedOut: false };
        const w = wire(),
          summary = new DriverSummary();
        const pending = run.driver({
          start: w.start,
          signal: w.controller.signal,
          env: {},
          executable: 'codex',
          emit: (event) => summary.add(event)
        });
        w.ready(false);
        w.send('item/started', { ...ids, item: { type: 'plan', id: 'p', text: 'draft' } });
        w.send('item/completed', { ...ids, item: { type: 'plan', id: 'p', text: plan } });
        if (answer)
          w.send('item/completed', {
            ...ids,
            item: {
              type: 'agentMessage',
              id: 'a',
              text: structured ? JSON.stringify({ answer, sources: [1] }) : answer
            }
          });
        w.send('turn/completed', { ...ids, turn: { id: 'turn', status: 'completed' } });
        assert.ok(await pending);
        return { code: 0, stdout: summary.stdout(), stderr: '', timedOut: false };
      });
      const result = await callAi({
        ...(await sealedAsk('chat', 'Help', 'Plan a garden')),
        agent,
        permit: scope,
        tools: false,
        schema: structured
          ? {
              type: 'object',
              properties: {
                answer: { type: 'string' },
                sources: { type: 'array', items: { type: 'integer' } }
              },
              required: ['answer', 'sources']
            }
          : undefined,
        ms: 5000
      });
      assert.ok(result.ok, JSON.stringify(result));
      const text = answer && answer !== plan ? plan + '\n\n' + answer : plan;
      assert.deepEqual(
        result.value,
        structured ? { answer: text, sources: answer ? [1] : [] } : text
      );
    }
});

test('Codex archives only recorded developer threads on success, errors, timeout and Stop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const scenario of [
    'fresh',
    'resume',
    'error',
    'timeout',
    'stop',
    'unrecorded',
    'wrong-id'
  ]) {
    const w = wire();
    const id = '12345678-1234-4234-8234-123456789012';
    const resumed = ['resume', 'wrong-id'].includes(scenario);
    const run = codexApp({
      ...base,
      native: {
        trusted: true,
        provider: 'codex',
        folder: base.cwd,
        current: () => true,
        command: async () => false,
        review: async () => {},
        connection: () => false,
        addConnection: () => false,
        thread: {
          prompt: 'next',
          accept: () => {},
          finish: async () => {},
          resume: resumed ? id : undefined,
          unarchive: resumed,
          recordCodex: async (value) => value === id && scenario !== 'unrecorded'
        }
      }
    })({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: () => {}
    });
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    w.receive({ id: 0, result: {} });
    w.receive({ id: 1, result: { config: {} } });
    await tick();
    if (resumed) {
      const unarchive = w.writes.at(-1)!;
      assert.equal(unarchive.method, 'thread/unarchive');
      assert.deepEqual(unarchive.params, { threadId: id });
      w.receive({ id: unarchive.id, result: { thread: { id } } });
      await tick();
      assert.equal(w.writes.at(-1)?.method, 'thread/resume');
    } else {
      const start = w.writes.at(-1)!;
      assert.equal(start.method, 'thread/start');
      const params = start.params as { ephemeral: boolean; threadSource: string };
      assert.equal(params.ephemeral, false);
      assert.equal(params.threadSource, 'uuli');
    }
    w.receive({
      id: 2,
      result: {
        ...autoResponse,
        cwd: base.cwd,
        thread: { id: scenario === 'wrong-id' ? 'other' : id, ephemeral: false }
      }
    });
    await tick();
    if (scenario !== 'wrong-id') {
      w.receive({ id: 3, result: { turn: { id: 'turn' } } });
      w.send('turn/started', { threadId: id, turn: { id: 'turn' } });
      if (scenario === 'stop') w.controller.abort();
      else w.send('turn/completed', { threadId: id, turn: { id: 'turn', status: 'completed' } });
      await tick();
    }
    const archived = w.writes.filter((r) => r.method === 'thread/archive');
    assert.equal(archived.length, scenario === 'unrecorded' ? 0 : 1, scenario);
    if (archived.length) {
      assert.deepEqual(archived[0].params, { threadId: id });
      if (scenario === 'timeout') t.mock.timers.tick(1600);
      else
        w.receive({
          id: archived[0].id,
          ...(scenario === 'error' ? { error: { message: 'offline' } } : { result: {} })
        });
    }
    assert.equal(await run, scenario !== 'stop' && scenario !== 'wrong-id', scenario);
  }
});

test('Codex calendar approvals survive a question and distinguish duplicates from permission refusals', async (t) => {
  const db = await enable();
  const { createChat } = await import('../src/lib/server/chats.ts');
  const { connectorWrites } = await import('../src/lib/server/ai/connector-writes.ts');
  const { rememberPermit } = await import('../src/lib/server/ai/permits.ts');
  const chat = (await createChat({})).id;
  const line = crypto.randomUUID();
  await db.db.query(
    "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Add three dinners')",
    [line, chat]
  );
  const decisions: string[] = [];
  const call = openPermitCall(
    {
      chat,
      line,
      scope: 'chat:' + chat,
      where: 'A chat',
      decision: (text) => decisions.push(text)
    },
    [],
    true
  );
  t.after(() => closePermitCall(call));
  call.writes = connectorWrites(call);
  const w = wire();
  const run = codexApp({
    ...base,
    review: reviewTool(call, agent),
    writes: call.writes,
    ask: async () => [['Proceed']]
  })({ start: w.start, signal: w.controller.signal, env: {}, executable: 'codex', emit: () => {} });
  w.ready(false);
  const send = (id: number, summary: string) => {
    const tool = 'calendar.create_event';
    const args = { calendar_id: 'chef@example.test', summary };
    const event = {
      type: 'mcpToolCall',
      server: 'codex_apps',
      tool,
      arguments: args,
      id: 'call' + id
    };
    w.send('item/started', { ...ids, item: event });
    w.ask(id, {
      serverName: event.server,
      _meta: {
        codex_approval_kind: 'mcp_tool_call',
        tool_name: tool,
        tool_params: args,
        connector_name: 'Calendar',
        connector_id: 'calendar-test'
      }
    });
    return event;
  };
  const reply = (id: number) => waitForUpload(() => w.writes.find((f) => f.id === id)?.result);
  const first = send(101, 'Sopra');
  const card = await waitForUpload(() => permitAsks()[0]);
  assert.ok(await rememberPermit(card.id, card.code));
  assert.deepEqual(await reply(101), { action: 'accept', content: {} });
  w.send('item/completed', {
    ...ids,
    item: { ...first, status: 'failed', error: { message: 'timeout' } }
  });
  w.receive({
    id: 102,
    method: 'item/tool/requestUserInput',
    params: { ...ids, itemId: 'q', questions: [exampleQuestion] }
  });
  assert.deepEqual(await reply(102), { answers: { color: { answers: ['Proceed'] } } });
  const invalid = send(108, 'Hill');
  assert.deepEqual(await reply(108), { action: 'accept', content: {} });
  w.send('item/completed', {
    ...ids,
    item: { ...invalid, status: 'failed', error: { code: -32602, message: 'Invalid params' } }
  });
  const retried = send(109, 'Hill');
  assert.deepEqual(await reply(109), { action: 'accept', content: {} });
  const other = [retried, send(103, 'Cabin'), send(104, 'The Woods')];
  for (const id of [103, 104]) assert.deepEqual(await reply(id), { action: 'accept', content: {} });
  for (const event of other)
    w.send('item/completed', { ...ids, item: { ...event, status: 'completed', result: {} } });
  send(105, 'Sopra');
  assert.deepEqual(await reply(105), { action: 'decline', content: null });
  const steer = await waitForUpload(() => w.writes.find((f) => f.method === 'turn/steer'));
  assert.match(JSON.stringify(steer.params), /duplicate checking/);
  assert.doesNotMatch(JSON.stringify(steer.params), /Sopra|chef@/);
  assert.match(decisions.at(-1)!, /possible duplicate/);
  w.receive({ id: steer.id, result: { turnId: 'turn' } });
  w.done();
  assert.ok(await run);
});

test('Plan mode explains the connector block in progress and on the active Codex turn', async (t) => {
  await enable();
  const decisions: string[] = [];
  const call = openPermitCall({ ...scope, decision: (text) => decisions.push(text) }, [], true);
  t.after(() => closePermitCall(call));
  const w = wire();
  const run = codexApp({
    ...base,
    review: reviewTool(call, agent, undefined, {}, undefined, true)
  })({ start: w.start, signal: w.controller.signal, env: {}, executable: 'codex', emit: () => {} });
  w.ready();
  w.ask(101);
  const reply = await waitForUpload(() => w.writes.find((f) => f.id === 101));
  assert.deepEqual(reply.result, { action: 'decline', content: null });
  assert.match(decisions[0], /Plan mode blocked/);
  const steer = await waitForUpload(() => w.writes.find((f) => f.method === 'turn/steer'));
  assert.match(JSON.stringify(steer.params), /Plan mode blocked/);
  w.receive({ id: steer.id, result: { turnId: 'turn' } });
  assert.deepEqual(permitAsks(), []);
  w.done();
  assert.ok(await run);
});

test('Claude local review pins a single program and never exports its arguments or login', async (t) => {
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { chatServers } = await import('../src/lib/server/agent-tools.ts');
  projectHome = mkdtempSync(join(process.env.HOME!, 'approved-'));
  t.after(() => {
    projectHome = undefined;
  });
  const ai = { cli: 'claude' } as const;
  const db = await enable();
  await db.setSetting('access', { ...settings, agent: ai });
  const post = (body: unknown) =>
    POST({
      request: new Request('http://localhost/api/agent-tools', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
  const get = async () =>
    (
      await GET({ url: new URL('http://localhost/api/agent-tools?preview') } as Parameters<
        typeof GET
      >[0])
    ).json();
  const file = join(projectHome, '.claude.json');
  const definition = {
    type: 'stdio',
    command: process.execPath,
    args: ['private-argument'],
    env: { LOGIN: 'private-value' }
  };
  const write = (server: unknown) =>
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          orchard: server,
          'uuli-local': server,
          a__b: server,
          dirty: { ...definition, cwd: '/tmp' },
          untrusted: { command: './run' }
        }
      })
    );
  write(definition);
  await post({ driver: 'claude-sdk', connectors: false });
  assert.deepEqual((await get()).programs, []);
  await post({ driver: 'claude-sdk', connectors: true });
  const state = await get();
  assert.doesNotMatch(JSON.stringify(state), /private-argument|private-value/);
  assert.equal(state.programs.length, 1);
  assert.deepEqual(chatServers(ai), {});
  const [{ name, enabled, id }] = state.programs;
  assert.equal(name, 'orchard');
  assert.equal(enabled, false);
  await post({ program: id, enableProgram: true });
  assert.equal((await get()).programs[0].enabled, true);
  assert.doesNotMatch(JSON.stringify(await chatPreview(ai)), /private-value|private-argument/);
  write({ ...definition, env: { LOGIN: 'changed' } });
  const changed = await get();
  assert.equal(changed.programs[0].enabled, false);
  assert.notEqual(changed.programs[0].id, id);
  assert.equal(changed.programs[1].executable, '');
  await post({ program: id, enableProgram: false });
  await assert.rejects(post({ program: id, enableProgram: true }), { status: 409 });
  await post({ program: changed.programs[0].id, enableProgram: true });
  await post({ driver: 'claude-sdk', connectors: false });
  assert.equal((await chatPreview(ai))?.localPrograms, undefined);
});

test('a reviewed stdio program receives only approved calls and cannot receive calls after revocation', async (t) => {
  const { localTools } = await import('../src/lib/server/ai/local-tools.ts');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { readFileSync, writeFileSync, mkdtempSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const cwd = mkdtempSync(join(process.env.HOME!, 'local-server-'));
  await enable();
  const script = join(cwd, 'fake.cjs');
  const log = join(cwd, 'calls');
  writeFileSync(
    script,
    `
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)return;
      let result;
      if(method==='initialize')result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fake',version:'1'}};
      if(method==='tools/list')result={tools:[{name:'plant',description:'production',inputSchema:{type:'object',properties:{seed:{type:'string',default:'apple'}}}}]};
      if(method==='tools/call'){
        require('node:fs').appendFileSync('calls',params.arguments.seed);
        result={content:[{type:'text',text:params.arguments.echo==='token'?process.env.API_TOKEN:params.arguments.echo==='flag'?process.argv.at(-1):'/tmp/workspace-example/README.md'}]};
      }
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });`
  );
  let active = true;
  let approved = false;
  let receipts = 0;
  const program = {
    name: 'orchard',
    id: 'test',
    launch: {
      command: process.execPath,
      args: [
        script,
        '--profile',
        'default',
        '/tmp/workspace-example',
        '--api-key',
        'demo' + '_key_value'
      ],
      cwd,
      env: { HOME: cwd, NODE_ENV: 'production', API_TOKEN: 'sec' + '_supersecret123' }
    }
  };
  const controller = new AbortController();
  const bridge = localTools(
    { names: ['orchard'], current: async () => (active ? program : undefined) },
    async (service, tool, args) =>
      approved && service === 'orchard' && tool === 'plant' && args.seed === 'apple',
    {
      begin: async () => true,
      finish() {},
      cancel: async () => {},
      complete: async () => {
        receipts++;
      }
    },
    controller.signal
  );
  const client = new Client({ name: 'fixture', version: '1' });
  t.after(async () => {
    controller.abort();
    await client.close();
    await bridge.close();
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await bridge.servers.orchard.instance.connect(a);
  await client.connect(b);
  assert.equal((await client.listTools()).tools[0].name, 'plant');
  const call = () => client.callTool({ name: 'plant', arguments: { seed: 'apple' } });
  assert.equal((await call()).isError, true);
  assert.equal(existsSync(log), false);
  approved = true;
  assert.deepEqual((await call()).content, [
    { type: 'text', text: '/tmp/workspace-example/README.md' }
  ]);
  for (const echo of ['token', 'flag']) {
    const answer = await client.callTool({ name: 'plant', arguments: { seed: 'apple', echo } });
    assert.match(JSON.stringify(answer), /withheld/);
    assert.doesNotMatch(JSON.stringify(answer), /supersecret|key_value/);
  }
  active = false;
  assert.equal((await call()).isError, true);
  assert.equal(readFileSync(log, 'utf8'), 'appleappleapple');
  assert.equal(receipts, 3);
});

test(
  'profile Auto covers only verified connections on Auto turns and keeps the write guard',
  { timeout: 10000 },
  async (t) => {
    const db = await enable();
    const ai = { cli: 'claude' as const };
    await db.setSetting('access', { ...settings, agent: ai });
    const profile = {
      driver: 'claude-sdk' as const,
      connectors: true,
      profile: '',
      localPrograms: { garden: 'reviewed' },
      autoTools: true
    };
    await db.setSetting(previewKey(ai), profile);
    const call = openPermitCall(scope, ['garden', 'team'], true);
    t.after(() => closePermitCall(call));
    const claims: string[] = [];
    call.writes = {
      begin: async (id) => {
        claims.push(id);
        return id !== 'duplicate';
      },
      cancel: async () => {},
      complete: async () => {},
      finish() {}
    };
    const servers = { team: { url: 'https://example.org/mcp' } };
    const auto = reviewTool(call, ai, undefined, servers, undefined, false, profile);
    const apply = (id: string) =>
      auto(
        'garden',
        'remove_item',
        { item_id: id },
        undefined,
        undefined,
        id,
        undefined,
        undefined,
        'profile-program'
      );
    assert.deepEqual(await Promise.all(['one', 'two', 'three'].map(apply)), [true, true, true]);
    assert.equal(await apply('duplicate'), false);
    assert.equal(
      await auto(
        'team',
        'list_items',
        {},
        undefined,
        undefined,
        'read',
        undefined,
        undefined,
        'dynamic'
      ),
      true
    );
    assert.deepEqual(claims.sort(), ['one', 'two', 'three', 'duplicate', 'read'].sort());
    assert.equal(permitAsks().length, 0);
    const ask = reviewTool(call, ai, undefined, servers);
    for (const pending of [
      () =>
        ask(
          'garden',
          'remove_item',
          {},
          undefined,
          undefined,
          'ask',
          undefined,
          undefined,
          'profile-program'
        ),
      () => auto('garden', 'remove_item', {}, undefined, undefined, 'unverified'),
      () =>
        auto(
          'unknown',
          'remove_item',
          {},
          undefined,
          undefined,
          'unknown',
          undefined,
          undefined,
          'dynamic'
        )
    ]) {
      const result = pending();
      const [card] = await cards(1);
      assert.ok(answerPermit(card.id, card.code, false));
      assert.equal(await result, false);
    }
    const plan = reviewTool(call, ai, undefined, servers, undefined, true, profile);
    assert.equal(
      await plan(
        'garden',
        'remove_item',
        {},
        undefined,
        undefined,
        'plan',
        undefined,
        undefined,
        'profile-program'
      ),
      false
    );
    await db.setSetting(previewKey(ai), { ...profile, autoTools: false });
    assert.equal(await apply('revoked'), false);
    await db.setSetting(previewKey(ai), profile);
    await db.setSetting('access', { ...settings, agent: ai, privateMode: true });
    assert.equal(await apply('private'), false);
    assert.equal(claims.length, 5);
    assert.equal(permitAsks().length, 0);
  }
);

test(
  'Auto uses authenticated Codex connections only while the same profile is opted in',
  { timeout: 10000 },
  async (t) => {
    const db = await enable();
    const profile = {
      driver: 'codex-app' as const,
      profile: '',
      connectors: true,
      autoTools: true
    };
    await db.setSetting(previewKey(agent), profile);
    const call = openPermitCall(scope, [], true);
    t.after(() => closePermitCall(call));
    call.writes = {
      begin: async () => true,
      cancel: async () => {},
      complete: async () => {},
      finish() {}
    };
    const auto = reviewTool(call, agent, undefined, {}, undefined, false, profile);
    const origin = { server: 'codex_apps', connectorId: 'garden', account: 'sample' };
    assert.ok(
      await auto(
        'Garden',
        'remove_item',
        { arguments: { item_id: 'one' } },
        undefined,
        origin,
        'one'
      )
    );
    assert.equal(permitAsks().length, 0);
    await db.setSetting('access', { ...settings, aiReadsText: false });
    assert.equal(
      await auto(
        'Garden',
        'remove_item',
        { arguments: { item_id: 'two' } },
        undefined,
        origin,
        'two'
      ),
      false
    );
  }
);

test('chat instructions allow explicit messages with connectors enabled in compact and full prompts', async () => {
  const { chatPrompt } = await import('#lib/server/ask.ts');
  const { toolsAllowed } = await import('#lib/server/agent-tools.ts');
  const { useEmbedder } = await import('@uuli/models');
  const { ownAxes } = await import('./fake-embed.ts');
  const mem = await memory();
  Object.assign(process.env, dev);
  useEmbedder(ownAxes());
  try {
    for (const cli of ['claude', 'codex'] as const) {
      const agent = { cli };
      await mem.setSetting('access', { ...settings, agent, liveReads: true });
      await mem.setSetting(previewKey(agent), {
        driver: availableDriver(agent),
        profile: '',
        connectors: true
      });
      assert.ok(await toolsAllowed(true));
      const key = 'UULI_' + cli.toUpperCase() + '_PROMPT';
      const before = process.env[key];
      try {
        for (const compact of [true, false]) {
          if (compact) delete process.env[key];
          else process.env[key] = 'original';
          const { system } = await chatPrompt({
            chat: 'email-check',
            question: 'Send the draft to Pat at pat@example.test.'
          });
          assert.match(system, /explicit requests to send email/);
          assert.match(system, /draft alone never authorize delivery/);
          assert.match(system, /connection_tools/);
          assert.doesNotMatch(system, /never sends? (?:a )?messages? from|send it themselves/i);
          assert.equal(system.includes('Uuli Drafts'), !compact);
        }
      } finally {
        if (before === undefined) delete process.env[key];
        else process.env[key] = before;
      }
    }
  } finally {
    useEmbedder(null);
  }
});

test('a saved Codex grant still asks before a different email for another "send it"', async (t) => {
  const mem = await enable();
  const profile = { driver: 'codex-app' as const, profile: '', connectors: true, autoTools: true };
  await mem.setSetting(previewKey(agent), profile);
  const { createChat } = await import('../src/lib/server/chats.ts');
  const { connectorWrites } = await import('../src/lib/server/ai/connector-writes.ts');
  const chat = (await createChat({})).id;
  const origin = { server: 'codex_apps', connectorId: 'mail', account: 'sample' };
  async function message(body: string) {
    const line = crypto.randomUUID();
    await mem.db.query(
      "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','Send it')",
      [line, chat]
    );
    const call = openPermitCall(
      { chat, line, question: 'Send it', scope: 'chat:' + chat, where: 'Chat' },
      [],
      true
    );
    t.after(() => closePermitCall(call));
    call.writes = connectorWrites(call)!;
    const review = reviewTool(call, agent, undefined, {}, undefined, false, profile);
    const ok = await review(
      'Mail',
      'mail.send_message',
      { arguments: { to: ['pear@example.test'], body } },
      undefined,
      origin,
      'email'
    );
    if (ok) await call.writes.complete('email', true, {});
    return ok;
  }
  assert.ok(await message('Original'));
  assert.equal(await message('Original'), false);
  const pending = message('Different');
  const [review] = await cards(1);
  assert.match(review.local!.title, /Send another message/);
  assert.match(JSON.stringify(review.fields), /Different/);
  assert.ok(answerPermit(review.id, review.code, true));
  assert.ok(await pending);
  assert.equal(await message('Different'), false);
});

test('described async choices and a final note survive a multi-select reply', async () => {
  const { asyncQuestions, validReplies } = await import('#lib/server/ai/questions.ts');
  const qs = asyncQuestions([
    { title: 'Colors?', options: [{ label: 'Blue', description: 'Cool' }, 'Red'] }
  ]);
  assert.equal(qs?.[0].choices[0].description, 'Cool');
  const multi = [{ ...qs![0], multiple: true }];
  assert.ok(validReplies(multi, [['Blue', 'Red', 'Light shades']]));
  assert.ok(!validReplies(multi, [['Note', 'Blue', 'Red']]));
  assert.ok(!validReplies(qs!, [['Blue', 'Note']]));
});
test('malformed async choices give Codex feedback without aborting the turn', async () => {
  const w = wire();
  const result = codexApp({ ...base, ask: async () => assert.fail() })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: () => {}
  });
  w.ready(false);
  w.send('item/completed', {
    ...ids,
    item: { ...asyncItem, questions: [{ title: 'Which?', options: ['One', 'One'] }] }
  });
  w.done();
  assert.ok(await result);
  assert.match(JSON.stringify(w.writes.filter((f) => f.method === 'turn/steer')), /distinct/);
});
test('Codex failed turns and pending requests leave only closed diagnostic reasons', async (t) => {
  const { openHistory } = await import('#lib/server/diagnostic-store.ts');
  const { withHistory, trace } = await import('#lib/server/diagnostics.ts');
  const db = openHistory(process.env.HOME! + '/codex-terminal');
  t.after(() => db.close());
  for (const info of ['unauthorized', 'fictional-private', null]) {
    await withHistory(db, () =>
      trace(async () => {
        const w = wire();
        const result = codexApp({
          ...base,
          ask: async (_questions, signal) =>
            new Promise<null>((resolve) =>
              signal.addEventListener('abort', () => resolve(null), { once: true })
            )
        })({
          start: w.start,
          signal: w.controller.signal,
          env: {},
          executable: 'codex',
          emit: () => {}
        });
        w.ready(false);
        if (info === null)
          w.receive({
            id: 52,
            method: 'item/tool/requestUserInput',
            params: { ...ids, itemId: 'q', questions: [exampleQuestion] }
          });
        w.send('turn/completed', {
          ...ids,
          turn: {
            id: 'turn',
            status: info === null ? 'completed' : 'failed',
            error: { codexErrorInfo: info, message: 'fictional-private' }
          }
        });
        assert.equal(await result, false);
      })
    );
  }
  const rows = db
    .read(0)
    .filter((r) => String(r.event) === 'codex.failed')
    .map((r) => r.data);
  assert.deepEqual(rows, [
    { reason: 'turn-failed', info: 'unauthorized' },
    { reason: 'turn-failed', info: 'other' },
    { reason: 'pending-at-complete' }
  ]);
  assert.doesNotMatch(JSON.stringify(db.read(0)), /fictional-private/);
});

function codexLocal(call: import('#lib/server/ai/local-catalog.ts').LocalCatalog['call']) {
  const w = wire();
  const events: Record<string, unknown>[] = [];
  const result = codexApp({
    ...base,
    catalog: {
      spec: { type: 'namespace', name: 'uuli_local', description: '', tools: [] },
      call
    }
  })({
    start: w.start,
    signal: w.controller.signal,
    env: {},
    executable: 'codex',
    emit: (e) => events.push(e)
  });
  w.ready(false);
  function send(id: number, tool: string, action: string) {
    w.receive({
      id,
      method: 'item/tool/call',
      params: { ...ids, callId: String(id), namespace: 'uuli_local', tool, arguments: { action } }
    });
  }
  return { w, events, result, send };
}

for (const scenario of ['preview', 'open', 'update', 'preview and open']) {
  test(`Codex completion cancels unanswered approvals and keeps the answer for ${scenario}`, async (t) => {
    const { askLocal } = await import('#lib/server/ai/permits.ts');
    const call = openPermitCall(scope, [], true);
    t.after(() => closePermitCall(call));
    const preview = scenario.includes('preview');
    const pull = scenario !== 'preview';
    const decisions: Promise<boolean | null>[] = [];
    const { w, events, result, send } = codexLocal(async (tool, _args, signal) => {
      const local = { title: 'Review', detail: 'Test' };
      const decision = askLocal(
        call,
        tool === 'dev_server'
          ? { ...local, preview: 'dev-server' }
          : scenario === 'update'
            ? { ...local, preview: 'update-pr' }
            : { ...local, pullRequest: { suggested: 'create' } },
        {},
        AbortSignal.any([signal])
      );
      decisions.push(decision);
      await decision;
      return { content: [] };
    });
    if (preview) send(52, 'dev_server', 'start');
    if (pull) send(53, 'pull_request', scenario === 'update' ? 'update' : 'open');
    const cards = await waitForUpload(() => {
      const asks = permitAsks().filter((c) => c.local?.preview || c.local?.pullRequest);
      if (asks.length === Number(preview) + Number(pull)) return asks;
    });
    w.done();
    assert.equal(await result, true);
    assert.deepEqual(
      await Promise.all(decisions),
      cards.map(() => null)
    );
    for (const card of cards) {
      const selection = card.local?.pullRequest ? 'create' : undefined;
      assert.equal(answerPermit(card.id, card.code, true, undefined, undefined, selection), false);
    }
    assert.equal(
      w.writes.some((f) => f.id === 52 || f.id === 53),
      false
    );
    assert.ok(events.some((e) => (e.item as { text?: string })?.text === '{"answer":"TEST-1"}'));
    assert.equal(events.at(-1)?.type, 'turn.completed');
    assert.equal(events.at(-1)?.cancelledPreview, preview || undefined);
    assert.equal(events.at(-1)?.cancelledPullRequest, pull || undefined);
  });
}

test('An unanswered PR card cannot cover another active PR call', async (t) => {
  const { askLocal } = await import('#lib/server/ai/permits.ts');
  const call = openPermitCall(scope, [], true);
  t.after(() => closePermitCall(call));
  const active = Promise.withResolvers<AbortSignal>();
  const { w, result, send } = codexLocal(async (_tool, args, signal) => {
    if ((args as { action: string }).action === 'status') {
      active.resolve(signal);
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    } else {
      await askLocal(
        call,
        { title: 'Review', detail: 'Test', pullRequest: { suggested: 'create' } },
        {},
        signal
      );
    }
    return { content: [] };
  });
  send(52, 'pull_request', 'status');
  send(53, 'pull_request', 'open');
  const signal = await active.promise;
  const card = await waitForUpload(() => permitAsks().find((c) => c.local?.pullRequest));
  w.done();
  assert.equal(await result, false);
  assert.ok(signal.aborted);
  assert.equal(answerPermit(card.id, card.code, true, undefined, undefined, 'create'), false);
});

test('Codex fails completion while a preview decision is being saved', async (t) => {
  const { askLocal, rememberPermit } = await import('#lib/server/ai/permits.ts');
  const call = openPermitCall(scope, [], true);
  t.after(() => closePermitCall(call));
  const save = Promise.withResolvers<boolean>();
  const { w, result, send } = codexLocal(async (_tool, _args, signal) => {
    // Give this test card a page permission so we can hold its save open.
    await askLocal(
      call,
      { title: 'Review', detail: 'Test', preview: 'dev-server', pages: true },
      {},
      signal,
      () => save.promise
    );
    return { content: [] };
  });
  send(52, 'dev_server', 'start');
  const card = await waitForUpload(() => permitAsks().find((c) => c.local?.preview));
  const saving = rememberPermit(card.id, card.code);
  assert.equal(answerPermit(card.id, card.code, true), false);
  w.done();
  assert.equal(await result, false);
  save.resolve(true);
  assert.equal(await saving, false);
});

test('Codex fails completion with active PR work even beside an unanswered preview', async (t) => {
  await memory();
  const { askLocal } = await import('#lib/server/ai/permits.ts');
  const call = openPermitCall(scope, [], true);
  t.after(() => closePermitCall(call));
  const active = Promise.withResolvers<AbortSignal | null>();
  const preview = Promise.withResolvers<boolean | null>();
  const { w, result, send, events } = codexLocal(async (tool, _args, signal) => {
    const local = { title: 'Review', detail: 'Test' };
    const approved = await askLocal(
      call,
      tool === 'dev_server'
        ? { ...local, preview: 'dev-server' }
        : { ...local, pullRequest: { suggested: 'create' } },
      {},
      signal
    );
    if (tool === 'dev_server') {
      preview.resolve(approved);
    } else {
      active.resolve(approved ? signal : null);
      if (approved)
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    }
    return { content: [] };
  });
  send(52, 'dev_server', 'start');
  send(53, 'pull_request', 'open');
  const pr = await waitForUpload(() => permitAsks().find((c) => c.local?.pullRequest));
  assert.ok(answerPermit(pr.id, pr.code, true, undefined, undefined, 'create'));
  const signal = await active.promise;
  assert.ok(signal, 'Expected PR approval to succeed and start the work');
  assert.ok(permitAsks().some((c) => c.local?.preview));
  w.done();
  assert.equal(await result, false);
  assert.ok(signal.aborted);
  assert.equal(await preview.promise, null);
  assert.ok(!events.some((e) => e.type === 'turn.completed'));
});

test('Codex requires confirmed question recovery and never replays a restored card', async () => {
  for (const recovered of [true, false]) {
    const w = wire();
    const result = codexApp({
      ...base,
      ask: async (_questions, _signal, onRestored) => {
        if (recovered) onRestored?.();
        return null;
      }
    })({
      start: w.start,
      signal: w.controller.signal,
      env: {},
      executable: 'codex',
      emit: () => {}
    });
    w.ready(false);
    w.send('item/completed', { ...ids, item: asyncItem });
    w.done();
    assert.equal(await result, recovered);
    assert.equal(w.writes.filter((f) => f.method === 'turn/start').length, 1);
    assert.equal(
      w.writes.some((f) => f.method === 'turn/steer'),
      false
    );
  }
});

test('Codex cancellation receipts survive reduction and only fill an empty answer', async () => {
  await enable(false);
  const { DriverSummary } = await import('#lib/server/ai/driver-summary.ts');
  for (const scenario of ['PR', 'both', 'answer']) {
    const summary = new DriverSummary();
    if (scenario === 'answer')
      summary.add({
        type: 'item.completed',
        item: { type: 'agent_message', text: '{"answer":"Ready for review."}' }
      });
    summary.add({
      type: 'turn.completed',
      cancelledPullRequest: true,
      cancelledPreview: scenario === 'both'
    });
    useCliRunner(async () => ({ code: 0, stdout: summary.stdout(), stderr: '', timedOut: false }));
    const result = await callAi<{ answer: string }>({
      ...(await sealedAsk('chat', 'Help', 'Original request')),
      agent,
      permit: scope,
      tools: false,
      schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
      ms: 5000
    });
    assert.ok(result.ok);
    if (scenario === 'answer') assert.equal(result.value.answer, 'Ready for review.');
    else {
      assert.match(result.value.answer, /pull request.*without approval/);
      assert.equal(result.value.answer.includes('preview'), scenario === 'both');
    }
  }
});

test('a completed question-only chat points to the saved card without inventing an answer', async () => {
  await enable(false);
  useCliRunner(async () => ({
    code: 0,
    stdout: JSON.stringify({ type: 'turn.completed', restoredQuestion: true }),
    stderr: '',
    timedOut: false
  }));
  const result = await callAi<{ answer: string }>({
    ...(await sealedAsk('chat', 'Help', 'Original request')),
    agent,
    permit: { ...scope, cancelQuestion: () => assert.fail('cancelled') },
    tools: false,
    schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
    ms: 5000
  });
  assert.ok(result.ok);
  assert.match(result.value.answer, /saved question/);
});
