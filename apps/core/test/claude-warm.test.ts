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
