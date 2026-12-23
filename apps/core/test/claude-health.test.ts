import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('claude-health', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { GET, POST, _useConnectRunner } = await import('../src/routes/api/connect/+server.ts');
const { claudeSessionReady } = await import('#lib/server/agent-tools.ts');
const { answerQuestion } = await import('#lib/server/ask.ts');
const { startRun } = await import('#lib/server/pipeline.ts');
const { useEmbedder } = await import('@uuli/models');
const agent = { cli: 'claude' as const, profileDir: join(root, 'home', '.claude') };
mkdirSync(agent.profileDir, { recursive: true });

test(
  'a checked profile must work inside the request environment before registration',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const url = new URL('http://127.0.0.1:4610/api/connect?cli=claude');
    const setup: string[] = [];
    _useConnectRunner(async (cmd, args) => {
      setup.push([cmd, ...args].join(' '));
      return { ok: true, out: '{"loggedIn":true}' };
    });
    const fake = fakeCli(() => ({ stdout: '{"loggedIn":false}', code: 1 }));
    useCliRunner(fake.runner);
    t.after(() => {
      _useConnectRunner(null);
      useCliRunner(null);
    });
    const request = new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: url.origin },
      body: JSON.stringify({ ...agent, interactive: true })
    });
    const answer = await (await POST({ url, request } as never)).json();
    assert.equal(answer.ok, false);
    assert.match(answer.message, /signed in, but Uuli/);
    assert.equal(answer.pending, undefined);
    assert.deepEqual(setup, ['claude auth status --json']);
    assert.deepEqual(fake.runs[0].args, ['auth', 'status', '--json']);
    assert.equal(fake.runs[0].agent.profileDir, agent.profileDir);
    assert.equal(fake.runs[0].input, '');
    assert.equal(existsSync(fake.runs[0].cwd), false);
    assert.equal((await (await GET({ url } as never)).json()).connected, false);
  }
);

test('a timed-out or malformed status is never connected', async (t) => {
  t.after(() => useCliRunner(null));
  for (const profile of [
    { stdout: '{"loggedIn":true}', timedOut: true },
    { stdout: 'not json' },
    { stdout: '{"loggedIn":"true"}' }
  ]) {
    useCliRunner(fakeCli(() => profile).runner);
    assert.equal(await claudeSessionReady(agent), false);
  }
});

test('a different login cannot satisfy the selected profile check', async (t) => {
  t.after(() => useCliRunner(null));
  useCliRunner(
    fakeCli(() => ({ stdout: '{"loggedIn":true,"email":"sample@example.test"}' })).runner
  );
  assert.equal(await claudeSessionReady(agent, 'other@example.test'), false);
  assert.equal(await claudeSessionReady(agent, 'Sample@example.test'), true);
});

test('a signed-in session without the expected account email still fails verification', async (t) => {
  t.after(() => useCliRunner(null));
  useCliRunner(fakeCli(() => ({ stdout: '{"loggedIn":true,"email":null}' })).runner);
  assert.equal(await claudeSessionReady(agent, 'sample@example.test'), false);
  assert.equal(await claudeSessionReady(agent), true);
});

test('status uses only the selected profile’s sign-in environment and keeps safe mode on', async (t) => {
  const profileDir = join(root, 'home', '.claude-work');
  mkdirSync(profileDir);
  writeFileSync(
    join(profileDir, 'settings.json'),
    JSON.stringify({
      env: { ANTHROPIC_AUTH_TOKEN: 'fixture', CLAUDE_CODE_SAFE_MODE: '0', OTHER: 'private' },
      apiKeyHelper: 'ignore-me'
    })
  );
  const fake = fakeCli(() => ({ stdout: '{"loggedIn":true}' }));
  useCliRunner(fake.runner);
  t.after(() => useCliRunner(null));
  assert.equal(await claudeSessionReady({ ...agent, profileDir }), true);
  assert.deepEqual(fake.runs[0].env, {
    ANTHROPIC_AUTH_TOKEN: 'fixture',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    CLAUDE_CODE_SAFE_MODE: '1'
  });
  assert.deepEqual(fake.runs[0].args, ['auth', 'status', '--json']);
});

test('chat distinguishes sign-in from limits and never quotes provider errors', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', { agent, aiReadsText: true, sources: {}, folders: [] });
  useEmbedder(async (texts) => texts.map(() => [1, ...Array(383).fill(0)]));
  t.after(() => {
    useCliRunner(null);
    useEmbedder(null);
  });
  for (const [error, expected] of [
    ['authentication_failed', /Claude sign-in/],
    ['rate_limit_error', /usage limit/]
  ] as const) {
    const stdout = JSON.stringify({
      type: 'result',
      is_error: true,
      result: 'private example',
      error
    });
    useCliRunner(fakeCli(() => ({ stdout, code: 1 })).runner);
    const answer = await answerQuestion({ question: 'How is my pottery class going?' });
    assert.equal(answer.failed, true);
    assert.match(answer.answer, expected);
    assert.doesNotMatch(answer.answer, /private example/);
  }
});

test('failed Claude authentication gives a local reveal without resending the summary', async (t) => {
  useEmbedder(async (texts) => texts.map(() => [1, ...Array(383).fill(0)]));
  t.after(() => useEmbedder(null));
  const fake = fakeCli(() => ({
    code: 1,
    stdout: JSON.stringify({
      type: 'result',
      is_error: true,
      result: 'Not logged in. Private detail.'
    })
  }));
  useCliRunner(fake.runner);
  t.after(() => useCliRunner(null));
  const run = startRun(
    { agent, aiReadsText: true, sources: {}, folders: [] },
    { holdAfterRun: true }
  );
  await new Promise<void>((resolve) => {
    if (run.done) return resolve();
    run.listeners.add((e) => {
      if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') resolve();
    });
  });
  const latest = await (await memory()).latestReveal();
  assert.equal(latest?.generatedBy, 'local');
  assert.equal(latest?.claudeFailure, 'sign-in');
  assert.equal(latest?.fellBack, true);
  assert.equal(fake.runs.length, 1);
  assert.doesNotMatch(JSON.stringify(latest), /Private detail/);
});

test('Claude startup and result failures give one safe next step without replaying the chat', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', { agent, aiReadsText: true, sources: {}, folders: [] });
  useEmbedder(async (texts) => texts.map(() => [1, ...Array(383).fill(0)]));
  t.after(() => {
    useCliRunner(null);
    useEmbedder(null);
  });
  const secret = 'fixture@example.invalid';
  const cases = [
    [{ error: 'sign-in', type: 'error' }, 'sign-in', /Reconnect Claude/],
    [{ errors: ['OAuth token has expired'] }, 'sign-in', /AI providers/],
    [
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } },
      'limit',
      /limit resets/
    ],
    [{ type: 'assistant', error: 'model_not_found' }, 'claude-model', /another model/],
    [
      { result: 'There is an issue with the selected model (fable).' },
      'claude-model',
      /another model/
    ],
    [{ errors: ['--effort xhigh is not supported'] }, 'claude-effort', /Lower the reasoning/],
    [{ result: 'This model does not support max effort' }, 'claude-effort', /Lower the reasoning/],
    [{ startup_failure_reason: 'config_file_invalid' }, 'claude-settings', /profile settings/],
    [{ startup_failure_reason: 'resume_target_not_found' }, 'claude-session', /new chat/],
    [{ stop_reason: 'refusal' }, 'claude-refused', /new message/],
    [{ result: 'Unknown provider failure' }, 'claude-stopped', /connection/]
  ] as const;
  for (const [event, reason, next] of cases) {
    const stdout = JSON.stringify({ type: 'result', is_error: true, result: secret, ...event });
    const fake = fakeCli(() => ({ code: 1, stdout }));
    useCliRunner(fake.runner);
    const chat = await answerQuestion({
      chat: 'pottery',
      question: 'How is my pottery class going?'
    });
    assert.equal(chat.failed, true);
    assert.equal(chat.claudeStop, reason, stdout);
    assert.match(chat.answer, next);
    assert.ok(!chat.answer.includes(secret));
    assert.equal(fake.runs.length, 1);
    assert.equal(chat.signIn?.cli, reason === 'sign-in' ? 'claude' : undefined);
  }
});

test('a stale Claude pin or unsupported effort never reaches the runner', async (t) => {
  const { withChatTarget } = await import('#lib/server/chat-context.ts');
  const { callAi } = await import('#lib/server/ai/call.ts');
  const { sealedAsk } = await import('./fake-cli.ts');
  const mem = await memory();
  await mem.setSetting('access', { agent, aiReadsText: true, sources: {}, folders: [] });
  const fake = fakeCli(() => ({ text: 'unexpected' }));
  useCliRunner(fake.runner);
  t.after(() => useCliRunner(null));
  const stale = { ...agent, profileDir: join(root, 'removed') };
  const chat = await withChatTarget(
    { primary: stale, agent: stale, model: undefined, effort: undefined },
    () => answerQuestion({ chat: 'pottery', question: 'How are classes?' })
  );
  assert.equal(chat.claudeStop, 'claude-profile');
  assert.match(chat.answer, /AI profile/);
  const req = {
    ...(await sealedAsk('chat', 'fixture', 'question')),
    ms: 5000,
    permit: { scope: 'chat:pottery', chat: 'pottery', where: 'A chat' }
  };
  assert.deepEqual(await callAi({ ...req, agent: stale }), {
    ok: false,
    why: 'claude-profile',
    ledgerId: null
  });
  assert.deepEqual(await callAi({ ...req, agent, effort: 'unsupported' }), {
    ok: false,
    why: 'claude-effort',
    ledgerId: null
  });
  assert.equal(fake.runs.length, 0);
});
