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
const { mcpToken, TOKEN_SERVICE, TOKEN_ACCOUNT } = await import('../src/lib/server/mcp.ts');
const { GET, POST, _useConnectRunner, _claudeAddArgs } =
  await import('../src/routes/api/connect/+server.ts');
const TOKEN = { service: TOKEN_SERVICE, account: TOKEN_ACCOUNT };

// First, before any test here gets a token: `mcpToken` keeps a token it handed out for a minute in
// module state, and a refusal is never kept, so run after a test that got one, these calls would
// answer from that and never reach the store.
test('a keychain that refuses the token never gets a new one handed out: the old one stays in use, or Uuli says it could not keep one', async () => {
  const boundary = secretStore();
  const store = memorySecrets();
  let saves = 0;
  useSecretStore({
    read: (id) => store.read(id),
    save: async () => {
      saves += 1;
      return false;
    },
    delete: (id) => store.delete(id)
  });
  try {
    const mem = await memory();
    await mem.setSetting('mcp-token', 'old-t0k');

    assert.equal(await mcpToken(), 'old-t0k', 'the old token is still used');
    assert.equal(saves, 1, 'the keychain was asked to keep it');
    assert.equal(await mem.getSetting('mcp-token'), 'old-t0k', 'the old token stays in settings');
    assert.equal(await readSecret(TOKEN), null, 'the keychain holds nothing');

    assert.equal(await mcpToken(), 'old-t0k', 'a second call still answers the old token');
    assert.equal(saves, 2, 'a refusal is not kept, so the keychain is asked again');

    await mem.db.query(`delete from settings where key = 'mcp-token'`);
    await assert.rejects(mcpToken(), /could not keep its MCP token/);
    assert.equal(saves, 3, 'the keychain was asked to keep a new token');
    assert.equal(await readSecret(TOKEN), null, 'no token is kept in the keychain');
    assert.equal(await mem.getSetting('mcp-token'), null, 'no token is put in settings');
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

test('the token lives in the keychain, and a settings copy moves there once', async () => {
  const boundary = secretStore();
  const store = memorySecrets();
  const calls: string[] = [];
  useSecretStore({
    read: (id) => (calls.push('read'), store.read(id)),
    save: (id, value) => (calls.push('save'), store.save(id, value)),
    delete: (id) => (calls.push('delete'), store.delete(id))
  });
  try {
    const mem = await memory();
    await mem.setSetting('mcp-token', 't0k');

    assert.equal(await mcpToken(), 't0k');
    assert.equal(await readSecret(TOKEN), 't0k');
    assert.equal(await mem.getSetting('mcp-token'), null, 'the settings copy is gone');
    const writes = () => calls.filter((c) => c === 'save').length;
    assert.equal(writes(), 1);

    const before = calls.length;
    assert.equal(await mcpToken(), 't0k');
    assert.equal(writes(), 1, 'a second call does not write again');
    assert.equal(calls.length, before, 'within a minute, a second call does not read the keychain');
  } finally {
    useSecretStore(boundary);
  }
});

test('Connect gives Claude a helper that reads the Keychain, never the token', async () => {
  const boundary = secretStore();
  useSecretStore(memorySecrets());
  const token = await mcpToken();
  const home = process.env.UULI_SCAN_HOME ?? dir;
  mkdirSync(join(home, '.claude'), { recursive: true });
  const file = join(home, '.claude.json');
  const previous = { type: 'http', url: 'http://127.0.0.1:4600/mcp' };
  writeFileSync(file, JSON.stringify({ mcpServers: { uuli: previous } }));
  const runs: { cmd: string; args: string[]; input?: string }[] = [];
  _useConnectRunner(async (cmd, args, _env, input) => {
    runs.push({ cmd, args, input });
    if (args[0] === 'auth') return { ok: true, out: '{"loggedIn":true}' };
    if (args[1] === 'add-json')
      writeFileSync(file, JSON.stringify({ mcpServers: { uuli: JSON.parse(input!) } }));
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
      runs.map((r) => [r.cmd, ...r.args].join(' ')),
      [
        'claude auth status --json',
        'claude mcp remove --scope user uuli',
        'claude mcp add-json --scope user uuli -',
        'claude mcp get uuli'
      ]
    );
    for (const r of runs) {
      assert.ok(!r.args.some((a) => a.includes(token)), 'no argv element holds the token');
      assert.ok(!r.input?.includes(token), 'stdin does not hold the token');
    }
    const added = JSON.parse(runs[2].input ?? '{}') as Record<string, string>;
    assert.equal(added.type, 'http');
    assert.equal(added.url, 'http://127.0.0.1:4700/mcp');
    assert.match(added.headersHelper, /find-generic-password -s ai\.uuli\.mcp -a uuli -w/);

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
    _useConnectRunner(null);
    useSecretStore(boundary);
  }
});

test("on the Mac Claude gets the helper on stdin and never the token; on Windows main's header", () => {
  const url = 'http://127.0.0.1:4600/mcp';
  const token = 'a-fictional-token';
  const mac = _claudeAddArgs('darwin', url, token);
  assert.deepEqual(mac.args, ['mcp', 'add-json', '--scope', 'user', 'uuli', '-']);
  assert.match(
    mac.input ?? '',
    /"headersHelper":".*find-generic-password -s ai\.uuli\.mcp -a uuli -w/
  );
  assert.ok(!mac.args.some((a) => a.includes(token)), 'no Mac argument holds the token');
  assert.ok(!mac.input?.includes(token), 'the Mac input does not hold the token');
  const pc = _claudeAddArgs('win32', url, token);
  assert.deepEqual(pc.args, [
    'mcp',
    'add',
    '--scope',
    'user',
    '--transport',
    'http',
    'uuli',
    url,
    '--header',
    `Authorization: Bearer ${token}`
  ]);
  assert.equal(pc.input, undefined, 'nothing goes in on stdin on Windows');
});

for (const cli of ['codex', 'grok']) {
  test(
    cli + ' stores a keyless Mac command and must actually list Uuli tools',
    { skip: process.platform !== 'darwin' },
    async () => {
      const profile = join(dir, 'home', '.' + cli);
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
      let command = '';
      let launch: string[] = [];
      let probes = 0;
      _useConnectRunner(async (cmd, args, env, input) => {
        assert.equal(JSON.stringify([args, input]).includes(token), false);
        if (cmd === process.execPath) {
          probes++;
          assert.deepEqual(args, launch);
          assert.equal(JSON.parse(input!).method, 'tools/list');
          return {
            ok: true,
            out: JSON.stringify(
              reachable
                ? { id: 1, result: { tools: [{ name: 'who_am_i' }] } }
                : { id: 1, error: { code: -32000 } }
            )
          };
        }
        assert.equal(cmd, cli);
        if (cli === 'grok') {
          if (args[0] === '--version') return { ok: true, out: 'grok 1.0.77' };
          assert.equal(env.GROK_HOME, profile);
          assert.equal(env.GROK_CLAUDE_MCPS_ENABLED, 'false');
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
              : [{ name: 'uuli', enabled, scope: 'user', ...conf }]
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
        reachable = false;
        assert.equal(await connected(), false);
        enabled = false;
        assert.equal(await connected(), false);
        enabled = true;
        command = '/untrusted';
        assert.equal(await connected(), false);
        assert.equal(probes, 3);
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
      assert.match(reply.message, /login/);
    }
  } finally {
    _useConnectRunner(null);
  }
});

test('Dev checks all three sign-ins without touching the installed MCP registrations', async () => {
  const { handleMcp } = await import('../src/lib/server/mcp.ts');
  const before = process.env.VITE_UULI_DESKTOP_DEV;
  const calls: string[] = [];
  const normalToken = await mcpToken();
  process.env.VITE_UULI_DESKTOP_DEV = 'daily';
  _useConnectRunner(async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (args[0] === 'auth') return { ok: true, out: '{"loggedIn":true}' };
    if (args[0] === 'login') return { ok: true, out: 'Logged in using ChatGPT' };
    if (args[0] === '--version') return { ok: true, out: 'grok 1.0.77' };
    throw new Error('Dev tried to manage an external connection');
  });
  try {
    for (const cli of ['claude', 'codex', 'grok']) {
      const profileDir = join(dir, 'home', '.' + cli);
      mkdirSync(profileDir, { recursive: true });
      if (cli === 'grok')
        writeFileSync(
          join(profileDir, 'auth.json'),
          JSON.stringify({ fixture: { expires_at: '2099-01-01T00:00:00Z' } })
        );
      const url = new URL('http://127.0.0.1:4610/api/connect?cli=' + cli);
      const connected = async () => (await (await GET({ url } as never)).json()).connected;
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
    _useConnectRunner(null);
    if (before === undefined) delete process.env.VITE_UULI_DESKTOP_DEV;
    else process.env.VITE_UULI_DESKTOP_DEV = before;
  }
});
