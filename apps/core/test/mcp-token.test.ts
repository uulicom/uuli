import { mcpToken, bridgeReply } from './mcp-fixture.ts';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('mcp-token', { scan: true });
process.env.SHELL = '/usr/bin/true';

const { memory } = await import('@uuli/memory');
const { readSecret, saveSecret, deleteSecret } = await import('../src/lib/server/secrets.ts');
const { memorySecrets, secretStore, useSecretStore } = await import('@uuli/platform');
const { provision, authenticate, profileId, changeGrant, grantFor } =
  await import('../src/lib/server/mcp-grants.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const readyClaude = () => useCliRunner(fakeCli(() => ({ stdout: '{"loggedIn":true}' })).runner);
const { GET, POST, _useConnectRunner, _claudeAddArgs } =
  await import('../src/routes/api/connect/+server.ts');
const TOKEN = { service: 'ai.uuli.mcp', account: 'uuli' };

test('a shared token is never accepted and a failed save cannot grant access', async () => {
  const boundary = secretStore();
  const store = memorySecrets();
  await store.save({ ...TOKEN, label: 'Legacy' }, 'old-t0k');
  useSecretStore({ ...store, save: async () => false });
  const a = { cli: 'claude' as const, profileDir: '/fixture/work' };
  try {
    assert.equal(await authenticate('old-t0k'), null);
    await assert.rejects(provision(a), /could not keep/);
    assert.equal(await grantFor(profileId(a)), null);
  } finally {
    useSecretStore(boundary);
  }
});

test('under node --test with no store set by the test, the keychain is a store in this process and security never starts', async () => {
  const started: string[] = [];
  // Every process start through child_process is recorded and refused, so nothing real runs.
  mock.method(childProcess, 'execFile', (file: string, ...rest: unknown[]) => {
    started.push(file);
    const done = rest.findLast((r) => typeof r === 'function') as
      ((err: Error, out: string) => void) | undefined;
    done?.(new Error('not run under test'), '');
    return { stdin: null };
  });
  syncBuiltinESMExports();
  try {
    const id = { service: 'ai.uuli.test', account: 'uuli' };
    assert.equal(await saveSecret({ ...id, label: 'A test item' }, 's3cret'), true);
    assert.equal(await readSecret(id), 's3cret');
    assert.equal(await deleteSecret(id), true);
    assert.equal(await readSecret(id), null);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(started, []);
});

test('profiles have independent secrets, permissions and revocation', async () => {
  const a = { cli: 'claude' as const, profileDir: '/fixture/work' };
  const b = { ...a, profileDir: '/fixture/personal' };
  const one = await provision(a),
    two = await provision(b);
  assert.notEqual(one, two);
  assert.equal(await provision(a), one);
  assert.equal((await authenticate(one))?.level, 'pending');
  assert.ok(await changeGrant(profileId(a), 'changes'));
  assert.ok(await changeGrant(profileId(b), 'read'));
  assert.equal((await authenticate(one))?.level, 'changes');
  assert.equal((await authenticate(two))?.level, 'read');
  assert.ok(await changeGrant(profileId(a), 'revoke'));
  assert.equal(await authenticate(one), null);
  assert.equal((await authenticate(two))?.level, 'read');
  assert.notEqual(await provision(a), one);
  assert.equal(await authenticate(one), null);
  assert.equal(await (await memory()).getSetting('mcp-token'), null);
});
const windows = process.platform === 'win32';
const system = windows ? 'win32' : process.platform === 'linux' ? 'linux' : 'darwin';

test('Connect gives Claude a credential helper, never the token', async () => {
  const boundary = secretStore();
  useSecretStore(memorySecrets());
  const token = await mcpToken();
  const home = process.env.UULI_SCAN_HOME ?? dir;
  mkdirSync(join(home, '.claude'), { recursive: true });
  const file = join(home, '.claude.json');
  const previous = { type: 'http', url: 'http://127.0.0.1:4600/mcp' };
  writeFileSync(file, JSON.stringify({ mcpServers: { uuli: previous } }));
  const runs: { cmd: string; args: string[]; input?: string }[] = [];
  readyClaude();
  _useConnectRunner(async (cmd, args, _env, input) => {
    runs.push({ cmd, args, input });
    if (cmd === process.execPath) {
      assert.deepEqual(
        input
          ?.trim()
          .split('\n')
          .map((line) => JSON.parse(line).method),
        ['initialize', 'notifications/initialized', 'tools/list']
      );
      return bridgeReply();
    }
    if (args[0] === 'auth') return { ok: true, out: '{"loggedIn":true}' };
    if (args[1] === 'add-json')
      writeFileSync(file, JSON.stringify({ mcpServers: { uuli: JSON.parse(args[5]) } }));
    return {
      ok: true,
      out:
        args[1] === 'get'
          ? 'uuli:\n Scope: User config\n Status: ✔ Connected\n URL: http://127.0.0.1:4700/mcp'
          : ''
    };
  });
  try {
    const res = await POST({
      request: new Request('http://127.0.0.1/api/connect', {
        method: 'POST',
        body: JSON.stringify({ cli: 'claude' })
      }),
      url: new URL('http://127.0.0.1:4700/api/connect')
    } as never);
    assert.equal(((await res.json()) as { ok: boolean }).ok, true);
    assert.deepEqual(
      runs.map(({ cmd, args }) =>
        cmd === process.execPath
          ? 'probe stdio'
          : [cmd, ...(args[1] === 'add-json' ? args.slice(0, 5) : args)].join(' ')
      ),
      [
        'claude auth status --json',
        'claude mcp remove --scope user uuli',
        'claude mcp add-json --scope user uuli',
        windows ? 'probe stdio' : 'claude mcp get uuli'
      ]
    );
    for (const r of runs) {
      assert.ok(!r.args.some((a) => a.includes(token)), 'no argv element holds the token');
      assert.ok(!r.input?.includes(token), 'stdin does not hold the token');
    }
    assert.equal(runs[2].input, undefined);
    const added = JSON.parse(runs[2].args[5]) as Record<string, string>;
    if (windows) {
      assert.equal(added.type, 'stdio');
      assert.equal(added.command, process.execPath);
      assert.deepEqual(added.args, runs[3].args);
      assert.equal(runs[3].args.at(-1), '4700');
    } else {
      assert.equal(added.type, 'http');
      assert.equal(added.url, 'http://127.0.0.1:4700/mcp');
      assert.match(
        added.headersHelper,
        system === 'linux'
          ? /secret-tool lookup -- uuli-service ai\.uuli\.mcp uuli-account uuli-[a-f0-9]{32}/
          : /find-generic-password -s ai\.uuli\.mcp -a uuli-[a-f0-9]{32} -w/
      );
    }
    const keyInFile = async (servers: Record<string, unknown>) => {
      // In the home Uuli reads: Uuli refuses a config folder anywhere else.
      const profile = mkdtempSync(join(process.env.UULI_SCAN_HOME ?? dir, '.claude-'));
      writeFileSync(join(profile, '.claude.json'), JSON.stringify({ mcpServers: servers }));
      const url = new URL(`http://127.0.0.1/api/connect?cli=claude&profile=${profile}`);
      const body = (await (await GET({ url } as never)).json()) as {
        connected: boolean;
        keyInFile: boolean;
      };
      assert.equal(body.connected, false);
      return body.keyInFile;
    };
    const old = { type: 'http', url: 'http://127.0.0.1:4600/mcp' };
    assert.equal(
      await keyInFile({ uuli: { ...old, headers: { Authorization: 'Bearer x' } } }),
      true
    );
    assert.equal(await keyInFile({ uuli: { ...old, headersHelper: 'printf {}' } }), false);
  } finally {
    useCliRunner(null);
    _useConnectRunner(null);
    useSecretStore(boundary);
  }
});

test('Claude 2.1.325 can register and roll back using positional JSON without leaking old settings', async () => {
  const boundary = secretStore();
  useSecretStore(memorySecrets());
  const profileDir = mkdtempSync(join(process.env.UULI_SCAN_HOME ?? dir, '.claude-'));
  const file = join(profileDir, '.claude.json');
  const agent = { cli: 'claude' as const, profileDir };
  const url = new URL('http://127.0.0.1:4700/api/connect');
  const prior = JSON.parse(
    _claudeAddArgs(system, 'http://127.0.0.1:4600/mcp', profileId(agent)).args[5]
  );
  const save = (uuli?: unknown) => writeFileSync(file, JSON.stringify({ mcpServers: { uuli } }));
  const commands: string[][] = [];
  const connect = async () => {
    commands.length = 0;
    const request = new Request(url, { method: 'POST', body: JSON.stringify(agent) });
    return (await POST({ url, request } as never)).json();
  };
  let rejectNew = false,
    rejectRestore = false;
  readyClaude();
  _useConnectRunner(async (_cmd, args, _env, input) => {
    if (args[0] === 'auth') return { ok: true, out: '{"loggedIn":true}' };
    if (_cmd === process.execPath) {
      commands.push(['bridge', 'probe']);
      return bridgeReply();
    }
    commands.push(args);
    assert.equal(input, undefined);
    if (args[1] === 'remove') save();
    if (args[1] === 'add-json') {
      if (args[5] === '-') return { ok: false, out: 'Invalid configuration: : Invalid input' };
      const server = JSON.parse(args[5]);
      if (
        (windows ? server.args?.at(-1) === '4600' : server.url === prior.url)
          ? rejectRestore
          : rejectNew
      )
        return { ok: false, out: 'private CLI detail' };
      save(server);
    }
    return {
      ok: true,
      out:
        args[1] === 'get'
          ? 'uuli:\n Scope: User config\n Status: ✔ Connected\n URL: http://127.0.0.1:4700/mcp'
          : ''
    };
  });
  try {
    assert.equal((await connect()).ok, true);
    assert.deepEqual(
      commands.map((a) => a[1]),
      ['add-json', windows ? 'probe' : 'get']
    );
    assert.equal((await connect()).ok, true);
    assert.deepEqual(
      commands.map((a) => a[1]),
      [windows ? 'probe' : 'get']
    );
    rejectNew = true;
    for (const old of [
      prior,
      {
        type: 'http',
        url: 'http://127.0.0.1:4600/mcp',
        headers: { Authorization: 'Bearer old-secret' }
      }
    ]) {
      save(old);
      const response = await connect();
      assert.equal(response.ok, false);
      assert.match(response.message, /restored the previous registration/);
      assert.deepEqual(
        commands.map((a) => a[1]),
        ['remove', 'add-json', 'add-json']
      );
      assert.deepEqual(JSON.parse(commands[2][5]), prior);
      assert.doesNotMatch(JSON.stringify(commands), /old-secret/);
    }
    rejectRestore = true;
    const failure = await connect();
    assert.equal(failure.ok, false);
    assert.match(failure.message, /or restore/);
    assert.doesNotMatch(failure.message, /private CLI detail/);
    assert.match((await connect()).message, /couldn’t register/);
    for (const custom of [
      { ...prior, headersHelper: 'custom script' },
      { ...prior, url: prior.url + '?key=private' },
      { ...prior, headers: { 'X-Key': 'private' } }
    ]) {
      save(custom);
      assert.match((await connect()).message, /left it unchanged/);
      assert.deepEqual(commands, []);
    }
  } finally {
    useCliRunner(null);
    _useConnectRunner(null);
    useSecretStore(boundary);
  }
});

test('Claude receives one keyless JSON argument with the system credential reader', () => {
  const url = 'http://127.0.0.1:4600/mcp';
  const id = 'a'.repeat(32);
  const mac = _claudeAddArgs('darwin', url, id);
  const pc = _claudeAddArgs('win32', url, id);
  for (const command of [mac, pc]) {
    assert.equal(command.args.length, 6);
    assert.deepEqual(command.args.slice(0, 5), ['mcp', 'add-json', '--scope', 'user', 'uuli']);
    assert.doesNotMatch(command.args[5], /Bearer [\w.-]{20,}/);
    assert.equal(command.input, undefined);
  }
  assert.match(
    mac.args[5],
    /"headersHelper":".*find-generic-password -s ai\.uuli\.mcp -a uuli-[a-f0-9]{32} -w/
  );
  assert.deepEqual(JSON.parse(pc.args[5]), {
    type: 'stdio',
    command: process.execPath,
    args: ['--disable-sigusr1', join(process.cwd(), 'mcp-bridge.mjs'), id, '4600']
  });
});

for (const cli of ['codex', 'grok']) {
  test(
    cli + ' stores a keyless command and must actually list Uuli tools',
    { skip: process.platform !== 'darwin' && process.platform !== 'linux' },
    async (t) => {
      const profile = join(dir, 'home', '.' + cli);
      if (process.platform === 'linux') {
        const before = process.env.DBUS_SESSION_BUS_ADDRESS;
        process.env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=' + join(dir, 'test-bus');
        t.after(() => {
          if (before === undefined) delete process.env.DBUS_SESSION_BUS_ADDRESS;
          else process.env.DBUS_SESSION_BUS_ADDRESS = before;
        });
      }
      mkdirSync(profile, { recursive: true });
      if (cli === 'grok')
        writeFileSync(
          join(profile, 'auth.json'),
          JSON.stringify({ fixture: { expires_at: '2099-01-01T00:00:00Z' } })
        );
      const url = new URL('http://127.0.0.1:4700/api/connect?cli=' + cli);
      const token = await mcpToken();
      const connected = async () => (await (await GET({ url } as never)).json()).connected;
      let enabled = true;
      let reachable = true;
      let initializes = true;
      let command = '';
      let launch: string[] = [];
      let probes = 0;
      _useConnectRunner(async (cmd, args, env, input) => {
        assert.equal(JSON.stringify([args, input]).includes(token), false);
        if (cmd === process.execPath) {
          probes++;
          if (process.platform === 'linux') {
            assert.equal(env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=' + join(dir, 'test-bus'));
            assert.equal(env.XDG_RUNTIME_DIR, process.env.XDG_RUNTIME_DIR);
          }
          assert.deepEqual(args, launch);
          const methods = input!
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line).method);
          assert.deepEqual(methods, ['initialize', 'notifications/initialized', 'tools/list']);
          const hello = initializes
            ? { id: 1, result: { serverInfo: { name: 'uuli' } } }
            : { id: 1, error: { code: -32000 } };
          const list = reachable
            ? { id: 2, result: { tools: [{ name: 'who_am_i' }] } }
            : { id: 2, error: { code: -32000 } };
          return { ok: true, out: JSON.stringify(hello) + '\n' + JSON.stringify(list) };
        }
        assert.equal(cmd, cli);
        if (cli === 'grok') {
          if (args[0] === '--version')
            return { ok: true, out: 'grok 2.0.31 (6601fc1d2a9d, public 1.0.122) [unified]' };
          assert.equal(env.GROK_HOME, profile);
          assert.equal(env.DBUS_SESSION_BUS_ADDRESS, undefined);
          assert.equal(env.XDG_RUNTIME_DIR, undefined);
          for (const app of ['CLAUDE', 'CURSOR'])
            for (const feature of ['AGENTS', 'HOOKS', 'MCPS', 'RULES', 'SKILLS'])
              assert.equal(env['GROK_' + app + '_' + feature + '_ENABLED'], 'false');
        }
        if (args[0] === 'login') return { ok: true, out: 'Logged in using ChatGPT' };
        if (args[1] === 'add') {
          const split = args.indexOf('--');
          assert.deepEqual(
            args.slice(0, split),
            cli === 'codex' ? ['mcp', 'add', 'uuli'] : ['mcp', 'add', '--scope', 'user', 'uuli']
          );
          command = args[split + 1];
          launch = args.slice(split + 2);
          assert.equal(command, process.execPath);
          assert.equal(launch.at(-1), '4700');
          assert.match(launch[1], /mcp-bridge\.mjs$/);
          return { ok: true, out: '' };
        }
        const conf = { type: 'stdio', command, args: launch };
        return {
          ok: true,
          out: JSON.stringify(
            cli === 'codex'
              ? { name: 'uuli', enabled, transport: conf }
              : [{ name: 'uuli', enabled, scope: 'user', command, args: launch }]
          )
        };
      });
      try {
        const request = new Request(url, {
          method: 'POST',
          body: JSON.stringify({ cli, profileDir: profile })
        });
        assert.equal((await (await POST({ request, url } as never)).json()).ok, true);
        assert.equal(await connected(), true);
        initializes = false;
        assert.equal(await connected(), false);
        initializes = true;
        reachable = false;
        assert.equal(await connected(), false);
        enabled = false;
        assert.equal(await connected(), false);
        enabled = true;
        command = '/untrusted';
        assert.equal(await connected(), false);
        assert.equal(probes, 4);
      } finally {
        _useConnectRunner(null);
      }
    }
  );
}

test('signed-out profiles get instructions before any registration changes', async () => {
  const url = new URL('http://127.0.0.1:4600/api/connect');
  _useConnectRunner(async (_cmd, args) => {
    assert.ok(args[0] === 'login' || args[0] === 'auth');
    return { ok: true, out: args[0] === 'login' ? 'Not logged in' : '{"loggedIn":false}' };
  });
  try {
    for (const cli of ['claude', 'codex']) {
      mkdirSync(join(dir, 'home', '.' + cli), { recursive: true });
      const request = new Request(url, { method: 'POST', body: JSON.stringify({ cli }) });
      const reply = await (await POST({ url, request } as never)).json();
      assert.equal(reply.ok, false);
      assert.equal(reply.signedOut, true);
      assert.match(reply.message, /Sign in/);
      assert.equal(reply.loginCommand, cli === 'claude' ? 'claude auth login' : 'codex login');
      assert.ok(!reply.message.includes(reply.loginCommand));
    }
  } finally {
    _useConnectRunner(null);
  }
});

test('Dev checks supported sign-ins without touching the installed MCP registrations', async () => {
  const { handleMcp } = await import('../src/lib/server/mcp.ts');
  const before = process.env.VITE_UULI_DESKTOP_DEV;
  const calls: string[] = [];
  const normalToken = await mcpToken();
  process.env.VITE_UULI_DESKTOP_DEV = 'daily';
  readyClaude();
  _useConnectRunner(async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (args[0] === 'auth') return { ok: true, out: '{"loggedIn":true}' };
    if (args[0] === 'login') return { ok: true, out: 'Logged in using ChatGPT' };
    if (args[0] === '--version') return { ok: true, out: 'grok 1.0.77' };
    throw new Error('Dev tried to manage an external connection');
  });
  try {
    for (const cli of process.platform === 'darwin'
      ? ['claude', 'codex', 'grok']
      : ['claude', 'codex']) {
      const profileDir = join(dir, 'home', '.' + cli);
      mkdirSync(profileDir, { recursive: true });
      if (cli === 'grok')
        writeFileSync(
          join(profileDir, 'auth.json'),
          JSON.stringify({ fixture: { expires_at: '2099-01-01T00:00:00Z' } })
        );
      const url = new URL('http://127.0.0.1:4610/api/connect?cli=' + cli);
      const connected = async () => (await (await GET({ url } as never)).json()).connected;
      if (cli === 'grok' && process.platform !== 'darwin' && process.platform !== 'linux') {
        await assert.rejects(connected(), { status: 400 });
        continue;
      }
      assert.equal(await connected(), false);
      const request = new Request(url, {
        method: 'POST',
        body: JSON.stringify({ cli, profileDir })
      });
      assert.equal((await (await POST({ request, url } as never)).json()).ok, true);
      assert.equal(await connected(), true);
    }
    assert.equal(
      calls.some((line) => line.includes('mcp')),
      false
    );
    const denied = await handleMcp(
      new Request('http://127.0.0.1:4610/mcp', {
        headers: { authorization: 'Bearer ' + normalToken }
      })
    );
    assert.equal(denied.status, 403);
  } finally {
    useCliRunner(null);
    _useConnectRunner(null);
    if (before === undefined) delete process.env.VITE_UULI_DESKTOP_DEV;
    else process.env.VITE_UULI_DESKTOP_DEV = before;
  }
});

test('a cached port-only bridge launch explains how to reconnect without picking a profile', () => {
  const input = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'initialize' }) + '\n';
  const reply = JSON.parse(
    childProcess.execFileSync(
      process.execPath,
      [join(import.meta.dirname, '../mcp-bridge.mjs'), '4600'],
      { input, encoding: 'utf8' }
    )
  );
  assert.equal(reply.id, 7);
  assert.equal(reply.result, undefined);
  assert.match(reply.error.message, /Reconnect.*reload tools or start a new session/);
});
