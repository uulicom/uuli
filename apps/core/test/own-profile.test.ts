// A request can name an AI config folder; Uuli uses one only if it is this login's own (2026-12-10).
// The folder decides which programs the AI app starts, so another account's folder could run its
// code as this one.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { bridgeReply } from './mcp-fixture.ts';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('own-profile', { scan: true });
// The home Uuli reads, where its AI logins are found.
const home = join(dir, 'home');

const { agentEnv, ForeignProfileError, ownProfileDir } =
  await import('../src/lib/server/agent-env.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const readyClaude = () => useCliRunner(fakeCli(() => ({ stdout: '{"loggedIn":true}' })).runner);
const { GET, POST, _useConnectRunner } = await import('../src/routes/api/connect/+server.ts');

const mine = join(home, '.claude-work');
mkdirSync(mine);
const elsewhere = join(dir, 'shared', 'x');
mkdirSync(elsewhere, { recursive: true });

test('an entry in the profile is insufficient when Claude cannot reach Uuli', async () => {
  const endpoint = 'http://127.0.0.1:4600/mcp';
  const { _claudeAddArgs } = await import('../src/routes/api/connect/+server.ts');
  const { profileId, provision } = await import('../src/lib/server/mcp-grants.ts');
  const agent = { cli: 'claude' as const, profileDir: mine };
  await provision(agent);
  const server = JSON.parse(
    _claudeAddArgs(
      process.platform === 'win32' ? 'win32' : 'darwin',
      endpoint,
      profileId(agent)
    ).args.at(-1)!
  );
  writeFileSync(join(mine, '.claude.json'), JSON.stringify({ mcpServers: { uuli: server } }));
  let response = 'Status: ✘ Failed to connect';
  readyClaude();
  _useConnectRunner(async (_cmd, args) =>
    _cmd === process.execPath
      ? bridgeReply(response.endsWith('✔ Connected'))
      : {
          ok: true,
          out:
            args[0] === 'auth'
              ? '{"loggedIn":true}'
              : 'uuli:\n Scope: User config\n URL: ' + endpoint + '\n ' + response
        }
  );
  try {
    const connected = async (port: number) => {
      const url = new URL('http://127.0.0.1:' + port + '/api/connect?cli=claude');
      url.searchParams.set('profile', mine);
      return (await (await GET({ url } as never)).json()).connected;
    };
    assert.equal(await connected(4600), false);
    response = 'Status: ✔ Connected';
    assert.equal(await connected(4600), true);
    assert.equal(await connected(4601), false);
  } finally {
    useCliRunner(null);
    _useConnectRunner(null);
  }
});

test('a folder in the login home that only this login can write is its own', () => {
  assert.equal(ownProfileDir(mine, home), true);
});

test('a folder outside every home, or missing, is not', () => {
  assert.equal(ownProfileDir(elsewhere, home), false);
  assert.equal(ownProfileDir(join(home, 'nope'), home), false);
  assert.equal(ownProfileDir(join(home, '..', 'shared', 'x'), home), false);
});

test('a link in the home that points outside it is not', () => {
  const link = join(home, '.claude-linked');
  symlinkSync(elsewhere, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(ownProfileDir(link, home), false);
});

test(
  'a folder others can write to is not, even in the home',
  { skip: process.platform === 'win32' ? 'no mode bits on Windows' : false },
  () => {
    const open = join(home, '.claude-open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    assert.equal(ownProfileDir(open, home), false);
  }
);

test('the AI environment refuses a foreign folder and keeps the default and own ones', () => {
  assert.throws(
    () => agentEnv({ cli: 'claude', profileDir: elsewhere }, '/usr/bin'),
    ForeignProfileError
  );
  assert.equal(agentEnv({ cli: 'claude' }, '/usr/bin').CLAUDE_CONFIG_DIR, undefined);
  assert.equal(agentEnv({ cli: 'claude', profileDir: mine }, '/usr/bin').CLAUDE_CONFIG_DIR, mine);
});

test('Connect refuses a foreign folder before any AI app starts', async () => {
  const runs: string[] = [];
  _useConnectRunner(async (cmd, args) => {
    runs.push([cmd, ...args].join(' '));
    return { ok: true, out: '' };
  });
  try {
    const url = new URL(`http://127.0.0.1/api/connect?cli=claude&profile=${elsewhere}`);
    await assert.rejects(GET({ url } as never), (e: { status?: number }) => e.status === 400);
    const post = (body: unknown) =>
      POST({
        request: new Request('http://127.0.0.1/api/connect', {
          method: 'POST',
          body: JSON.stringify(body)
        }),
        url: new URL('http://127.0.0.1:4600/api/connect')
      } as never);
    await assert.rejects(
      post({ cli: 'claude', profileDir: elsewhere }),
      (e: { status?: number }) => e.status === 400
    );
    await assert.rejects(
      post({ cli: 'sh', profileDir: mine }),
      (e: { status?: number }) => e.status === 400
    );
    assert.deepEqual(runs, [], 'nothing ran');
  } finally {
    _useConnectRunner(null);
  }
});

test('Claude setup reports the failing stage without the profile or sign-in output', async (t) => {
  const { withHistory } = await import('#lib/server/diagnostics.ts');
  const { openHistory } = await import('#lib/server/diagnostic-store.ts');
  const db = openHistory(join(dir, 'checks'));
  const url = new URL('http://127.0.0.1:4600/api/connect?cli=claude');
  url.searchParams.set('profile', mine);
  const secret = 'demo-private@example.invalid';
  t.after(() => {
    _useConnectRunner(null);
    db.close();
  });
  await withHistory(db, async () => {
    for (const response of [
      { ok: true, out: JSON.stringify({ loggedIn: false, email: secret }) },
      { ok: false, out: secret, failure: 'timeout' as const },
      { ok: true, out: secret }
    ]) {
      _useConnectRunner(async () => response);
      assert.equal((await (await GET({ url } as never)).json()).connected, false);
    }
  });
  const rows = db.read(0).filter((r) => r.event === 'provider.check');
  assert.deepEqual(
    rows.map((r) => 'reason' in r.data && r.data.reason),
    ['signed-out', 'timeout', 'unrecognized']
  );
  assert.ok(!JSON.stringify(rows).includes(secret));
  assert.ok(!JSON.stringify(rows).includes(mine));
});

test('a refused MCP origin records a category separate from agent sign-in', async (t) => {
  const { withHistory } = await import('#lib/server/diagnostics.ts');
  const { openHistory } = await import('#lib/server/diagnostic-store.ts');
  const { handleMcp } = await import('#lib/server/mcp.ts');
  const db = openHistory(join(dir, 'origin'));
  t.after(() => db.close());
  const origin = 'https://fictional-private.example.invalid';
  const response = await withHistory(db, () =>
    handleMcp(
      new Request('http://127.0.0.1/mcp', {
        method: 'POST',
        headers: { origin, authorization: 'Bearer private-example' }
      })
    )
  );
  assert.equal(response.status, 403);
  const rows = db.read(0);
  assert.deepEqual(
    rows.map((r) => [r.event, r.data]),
    [['mcp.denied', { reason: 'origin' }]]
  );
  assert.ok(!JSON.stringify(rows).includes('private'));
});
