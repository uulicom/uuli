import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, afterEach } from 'node:test';
import { useThrowawayHome } from './home.ts';

const home = join(useThrowawayHome('provider-login', { scan: true }), 'home');
const { memory } = await import('@uuli/memory');
const { POST, _useConnectRunner } = await import('../src/routes/api/connect/+server.ts');
const { providerPage } = await import('../src/lib/server/provider-login.ts');
const url = new URL('http://127.0.0.1:4611/api/connect');
async function post(body: object, origin = url.origin) {
  const request = new Request(url, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return POST({ url, request } as never);
}
async function ask(body: object) {
  return (await post(body)).json();
}
afterEach(() => _useConnectRunner(null));

test('only a complete provider authorization page is offered for a second click', () => {
  const link = 'https://auth.openai.com/oauth/authorize?state=fake';
  assert.equal(providerPage('codex', 'http://localhost:1455\n' + link + '\n'), link);
  assert.equal(providerPage('codex', link), link);
  const page = 'https://claude.ai/oauth/authorize?client_id=abc';
  assert.equal(providerPage('claude', 'Open ' + page), page);
  assert.equal(providerPage('claude', '(' + page + ').'), page);
  for (const line of [
    'https://auth.openai.com.example.org/oauth/authorize?x=1\n',
    'https://test@auth.openai.com/oauth/authorize?x=1\n',
    'https://auth.openai.com/help?x=1\n'
  ])
    assert.equal(providerPage('codex', line), undefined);
  assert.equal(providerPage('claude', link + '\n'), undefined);
});

test('Windows passes only system and profile paths through the clean environment', async () => {
  const { windowsProfileEnv } = await import('../src/lib/server/agent-env.ts');
  const paths = {
    SystemRoot: 'C:\\Windows',
    APPDATA: 'fictional',
    Temp: 'scratch',
    UserProfile: 'Example'
  };
  const env = {
    ...paths,
    CLAUDE_CODE_OAUTH_TOKEN: 'example',
    UULI_HOME: 'example',
    SHELL: 'other',
    NODE_OPTIONS: 'other'
  };
  assert.deepEqual(windowsProfileEnv(env, 'win32'), paths);
  assert.deepEqual(windowsProfileEnv(env, 'linux'), {});
});

test('the default Claude profile keeps its Keychain identity and a second click joins an active login', async () => {
  const profileDir = join(home, '.claude');
  const picked = { cli: 'claude', profileDir, interactive: true };
  const wait = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let calls = 0;
  let signInEnv: NodeJS.ProcessEnv = {};
  _useConnectRunner(async (_cmd, args, env, _input, watch) => {
    if (!watch) return { ok: false, out: '{"loggedIn":false}' };
    calls++;
    signInEnv = env;
    assert.deepEqual(args, ['auth', 'login']);
    watch.output('stderr', 'https://claude.ai/oauth/');
    watch.output('stderr', 'authorize?state=fic');
    watch.output('stderr', 'tional');
    started.resolve();
    await wait.promise;
    return { ok: true, out: 'private output' };
  });
  const { pending: id } = await ask(picked);
  assert.ok(id);
  await Promise.race([started.promise, delay(1200)]);
  try {
    assert.equal((await ask(picked)).pending, id);
    assert.equal(calls, 1);
    assert.equal(signInEnv.CLAUDE_CONFIG_DIR, undefined);
    assert.equal(signInEnv.UULI_HOME, undefined);
    if (process.platform === 'win32') {
      assert.equal(signInEnv.USERPROFILE, process.env.USERPROFILE);
      assert.equal(signInEnv.APPDATA, process.env.APPDATA);
    }
    const r = await ask({ action: 'progress', id });
    assert.equal(r.signInUrl, 'https://claude.ai/oauth/authorize?state=fictional');
    assert.doesNotMatch(JSON.stringify(r), /diagnostic/);
    const [row] = await (await memory()).egress({ limit: 1 });
    assert.equal(row.purpose, 'provider-login');
    assert.equal(row.profile, null);
    assert.equal(row.bytes, 0);
  } finally {
    wait.resolve();
  }
  let result;
  for (let i = 0; i < 50; i++) {
    result = await ask({ action: 'progress', id });
    if (!result.pending) break;
    await delay(20);
  }
  assert.deepEqual(result, { ok: true, message: '' });
  assert.equal((await ask({ ...picked, interactive: false })).ok, false);
});

test('only the selected named Codex profile receives login and Cancel ends it', async () => {
  const profileDir = join(home, '.codex-work');
  mkdirSync(profileDir);
  writeFileSync(join(profileDir, 'config.toml'), '');
  const started = Promise.withResolvers<AbortSignal>();
  _useConnectRunner(async (_cmd, args, env, _input, watch) => {
    if (!watch) return { ok: false, out: 'Not logged in' };
    assert.equal(env.CODEX_HOME, profileDir);
    assert.deepEqual(args, ['login']);
    started.resolve(watch.signal);
    await new Promise((resolve) => watch.signal.addEventListener('abort', resolve, { once: true }));
    return { ok: false, out: '' };
  });
  const { pending: id } = await ask({ cli: 'codex', profileDir, interactive: true });
  const signal = await Promise.race([started.promise, delay(1200)]);
  assert.ok(signal);
  assert.equal((await ask({ action: 'cancel', id })).ok, false);
  assert.ok(signal.aborted);
});

test('an unreadable status never starts a login, nor can an unlisted folder or foreign origin', async () => {
  const picked = { cli: 'claude', profileDir: join(home, '.claude'), interactive: true };
  let calls = 0;
  _useConnectRunner(async () => {
    calls++;
    return { ok: false, out: 'unreadable' };
  });
  assert.equal((await ask(picked)).pending, undefined);
  assert.equal(calls, 1);
  const alias = join(home, '.claude-link');
  symlinkSync(picked.profileDir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const profileDir of [alias, home, join(home, '..')])
    await assert.rejects(ask({ ...picked, profileDir }), { status: 400 });
  await assert.rejects(post(picked, 'https://example.org'), { status: 403 });
  await (await memory()).setSetting('access', { privateMode: true });
  assert.equal((await post(picked)).status, 403);
  assert.equal(calls, 1);
});

test('a rejected request can renew the selected login without changing MCP or trusting stale status', async () => {
  const { trackRequest, providerNotice } = await import('#lib/server/ai/health.ts');
  const mem = await memory();
  const agent = { cli: 'codex' as const, profileDir: join(home, '.codex') };
  const access = { agent, aiReadsText: true, sources: {}, folders: [] };
  await mem.setSetting('access', access);
  trackRequest(agent)({ ok: false, why: 'sign-in' });
  const id = providerNotice(access)!.id;
  let verified = false;
  const commands: string[] = [];
  _useConnectRunner(async (cmd, args) => {
    commands.push([cmd, ...args].join(' '));
    return args.length === 1
      ? { ok: true, out: '' }
      : verified
        ? { ok: true, out: 'Logged in using ChatGPT' }
        : { ok: false, out: 'Not logged in' };
  });
  const reconnect = { action: 'reconnect', id };
  assert.equal((await ask({ ...reconnect, id: 'stale' })).ok, false);
  await assert.rejects(post(reconnect, 'https://example.org'), { status: 403 });
  await mem.setSetting('access', { ...access, privateMode: true });
  assert.equal((await post(reconnect)).status, 403);
  await mem.setSetting('access', { ...access, agent: { cli: 'claude' } });
  assert.equal((await ask(reconnect)).ok, false);
  assert.deepEqual(commands, []);
  await mem.setSetting('access', access);
  for (verified of [false, true]) {
    let result = await ask(reconnect);
    assert.ok(result.pending);
    for (let i = 0; i < 80 && result.pending; i++) {
      await delay(20);
      result = await ask({ action: 'progress', id: result.pending });
    }
    assert.equal(result.ok, verified);
    assert.equal(!providerNotice(access), verified);
  }
  assert.deepEqual(commands, [
    'codex login',
    'codex login status',
    'codex login',
    'codex login status'
  ]);
  assert.equal((await ask(reconnect)).ok, false);
});

test('Claude recovery requires the browser account to match the request environment', async (t) => {
  const { trackRequest, providerNotice } = await import('#lib/server/ai/health.ts');
  const { useCliRunner } = await import('#lib/server/ai/run.ts');
  const { fakeCli } = await import('./fake-cli.ts');
  t.after(() => useCliRunner(null));
  const access = {
    agent: { cli: 'claude' as const, profileDir: join(home, '.claude') },
    aiReadsText: true,
    sources: {},
    folders: []
  };
  await (await memory()).setSetting('access', access);
  trackRequest(access.agent)({ ok: false, why: 'sign-in' });
  const id = providerNotice(access)!.id;
  const status = (name: string) =>
    JSON.stringify({ loggedIn: true, email: name + '@example.test' });
  _useConnectRunner(async (_cli, args) => ({
    ok: true,
    out: args.includes('login') ? '' : status('selected')
  }));
  for (const name of ['other', 'selected']) {
    useCliRunner(fakeCli(() => ({ stdout: status(name) })).runner);
    let result = await ask({ action: 'reconnect', id });
    assert.ok(result.pending);
    for (let i = 0; i < 80 && result.pending; i++) {
      await delay(20);
      result = await ask({ action: 'progress', id: result.pending });
    }
    assert.equal(result.ok, name === 'selected');
    assert.equal(!providerNotice(access), name === 'selected');
  }
});

test('a Linux first send checks the pinned login without starting a session or registering tools', async () => {
  const { idOf } = await import('#lib/server/chat-models.ts');
  const mem = await memory();
  const agent = { cli: 'codex' as const, profileDir: join(home, '.codex-orchard') };
  mkdirSync(agent.profileDir, { recursive: true });
  await mem.setSetting('access', { agent, sources: {}, folders: [], aiReadsText: false });
  const body = { action: 'check-chat', chat: 'orchard-check', profile: idOf(agent) };
  let ready = false;
  const calls: string[] = [];
  _useConnectRunner(async (cmd, args, env) => {
    assert.equal(env.CODEX_HOME, agent.profileDir);
    calls.push([cmd, ...args].join(' '));
    return ready
      ? { ok: true, out: 'Logged in using ChatGPT' }
      : { ok: false, out: 'Not logged in' };
  });
  await assert.rejects(post({ ...body, profile: 'other' }), { status: 409 });
  await assert.rejects(post({ ...body, interactive: true }), { status: 400 });
  const fresh = { action: 'check-chat', newChat: true, profile: idOf(agent) };
  await assert.rejects(post({ ...fresh, chat: 'other' }), { status: 400 });
  await assert.rejects(post({ ...fresh, profile: 'removed' }), { status: 409 });
  assert.equal((await ask(fresh)).signedOut, true);
  assert.equal((await ask(body)).signedOut, true);
  ready = true;
  assert.equal((await ask({ ...fresh, profile: undefined })).ok, true);
  assert.equal((await ask(body)).ok, true);
  await mem.setSetting('access', { privateMode: true, agent });
  assert.equal((await post(body)).status, 403);
  assert.equal((await post({ ...fresh, cli: 'ollama' })).status, 403);
  assert.deepEqual(calls, Array(4).fill('codex login status'));
});

test('manual sign-in returns a copyable command only for the default profile and never launches login', async () => {
  await (await memory()).setSetting('access', { privateMode: false });
  const commands: string[] = [];
  _useConnectRunner(async (cmd, args) => {
    commands.push([cmd, ...args].join(' '));
    return { ok: false, out: 'Not logged in' };
  });
  for (const dir of ['.codex', '.codex-manual']) {
    const profileDir = join(home, dir);
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    const result = await ask({ cli: 'codex', profileDir, interactive: false });
    assert.equal(result.signedOut, true);
    assert.equal(result.loginCommand, dir === '.codex' ? 'codex login' : undefined);
    assert.doesNotMatch(result.message, /codex login/);
  }
  assert.deepEqual(commands, ['codex login status', 'codex login status']);
});

test('login diagnostics separate cancellation and timeout from failed exits and omit URLs', async (t) => {
  const { startLogin, loginProgress } = await import('#lib/server/provider-login.ts');
  const { withHistory, record } = await import('#lib/server/diagnostics.ts');
  const { openHistory } = await import('#lib/server/diagnostic-store.ts');
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const db = openHistory(join(home, 'login-events'));
  const secret = 'https://claude.ai/oauth/authorize?state=synthetic-sensitive';
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withHistory(db, async () => {
    for (const reason of ['cancelled', 'timeout', 'failed', 'ok'] as const) {
      const started = Promise.withResolvers<void>();
      const { pending } = startLogin('claude', home, async (watch) => {
        started.resolve();
        watch.output('stdout', secret);
        if (reason === 'cancelled' || reason === 'timeout')
          await new Promise((resolve) =>
            watch.signal.addEventListener('abort', resolve, { once: true })
          );
        return { ok: reason === 'ok' };
      });
      assert.ok(pending);
      await started.promise;
      if (reason === 'cancelled') loginProgress(pending, true);
      if (reason === 'timeout') t.mock.timers.tick(300000);
      for (let i = 0; i < 100; i++) {
        if (
          db.read(0).filter((r) => r.event === 'provider.action').length >
          ['cancelled', 'timeout', 'failed', 'ok'].indexOf(reason)
        )
          break;
        await delay(5);
      }
    }
    record('provider.action', {
      operation: 'login',
      provider: 'claude',
      ms: 2,
      reason: 'failed',
      // @ts-expect-error Raw login output never belongs in diagnostics.
      url: secret
    });
  });
  t.mock.timers.reset();
  const rows = db.read(0).filter((r) => r.event === 'provider.action');
  assert.deepEqual(
    rows.map((r) => [r.level, (r.data as { reason: string }).reason]),
    [
      ['info', 'cancelled'],
      ['warn', 'timeout'],
      ['error', 'failed'],
      ['info', 'ok']
    ]
  );
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /cancelled/);
  assert.ok(!JSON.stringify(rows).includes(secret));
  for (const v of Object.values(files)) assert.ok(!strFromU8(v).includes(secret));
});
