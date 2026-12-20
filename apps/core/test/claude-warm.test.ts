import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';
import type { DriverHost } from '#lib/server/ai/chat-driver.ts';
import type { CliRun } from '#lib/server/ai/run.ts';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
useThrowawayHome('claude-warm', { tmp: true });
const { warmClaude, claimClaude, matchesClaude } = await import('#lib/server/ai/claude-warm.ts');
const choice = { chat: 'a', model: 'model', schema: '{"type":"object"}' };
test('a spare belongs to one chat, account, model, effort and shape', () => {
  assert.ok(matchesClaude(choice, { ...choice }));
  for (const key of ['chat', 'profile', 'model', 'effort', 'schema'])
    assert.ok(!matchesClaude(choice, { ...choice, [key]: 'changed' }));
});
test(
  'a parked process gets no prompt until verified and can be claimed only once',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const previous = process.env.VITE_UULI_DESKTOP_DEV;
    process.env.VITE_UULI_DESKTOP_DEV = 'daily';
    t.after(() => {
      if (previous === undefined) delete process.env.VITE_UULI_DESKTOP_DEV;
      else process.env.VITE_UULI_DESKTOP_DEV = previous;
    });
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
  }
);
