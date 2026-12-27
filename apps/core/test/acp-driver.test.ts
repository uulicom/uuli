import assert from 'node:assert/strict';
import { test, mock, afterEach } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { writeFileSync } from 'node:fs';
import { useThrowawayHome } from './home.ts';
import type { DriverHost } from '#lib/server/ai/chat-driver.ts';
import type { AgyTurn } from '#lib/server/ai/antigravity.ts';

const home = useThrowawayHome('acp-driver', { scan: true });
const homes = await import('#lib/server/homes.ts');
// No account, tool discovery, user files, real process or network is used.
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
const { acpDriver } = await import('#lib/server/ai/acp/acp-driver.ts');
const { probe, prepare, connect } = await import('#lib/server/ai/acp/connect.ts');
const { asAgent, registrations, disconnect, spec, capabilities, verifyLaunch } =
  await import('#lib/server/ai/acp/registry.ts');
const { callEnv } = await import('#lib/server/agent-env.ts');
const { DriverSummary } = await import('#lib/server/ai/driver-summary.ts');
const { withHistory } = await import('#lib/server/diagnostics.ts');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { bundle } = await import('#lib/server/diagnostic-export.ts');
const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { callAi } = await import('#lib/server/ai/call.ts');
const { sealedAsk } = await import('./fake-cli.ts');
const { catalog, checkedChoice } = await import('#lib/server/chat-models.ts');
const { resolveWorker } = await import('#lib/server/workflows/spec.ts');
const { saveAskSettings, askTarget } = await import('#lib/server/ask-provider.ts');
const { POST } = await import('../src/routes/api/acp/+server.ts');
afterEach(() => useCliRunner(null));
type Frame = Record<string, unknown>;
const turn: AgyTurn = {
  cwd: home,
  agent: asAgent(crypto.randomUUID()),
  system: 'Answer briefly.',
  prompt: 'What color?',
  pictures: [],
  schema: null,
  ms: 1000,
  search: false,
  live: { url: 'http://127.0.0.1:1234/mcp/local', token: 'one-turn-secret' }
};
function mockServer(receive: (frame: Frame, reply: (r: Frame) => void, crash: () => void) => void) {
  const summary = new DriverSummary(),
    frames: Frame[] = [],
    events: Frame[] = [];
  const cancel = new AbortController();
  const host: DriverHost = {
    executable: 'example',
    env: {},
    signal: cancel.signal,
    emit(event) {
      events.push(event);
      summary.add(event);
    },
    start() {
      const stdout = new PassThrough();
      const reply = (data: Frame) =>
        stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
      const stdin = new Writable({
        write(chunk, _, done) {
          const frame = JSON.parse(String(chunk));
          frames.push(frame);
          queueMicrotask(() => {
            if (frame.method === 'initialize')
              reply({
                id: frame.id,
                result: {
                  protocolVersion: 1,
                  agentInfo: { version: '2.0.1' },
                  agentCapabilities: {
                    mcpCapabilities: { http: true },
                    promptCapabilities: { image: true }
                  }
                }
              });
            else if (frame.method === 'session/new')
              reply({
                id: frame.id,
                result: {
                  sessionId: 's',
                  configOptions: [
                    {
                      id: 'which',
                      type: 'select',
                      category: 'model',
                      currentValue: 'one',
                      options: [{ value: 'one' }, { value: 'two' }]
                    }
                  ]
                }
              });
            else if (frame.method === 'session/set_config_option')
              reply({ id: frame.id, result: {} });
            else receive(frame, reply, () => stdout.end());
          });
          done();
        }
      });
      return Object.assign(new EventEmitter(), { stdout, stdin }) as unknown as ReturnType<
        DriverHost['start']
      >;
    }
  };
  return { host, frames, events, summary, cancel };
}
const update = (u: Frame) => ({ method: 'session/update', params: { sessionId: 's', update: u } });
function success(frame: Frame, send: (r: Frame) => void) {
  assert.equal(frame.method, 'session/prompt');
  for (const text of ['gr', 'een'])
    send(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }));
  send(
    update({
      sessionUpdate: 'usage_update',
      cost: { amount: 0.0123, currency: 'USD' },
      used: 12,
      size: 512
    })
  );
  send({
    id: frame.id,
    result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } }
  });
}

test('prompt-free probe and legacy catalogs accept only bounded identifiers', async () => {
  const h = mockServer(() => assert.fail());
  let version = '';
  assert.ok(await probe(home, (info) => (version = info.version))(h.host));
  assert.equal(version, '2.0.1');
  assert.deepEqual(
    h.frames.map((f) => f.method),
    ['initialize', 'session/new']
  );
  assert.deepEqual(h.frames[1].params, { cwd: home, mcpServers: [] });
  assert.deepEqual(
    capabilities(
      { version: 'private body' },
      {},
      {
        models: {
          currentModelId: 'cat',
          availableModels: [{ modelId: 'cat' }, { modelId: 'pass phrase' }]
        }
      }
    ),
    { current: 'cat', models: ['cat'], images: false, http: false, version: '' }
  );
});
test('a permission is scoped to the exact observed Uuli tool and can never allow a native command', async () => {
  for (const variant of ['matching', 'changed', 'native', 'other']) {
    const tool = {
      toolCallId: 'x',
      name: variant === 'native' ? 'run_command' : 'call_mcp_tool',
      rawInput: {
        ServerName: variant === 'other' ? 'unknown' : 'uuli-local',
        ToolName: 'read_file',
        Arguments: { path: 'fixture-private' }
      }
    };
    let id: unknown;
    const h = mockServer((frame, send) => {
      if (frame.method === 'session/prompt') {
        id = frame.id;
        send(update({ sessionUpdate: 'tool_call', ...tool }));
        send({
          method: 'session/request_permission',
          id: 'request',
          params: {
            sessionId: 's',
            toolCall: variant === 'changed' ? { ...tool, rawInput: {} } : tool,
            options: [
              { kind: 'allow_always', optionId: 'forever' },
              { kind: 'allow_once', optionId: 'once' }
            ]
          }
        });
      } else {
        assert.deepEqual(frame.result, {
          outcome:
            variant === 'matching'
              ? { outcome: 'selected', optionId: 'once' }
              : { outcome: 'cancelled' }
        });
        send(
          update({
            sessionUpdate: 'tool_call_update',
            ...tool,
            status: 'completed',
            rawOutput: 'secret receipt'
          })
        );
        success({ id, method: 'session/prompt' }, send);
      }
    });
    assert.equal(await acpDriver(turn, 'two')(h.host), true);
    assert.deepEqual(h.frames[2].params, { sessionId: 's', configId: 'which', value: 'two' });
    assert.doesNotMatch(h.summary.stdout(), /secret|fixture-private/);
    assert.match(h.summary.stdout(), /green/);
    assert.equal(h.events.filter((e) => JSON.stringify(e).includes('text_delta')).length, 2);
  }
});
test('Stop cancels the correct session, a crash discards the process, and retry has a fresh handshake', async () => {
  const stopped = mockServer((f) => {
    if (f.method === 'session/prompt') stopped.cancel.abort();
  });
  assert.equal(await acpDriver(turn)(stopped.host), false);
  assert.deepEqual(stopped.frames.at(-1)?.params, { sessionId: 's' });
  assert.equal(stopped.frames.at(-1)?.method, 'session/cancel');
  const crashed = mockServer((_, __, crash) => crash());
  assert.equal(await acpDriver(turn)(crashed.host), false);
  const retry = mockServer(success);
  assert.ok(await acpDriver(turn)(retry.host));
  assert.equal(retry.frames[0].method, 'initialize');
  const stale = mockServer(() => assert.fail());
  assert.equal(await acpDriver(turn, 'missing')(stale.host), false);
  assert.equal(stale.frames.length, 2);
});
test('review cannot come from a repo, command line text or a foreign request', async () => {
  assert.equal(
    spec.safeParse({ name: 'Agent', binary: './example', args: ['acp'] }).success,
    false
  );
  const binary = process.execPath;
  for (const args of [['--api-key=private'], ['token', 'password'], 'acp --args']) {
    assert.equal(spec.safeParse({ name: 'Agent', binary, args }).success, false);
  }
  await assert.rejects(
    POST({ request: new Request('http://localhost/api/acp', { method: 'POST', body: '{}' }) }),
    { status: 403 }
  );
  await assert.rejects(connect(crypto.randomUUID(), new AbortController().signal));
  process.env.OPENAI_API_KEY = 'fixture-private';
  try {
    assert.doesNotMatch(
      JSON.stringify(callEnv(turn.agent, '/usr/bin')),
      /fixture-private|OPENAI_API_KEY/
    );
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});
test(
  'confirmed registration, model selection, handoff, HUD and a real chat ledger with a mock ACP server',
  { skip: process.platform === 'win32' },
  async (t) => {
    const diagnostics = openHistory(join(home, 'traces'));
    t.after(() => diagnostics.close());
    const mem = await memory();
    await mem.setSetting('access', {
      aiReadsText: true,
      agent: { cli: 'claude' },
      folders: [],
      sources: {}
    });
    const path = join(home, 'fake-agent');
    writeFileSync(path, 'fixture', { mode: 0o700 });
    const review = await prepare({
      name: 'Fixture agent',
      binary: path,
      args: ['acp'],
      badge: 'FA'
    });
    assert.deepEqual(await registrations(), []);
    let starts = 0;
    useCliRunner(async (run) => {
      const [entry] = await mem.egress({ limit: 1 });
      assert.equal(entry.ok, null);
      assert.equal(entry.to, starts ? 'acp' : 'login:acp');
      starts++;
      const h = mockServer(success);
      const ok = await run.driver!(h.host);
      return { code: ok ? 0 : 1, stdout: h.summary.stdout(), stderr: '', timedOut: false };
    });
    const signal = new AbortController().signal;
    await withHistory(diagnostics, () => connect(review.token, signal));
    await assert.rejects(connect(review.token, signal));
    assert.equal(starts, 1);
    const [registered] = await registrations();
    const profile = (await catalog()).profiles.find((p) => p.cli === 'acp')!;
    assert.equal(profile.label, 'Fixture agent');
    assert.equal(profile.chatOnly, false);
    assert.deepEqual(
      profile.models.map((m) => m.id),
      ['one', 'two']
    );
    const choice = { profile: profile.id, override: { model: 'two', effort: '' } };
    assert.deepEqual(await checkedChoice(choice, 'worker'), choice);
    assert.ok(resolveWorker({ provider: 'acp', model: 'two' }, [profile], [], false).agentId);
    assert.ok(
      resolveWorker({ provider: 'acp' }, [{ ...profile, chatOnly: true }], [], false).problem
    );
    assert.equal(await saveAskSettings(profile.id, ''), true);
    const agent = asAgent(registered.id);
    assert.deepEqual((await askTarget())?.agent, agent);
    const response = await withHistory(diagnostics, async () =>
      callAi({
        ...(await sealedAsk('chat', 'Brief', 'What color?')),
        agent,
        model: 'two',
        ms: 2500
      })
    );
    assert.ok(response.ok);
    assert.equal(starts, 2);
    const [row] = await mem.egress({ limit: 1 });
    assert.equal(row.tokens, 12);
    assert.equal(row.costUsd, 0.0123);
    assert.equal(typeof row.ms, 'number');
    assert.doesNotMatch(JSON.stringify(row), /Fixture agent|What color|green|fake-agent/);
    const rows = diagnostics.read(0);
    assert.ok(
      rows.some(
        (r) => r.event === 'provider.action' && 'provider' in r.data && r.data.provider === 'acp'
      )
    );
    assert.ok(
      rows.some((r) => r.event === 'ai.ended' && 'provider' in r.data && r.data.provider === 'acp')
    );
    const exported = unzipSync(
      (await bundle(diagnostics, { action: 'export', range: 'day' }))!.bytes
    );
    for (const value of [
      JSON.stringify(rows),
      ...Object.values(exported).map((x) => strFromU8(x))
    ]) {
      for (const secret of ['Fixture agent', path, 'What color?', review.token, registered.id])
        assert.ok(!value.includes(secret));
    }
    writeFileSync(path, 'changed');
    await assert.rejects(verifyLaunch(registered));
    await disconnect(registered.id);
    assert.deepEqual(await registrations(), []);
    await assert.rejects(askTarget());
  }
);
