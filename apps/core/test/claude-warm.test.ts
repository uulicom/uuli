import { mock, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';
import type { DriverHost } from '#lib/server/ai/chat-driver.ts';
import type { CliRun } from '#lib/server/ai/run.ts';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
const root = useThrowawayHome('claude-warm', { tmp: true });
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', {
  exports: { ...homes, accountDesktop: () => true, installedMac: () => true }
});
const { warmClaude, claimClaude, matchesClaude, preparedClaude } =
  await import('#lib/server/ai/claude-warm.ts');
const choice = { chat: 'a', model: 'model', schema: '{"type":"object"}' };
test('a spare belongs to one chat, account, model, effort and shape', () => {
  assert.ok(matchesClaude(choice, { ...choice }));
  for (const key of ['chat', 'profile', 'model', 'effort', 'schema'])
    assert.ok(!matchesClaude(choice, { ...choice, [key]: 'changed' }));
});
test('a parked process gets no prompt until verified and can be claimed only once', async (t) => {
  let sent = 0,
    connected = 0,
    closed = 0;
  let complete = Promise.resolve();
  let release!: () => void;
  let verified = true;
  const account = 'fiction@example.invalid';
  const host: DriverHost = {
    executable: process.execPath,
    env: {},
    signal: new AbortController().signal,
    verifyClaude: async (email) => verified && email === account,
    start: () => {
      throw Error('unexpected launch');
    },
    emit: () => {}
  };
  t.mock.module('@anthropic-ai/claude-agent-sdk', {
    namedExports: {
      prewarm: async ({ options }: { options: Record<string, unknown> }) => {
        assert.equal(options.mcpServers, undefined);
        assert.equal(options.persistSession, false);
        assert.equal(options.strictMcpConfig, true);
        assert.deepEqual(options.settingSources, []);
        release();
        return {
          close: () => closed++,
          claimed: Promise.resolve(),
          claim: ({ prompt }: { prompt: AsyncGenerator<SDKUserMessage> }) => {
            complete = (async () => {
              for await (const _ of prompt) sent++;
            })();
            return {
              accountInfo: async () => ({ email: account }),
              close: () => {},
              setMcpServers: async () => {
                connected++;
                return { added: ['uuli-local'], errors: {} };
              }
            };
          }
        };
      }
    }
  });
  const tool = async () => ({ behavior: 'deny' as const, message: 'test' });
  const servers = { 'uuli-local': { type: 'http' as const, url: 'http://localhost/fictional' } };
  async function start() {
    const init = Promise.withResolvers<void>();
    release = init.resolve;
    warmClaude({ cli: 'claude' }, choice, async (run: CliRun) => {
      assert.equal(run.input, '');
      assert.deepEqual(run.args, ['-p']);
      await run.driver!({ ...host, signal: run.signal! });
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    });
    await init.promise;
    await new Promise<void>((r) => setImmediate(r));
  }
  await start();
  assert.equal(preparedClaude({ ...choice, chat: 'b' }, host.executable), undefined);
  assert.equal(preparedClaude(choice, host.executable), host.verifyClaude);
  assert.equal(await claimClaude({ ...choice, chat: 'b' }, host, '', tool, servers), undefined);
  verified = false;
  assert.equal(await claimClaude(choice, host, '', tool, servers), undefined);
  await complete;
  assert.equal(sent, 0);
  assert.equal(connected, 0);
  verified = true;
  await start();
  const lease = await claimClaude(choice, host, '', tool, servers);
  assert.ok(lease);
  assert.equal(connected, 1);
  assert.equal(sent, 0);
  assert.equal(await claimClaude(choice, host, '', tool, servers), undefined);
  async function* message(): AsyncGenerator<SDKUserMessage> {
    yield {
      type: 'user',
      message: { role: 'user', content: 'fiction' },
      parent_tool_use_id: null,
      session_id: ''
    };
  }
  lease.send(message());
  await complete;
  assert.equal(sent, 1);
  lease.close();
  await new Promise<void>((r) => setImmediate(r));
  assert.equal(closed, 2);
});

test('Windows prepares verification only, once, for the same binary and selection', async (t) => {
  const verifyClaude = async (email?: string) => email === 'fiction@example.invalid';
  let started = 0;
  t.mock.module('@anthropic-ai/claude-agent-sdk', {
    namedExports: {
      prewarm: () => {
        started++;
        throw Error('unexpected start');
      }
    }
  });
  async function prepare() {
    const pending = Promise.withResolvers<void>();
    warmClaude({ cli: 'claude' }, choice, async (run) => {
      assert.equal(run.input, '');
      const driver = run.driver!({
        env: {},
        verifyClaude,
        signal: run.signal!,
        emit: () => {},
        executable: process.execPath,
        prepareClaudeAccountOnly: true,
        start: () => {
          started++;
          throw Error('unexpected start');
        }
      });
      await driver;
      pending.resolve();
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    });
    await pending.promise;
  }
  await prepare();
  assert.equal(preparedClaude({ ...choice, model: 'other' }, process.execPath), undefined);
  assert.equal(preparedClaude(choice, process.execPath), verifyClaude);
  assert.equal(preparedClaude(choice, process.execPath), undefined);
  await prepare();
  assert.equal(preparedClaude(choice, root), undefined);
  assert.equal(preparedClaude(choice, process.execPath), undefined);
  assert.equal(started, 0);
});

test(
  'Linux parked process can only read its login and write in scratch',
  { skip: process.platform !== 'linux' },
  async () => {
    const { linuxClaudeLauncher } = await import('#lib/server/ai/claude-linux.ts');
    const cwd = join(root, 'scratch');
    mkdirSync(cwd, { mode: 0o700 });
    const login = join(root, 'login-file');
    const other = join(root, 'unrelated');
    writeFileSync(login, 'fiction', { mode: 0o600 });
    writeFileSync(other, 'other');
    const probe = String.raw`
import sys, os
login, other=sys.argv[1:]
assert open(login).read() == 'fiction'
open('scratch.txt','w').close()
for path,mode in ((login,'w'), (other,'r'), (other,'w')):
    try: open(path, mode)
    except PermissionError: continue
    raise Exception('missing isolation')
try: os.chmod(other,0o777)
except PermissionError: pass
else: raise Exception('metadata mutation')
print('isolated')`;
    const exe = realpathSync('/usr/bin/python3');
    const result = spawnSync(
      exe,
      ['-IS', '-c', linuxClaudeLauncher, exe, login, '-IS', '-c', probe, login, other],
      { cwd, env: { HOME: cwd }, encoding: 'utf8' }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'isolated');
  }
);

test('Windows preparation accepts only the native user install and a local desktop helper', async () => {
  const { windowsPaths } = await import('#lib/server/ai/claude-windows.ts');
  const home = String.raw`C:\Users\Fiction`;
  const exe = home + String.raw`\.local\bin\claude.exe`;
  const helper = String.raw`C:\Program Files\Uuli\Uuli.exe`;
  assert.equal(
    windowsPaths(home, exe, helper)?.login,
    home + String.raw`\.claude\.credentials.json`
  );
  assert.equal(windowsPaths(home, exe, undefined), undefined);
  assert.equal(windowsPaths(home, exe, 'Uuli.exe'), undefined);
  assert.equal(windowsPaths(home, exe + '.cmd', helper), undefined);
  assert.equal(windowsPaths(home, exe.replace('Fiction', 'Other'), helper), undefined);
  assert.equal(windowsPaths(String.raw`\\server\folder`, exe, helper), undefined);
});

test('Windows SDK forwards just turn tools through the bearer gate and aborts on close', async (t) => {
  const { windowsLiveServer } = await import('#lib/server/ai/claude-windows.ts');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const url = 'http://127.0.0.1:12345/mcp/local';
  const auth = 'Bearer fictional';
  const headers = { Authorization: auth };
  const stop = new AbortController();
  const calls: string[] = [];
  t.mock.module('#lib/server/live/server.ts', {
    namedExports: {
      handleLocalMcp: async (req: Request) => {
        assert.equal(req.headers.get('authorization'), auth);
        assert.equal(req.url, url);
        const { method, id } = await req.json();
        calls.push(method);
        return Response.json({
          jsonrpc: '2.0',
          id,
          result:
            method === 'tools/list'
              ? { tools: [{ name: 'fiction', inputSchema: { type: 'object' } }] }
              : { content: [{ type: 'text', text: 'allowed' }] }
        });
      }
    }
  });
  await assert.rejects(windowsLiveServer({ type: 'http', url, headers: {} }, stop.signal));
  await assert.rejects(
    windowsLiveServer({ type: 'http', url: 'http://localhost:12345/other', headers }, stop.signal)
  );
  const server = await windowsLiveServer({ type: 'http', url, headers }, stop.signal);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'fixture', version: '1' });
  try {
    await server.instance.connect(serverSide);
    await client.connect(clientSide);
    const tools = await client.listTools();
    assert.equal(tools.tools[0].name, 'fiction');
    assert.deepEqual((await client.callTool({ name: 'fiction', arguments: {} })).content, [
      { type: 'text', text: 'allowed' }
    ]);
    stop.abort();
    await assert.rejects(client.listTools());
    assert.deepEqual(calls, ['tools/list', 'tools/call']);
  } finally {
    await client.close();
    await server.instance.close();
  }
});

test('a Windows spare rechecks the login before a claim, even when the SDK omits email', async (t) => {
  let ready = Promise.withResolvers<void>();
  let good = true;
  let unchanged = true;
  let checks = 0;
  let sent = 0;
  let provider = 'firstParty';
  const host: DriverHost = {
    executable: process.execPath,
    env: {},
    signal: new AbortController().signal,
    start: () => {
      throw Error('unexpected process');
    },
    emit: () => {},
    verifyClaude: async (email) => {
      assert.equal(email, undefined);
      checks++;
      return good;
    }
  };
  t.mock.module('@anthropic-ai/claude-agent-sdk', {
    exports: {
      prewarm: async () => {
        ready.resolve();
        return {
          close: () => {},
          claimed: Promise.resolve(),
          claim: ({ prompt }: { prompt: AsyncGenerator<SDKUserMessage> }) => {
            void (async () => {
              for await (const _ of prompt) sent++;
            })();
            return {
              accountInfo: async () => ({ apiProvider: provider, subscriptionType: 'Claude Max' }),
              close: () => {}
            };
          }
        };
      }
    }
  });
  async function attempt() {
    ready = Promise.withResolvers<void>();
    warmClaude({ cli: 'claude' }, choice, async (run) => {
      await run.driver!({ ...host, signal: run.signal!, windowsLoginCurrent: () => unchanged });
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    });
    await ready.promise;
    await new Promise<void>((r) => setImmediate(r));
    return claimClaude(
      choice,
      host,
      '',
      async () => ({ behavior: 'deny' as const, message: 'test' }),
      undefined
    );
  }
  unchanged = false;
  assert.equal(await attempt(), undefined);
  unchanged = true;
  provider = 'gateway';
  assert.equal(await attempt(), undefined);
  assert.equal(checks, 1);
  provider = 'firstParty';
  good = false;
  assert.equal(await attempt(), undefined);
  good = true;
  const lease = await attempt();
  assert.ok(lease);
  assert.equal(checks, 3);
  assert.equal(sent, 0);
  lease.close();
});

test('Windows native preparation is restricted to Daily Dev', async () => {
  const { windowsSpareAvailable } = await import('#lib/server/ai/claude-windows.ts');
  const daily = { VITE_UULI_DESKTOP_DEV: 'daily' };
  assert.equal(windowsSpareAvailable(daily, false), true);
  assert.equal(windowsSpareAvailable(daily, true), false);
  assert.equal(windowsSpareAvailable({ VITE_UULI_DESKTOP_DEV: 'fresh' }, false), false);
  assert.equal(windowsSpareAvailable({}, false), false);
});
