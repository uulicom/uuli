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
  for (const line of [
    link,
    'https://auth.openai.com.example.org/oauth/authorize?x=1\n',
    'https://test@auth.openai.com/oauth/authorize?x=1\n',
    'https://auth.openai.com/help?x=1\n'
  ])
    assert.equal(providerPage('codex', line), undefined);
  assert.equal(providerPage('claude', link + '\n'), undefined);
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
    watch.output('stderr', 'authorize?state=fictional\nPrivate diagnostic\n');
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
  symlinkSync(picked.profileDir, alias);
  for (const profileDir of [alias, home, join(home, '..')])
    await assert.rejects(ask({ ...picked, profileDir }), { status: 400 });
  await assert.rejects(post(picked, 'https://example.org'), { status: 403 });
  await (await memory()).setSetting('access', { privateMode: true });
  assert.equal((await post(picked)).status, 403);
  assert.equal(calls, 1);
});
