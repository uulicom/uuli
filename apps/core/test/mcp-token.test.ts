import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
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
  const runs: { cmd: string; args: string[]; input?: string }[] = [];
  _useConnectRunner(async (cmd, args, _env, input) => {
    runs.push({ cmd, args, input });
    return { ok: true, out: args[1] === 'list' ? 'uuli: http://127.0.0.1:4600/mcp' : '' };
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
      ['claude mcp remove --scope user uuli', 'claude mcp add-json --scope user uuli -']
    );
    for (const r of runs) {
      assert.ok(!r.args.some((a) => a.includes(token)), 'no argv element holds the token');
      assert.ok(!r.input?.includes(token), 'stdin does not hold the token');
    }
    const added = JSON.parse(runs[1].input ?? '{}') as Record<string, string>;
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
      assert.equal(body.connected, true);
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
