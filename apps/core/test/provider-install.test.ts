import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';

const home = join(useThrowawayHome('installer', { closeMemory: true }), 'login');
const platform = await import('@uuli/platform');
const { memory } = await import('@uuli/memory');
const mem = await memory();
const calls: { cmd: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
let sandboxed = true;
let found = false;
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    os: 'darwin',
    isSandboxed: () => sandboxed,
    findTool: () => (found ? { file: 'already installed', args: [] } : null),
    pathDirs: async () => [join(home, '.local', 'bin')],
    run: async (cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => {
      calls.push({ cmd, args, env: opts.env });
      return { ok: true, stdout: 'a different installer', stderr: '' };
    }
  }
});
mock.module('#lib/server/homes.ts', {
  // The fixture emulates the Mac picker even when tests run on a Linux host.
  exports: {
    ...(await import('#lib/server/homes.ts')),
    readHome: () => home,
    interactiveSignIn: () => true
  }
});
const {
  installationChoices,
  installationProgress,
  installProvider,
  stageGrokInstaller,
  verifiedInstall
} = await import('#lib/server/ai/provider-install.ts');
const { POST } = await import('../src/routes/api/connect/+server.ts');
const url = new URL('http://127.0.0.1:4611/api/connect');
function request(cli: string, origin = url.origin) {
  return POST({
    url,
    request: new Request(url, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'install', cli })
    })
  } as never);
}
async function finish(id: string) {
  for (let i = 0; i < 120; i++) {
    const r = installationProgress(id);
    if (r && !r.pending) return r;
    await delay(25);
  }
  throw new Error('No installer result');
}

test('installation is unavailable in a sandbox, on foreign requests and in Private', async () => {
  assert.deepEqual(installationChoices([]), []);
  assert.equal(installProvider('grok').ok, false);
  await assert.rejects(request('claude', 'https://example.org'), { status: 403 });
  await assert.rejects(request('another'), { status: 400 });
  await mem.setSetting('access', { privateMode: true });
  try {
    assert.equal((await request('codex')).status, 403);
  } finally {
    await mem.setSetting('access', { privateMode: false });
  }
  assert.equal(calls.length, 0);
});

test('a clean Mac offers each missing provider without starting tools, reuses downloads and fails closed on a changed script', async () => {
  sandboxed = false;
  const cards = installationChoices([]);
  assert.deepEqual(
    cards.map((c) => c.cli),
    ['claude', 'codex', 'grok']
  );
  assert.equal(calls.length, 0);
  const existing = { ...cards[0], path: '/bin/claude', install: false };
  assert.deepEqual(
    installationChoices([existing])
      .filter((c) => c.install)
      .map((c) => c.cli),
    ['codex', 'grok']
  );
  for (const { cli } of cards) {
    const id = installProvider(cli).pending;
    assert.ok(id);
    assert.equal(installProvider(cli).pending, id);
    assert.equal(installationChoices([]).find((c) => c.cli === cli)?.installing, id);
    const r = await finish(id);
    assert.equal(r.ok, false);
    assert.match(r.message, /changed/);
    const [row] = await mem.egress({ limit: 1 });
    assert.equal(row.to, 'installer:' + cli);
    assert.equal(row.purpose, 'install');
    assert.equal(row.ok, false);
    const call = calls.at(-1)!;
    assert.equal(call.cmd, '/usr/bin/curl');
    assert.equal(call.env.HOME, home);
    assert.equal(call.env.UULI_HOME, undefined);
    assert.equal(call.env.GROK_DEPLOYMENT_KEY, undefined);
    assert.ok(call.args.includes('=https'));
  }
  assert.deepEqual(
    calls.map((c) => c.args.at(-1)),
    [
      'https://claude.ai/install.sh',
      'https://chatgpt.com/codex/install.sh',
      'https://x.ai/cli/unified/install.sh'
    ]
  );
  found = true;
  assert.equal((await finish(installProvider('claude').pending!)).ok, true);
  assert.equal(calls.length, 3);
});

test(
  'Grok installs only its verified executable on the desktop search path',
  { skip: process.platform === 'win32' },
  async () => {
    const profile = join(home, '.grok');
    const aliases = join(home, '.local', 'bin');
    mkdirSync(profile, { mode: 0o700 });
    mkdirSync(aliases, { recursive: true });
    writeFileSync(join(profile, 'config.toml'), 'original');
    writeFileSync(join(aliases, 'agent'), 'original');
    const dirs = platform.combinePath('darwin', '', home).filter((p) => p.startsWith(home));
    const discover = () => platform.findTool('grok', dirs, 'darwin');
    assert.equal(discover(), null);
    let staging = '';
    const fixture = async ({ cwd, env }: { cwd: string; env: NodeJS.ProcessEnv }) => {
      staging = cwd;
      assert.notEqual(cwd, home);
      assert.equal(env.HOME, cwd);
      assert.equal(env.GROK_HOME, join(cwd, '.grok'));
      assert.equal(env.TMPDIR, cwd);
      assert.equal(env.CURSOR_CONFIG_DIR, undefined);
      assert.equal(env.XAI_API_KEY, undefined);
      const dir = env.GROK_HOME!;
      const name = 'agent-host-2.0.31-macos-aarch64';
      mkdirSync(join(dir, 'bin'), { recursive: true });
      mkdirSync(join(dir, 'downloads'));
      writeFileSync(join(dir, 'downloads', name), 'executable', { mode: 0o755 });
      symlinkSync('../downloads/' + name, join(dir, 'bin', 'agent-host'));
      symlinkSync('agent-host', join(dir, 'bin', 'grok'));
      writeFileSync(join(dir, 'config.toml'), 'changed');
      mkdirSync(join(cwd, '.local', 'bin'), { recursive: true });
      writeFileSync(join(cwd, '.local', 'bin', 'agent'), 'changed');
      return { ok: true, stdout: '', stderr: '' };
    };
    assert.ok((await stageGrokInstaller(home, fixture)).ok);
    assert.equal(existsSync(staging), false);
    const file = join(profile, 'bin', 'grok');
    assert.equal(discover()?.file, file);
    assert.equal(readFileSync(file, 'utf8'), 'executable');
    assert.deepEqual(readdirSync(join(profile, 'bin')), ['grok']);
    assert.equal(readFileSync(join(profile, 'config.toml'), 'utf8'), 'original');
    assert.equal(readFileSync(join(aliases, 'agent'), 'utf8'), 'original');
    writeFileSync(file, 'existing');
    await assert.rejects(stageGrokInstaller(home, fixture), { code: 'EEXIST' });
    assert.equal(readFileSync(file, 'utf8'), 'existing');
    assert.equal(existsSync(staging), false);
    const outside = await stageGrokInstaller(home, async ({ cwd }) => {
      staging = cwd;
      mkdirSync(join(cwd, '.grok', 'bin'), { recursive: true });
      symlinkSync(file, join(cwd, '.grok', 'bin', 'grok'));
      return { ok: true, stdout: '', stderr: '' };
    });
    assert.equal(outside.ok, false);
    assert.equal(existsSync(staging), false);
  }
);

test('a verified installer must succeed and leave a discoverable tool, with actionable failures and no raw output', async () => {
  const fixture = 'a simulated installer';
  const digest = createHash('sha256').update(fixture).digest('hex');
  let starts = 0;
  const check = (script: string | null, problem: string, visible: boolean) =>
    verifiedInstall(
      script,
      digest,
      async (input) => {
        starts++;
        assert.equal(input, fixture);
        return { ok: !problem, stdout: '', stderr: 'private diagnostic ' + problem };
      },
      () => visible
    );
  assert.match((await check(null, '', false)).message, /download/);
  assert.match((await check('partial', '', true)).message, /changed/);
  assert.equal(starts, 0);
  assert.match((await check(fixture, '', false)).message, /can’t find/);
  assert.match((await check(fixture, 'EACCES', false)).message, /permissions/);
  assert.match((await check(fixture, 'ENOSPC', false)).message, /space/);
  assert.doesNotMatch((await check(fixture, 'other', false)).message, /private diagnostic/);
  assert.equal((await check(fixture, '', true)).ok, true);
});
