import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { useThrowawayHome } from './home.ts';
import type { DriverHost } from '#lib/server/ai/chat-driver.ts';
import type { AgyTurn } from '#lib/server/ai/antigravity.ts';
import type { LiveTurn } from '#lib/server/live/turn.ts';

const home = useThrowawayHome('agy-acp', { scan: true });
// Keep each simulated process under the fixture home and use the real cleanup.
mock.module('#lib/server/ai/provider-temp.ts', {
  exports: {
    ...(await import('#lib/server/ai/provider-temp.ts')),
    providerTemp: () => mkdtempSync(join(home, 'front-'))
  }
});
const { agyProfileRunner, startAgyFront } = await import('#lib/server/ai/agy-home.ts');
const { acpDriver, acpSupported, acpArgs, closeAgyPool } =
  await import('#lib/server/ai/agy-acp.ts');
const { DriverSummary } = await import('#lib/server/ai/driver-summary.ts');
const { agyStreamAdapter, agyResultMeta, agyToolsUsed, agyAnswer } =
  await import('#lib/server/ai/antigravity.ts');
const { agyAction, settledAgyActions, registerAgyReceipts } =
  await import('#lib/server/ai/agy-receipts.ts');
afterEach(closeAgyPool);
const turn: AgyTurn = {
  cwd: home,
  agent: { cli: 'agy', profileDir: home },
  prompt: 'What color?',
  system: 'Answer briefly.',
  live: { url: 'http://127.0.0.1:4500/mcp/local', token: 'single-turn-secret' },
  pictures: [],
  schema: null,
  ms: 1000,
  search: false
};

type Frame = Record<string, unknown>;
function harness(onRequest: (frame: Frame, reply: (r: Frame) => void) => void) {
  const transcript = new DriverSummary();
  const seen: Frame[] = [];
  const adapter = agyStreamAdapter((e) => seen.push(e));
  let starts = 0,
    stops = 0;
  const stop = new AbortController();
  const host: DriverHost = {
    executable: 'agy',
    env: {},
    signal: stop.signal,
    emit(event) {
      transcript.add(event);
      adapter(JSON.stringify(event));
    },
    detach: () => () => {
      stops++;
    },
    start() {
      starts++;
      const stdout = new PassThrough();
      const stdin = new Writable({
        write(chunk, _encoding, done) {
          const frame = JSON.parse(String(chunk));
          const reply = (data: Frame) =>
            stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
          queueMicrotask(() => {
            if (frame.method === 'initialize')
              reply({
                id: frame.id,
                result: {
                  protocolVersion: 1,
                  agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } }
                }
              });
            else if (frame.method === 'session/close' || frame.method === 'session/set_mode')
              reply({ id: frame.id, result: {} });
            else onRequest(frame, reply);
          });
          done();
        }
      });
      return Object.assign(new EventEmitter(), { stdout, stdin }) as unknown as ReturnType<
        DriverHost['start']
      >;
    }
  };
  return { host, transcript, seen, stop, counts: () => [starts, stops] };
}

test('alternate logins keep separate ACP homes across turns until their fronts close', async () => {
  let sessions = 0;
  const h = harness(({ method, id }, send) => {
    if (method === 'session/new') return send({ id, result: { sessionId: 's' + ++sessions } });
    if (method === 'session/prompt') {
      send({
        method: 'session/update',
        params: {
          sessionId: 's' + sessions,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'lime' } }
        }
      });
      return send({ id, result: { stopReason: 'end_turn' } });
    }
    send({ id, result: {} });
  });
  const fronts = new Map<string, { cwd: string; home: string }>();
  for (const name of ['one', 'one', 'two', 'one']) {
    const profileDir = join(process.env.UULI_SCAN_HOME!, '.gemini', 'antigravity-cli-' + name);
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    const agent = { ...turn.agent, profileDir };
    const run = agyProfileRunner(agent, async (request) => {
      let processClose: () => void;
      const env = { HOME: process.env.HOME, ...request.env };
      const ok = await request.driver!({
        ...h.host,
        env,
        start() {
          return startAgyFront(request.agent, env, (cwd, childEnv) => {
            assert.ok(childEnv.HOME && childEnv.HOME !== env.HOME);
            fronts.set(name, { cwd, home: childEnv.HOME });
            const child = h.host.start();
            processClose = () => child.emit('close');
            return child;
          });
        },
        detach: () => processClose
      });
      return { code: ok ? 0 : 1, stdout: '', stderr: '', timedOut: false };
    });
    const result = await run({
      cli: 'agy',
      agent,
      cwd: home,
      args: acpArgs(turn),
      input: '',
      ms: turn.ms,
      driver: acpDriver({ ...turn, agent })
    });
    assert.equal(result.code, 0);
    const { cwd, home: login } = fronts.get(name)!;
    assert.deepEqual(readdirSync(cwd), []);
    assert.equal(realpathSync(join(login, '.gemini', 'antigravity-cli')), realpathSync(profileDir));
  }
  assert.equal(sessions, 4);
  assert.equal(h.counts()[0], 2);
  assert.notEqual(fronts.get('one')!.home, fronts.get('two')!.home);
  closeAgyPool();
  for (const front of fronts.values()) {
    assert.equal(existsSync(front.home), false);
    assert.equal(existsSync(front.cwd), false);
  }
});

test('failed ACP launch releases the private home without removing the login', () => {
  const profileDir = join(process.env.UULI_SCAN_HOME!, '.gemini', 'antigravity-cli-failed');
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  let login: string | undefined;
  assert.throws(
    () =>
      startAgyFront({ cli: 'agy', profileDir }, {}, (_, env) => {
        login = env.HOME;
        throw Error('launch failed');
      }),
    /launch failed/
  );
  assert.ok(login && !existsSync(login));
  assert.ok(existsSync(profileDir));
});

test('ACP requires all isolation flags, no argv secrets', () => {
  const args = acpArgs(turn);
  assert.ok(acpSupported(args.join('\n')));
  assert.equal(acpSupported('usage: agy --input-format stream-json'), false);
  assert.ok(args.includes('--sandbox'));
  assert.doesNotMatch(args.join(' '), /single-turn-secret|What color|skip-permissions/);
});

test('ACP uses fresh sessions and scoped MCP tokens on one isolated front, without retaining tool or thought content', async () => {
  let i = 0,
    promptId: unknown;
  const tool = {
    toolCallId: 'read',
    name: 'call_mcp_tool',
    rawInput: { ServerName: 'uuli-local', ToolName: 'read_file', Arguments: { path: 'private' } }
  };
  const h = harness(({ method, id, params, result }, send) => {
    const response = (r: Frame) => send({ id, result: r });
    const update = (u: Frame) =>
      send({ method: 'session/update', params: { sessionId: 's' + i, update: u } });
    if (method === 'session/new') {
      i++;
      assert.deepEqual(params, {
        cwd: home,
        mcpServers: [
          {
            type: 'http',
            name: 'uuli-local',
            url: turn.live!.url,
            headers: [{ name: 'Authorization', value: 'Bearer fresh-' + i }]
          }
        ]
      });
      response({ sessionId: 's' + i });
    } else if (method === 'session/set_model') {
      assert.deepEqual(params, { sessionId: 's' + i, modelId: 'gemini-4-neon-low' });
      response({});
    } else if (method === 'session/prompt') {
      promptId = id;
      assert.match(JSON.stringify(params), /What color/);
      update({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'secret reasoning' }
      });
      update({ sessionUpdate: 'tool_call', ...tool, status: 'in_progress' });
      send({
        method: 'session/request_permission',
        id: 'front:2',
        params: {
          sessionId: 's' + i,
          toolCall: tool,
          options: [
            { kind: 'allow_always', optionId: 'always' },
            { kind: 'allow_once', optionId: 'ok' }
          ]
        }
      });
    } else {
      assert.equal(id, 'front:2');
      assert.deepEqual(result, { outcome: { outcome: 'selected', optionId: 'ok' } });
      update({
        sessionUpdate: 'tool_call_update',
        ...tool,
        status: 'completed',
        rawOutput: 'secret result'
      });
      update({
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm',
        content: { type: 'text', text: 'lime' }
      });
      send({
        id: promptId,
        result: {
          stopReason: 'end_turn',
          usage: { inputTokens: 4, outputTokens: 1, cachedReadTokens: 2 }
        }
      });
    }
  });
  for (const n of [1, 2]) {
    const t = { ...turn, live: { ...turn.live!, token: 'fresh-' + n } };
    assert.equal(await acpDriver(t, 'gemini-4-neon-low')(h.host), true);
  }
  const out = h.transcript.stdout();
  assert.doesNotMatch(out, /secret|private|fresh-/);
  assert.doesNotMatch(JSON.stringify(h.seen), /secret reasoning|secret result/);
  assert.match(JSON.stringify(h.seen), /thinking_delta/);
  assert.deepEqual(agyToolsUsed(out), [{ server: 'uuli-local', tool: 'read_file', n: 2, done: 2 }]);
  assert.equal(agyResultMeta(out).response, 'lime');
  assert.equal(agyResultMeta(out).usage?.input_tokens, 8);
  assert.deepEqual(h.counts(), [1, 0]);
  closeAgyPool();
  assert.deepEqual(h.counts(), [1, 1]);
});

test('reject native permissions in an untrusted session and redact provider disconnects', async () => {
  let promptId: unknown;
  const h = harness(({ method, id, result }, send) => {
    if (method === 'session/new') send({ id, result: { sessionId: 'one' } });
    else if (method === 'session/prompt') {
      promptId = id;
      const tool = {
        name: 'run_command',
        toolCallId: 'call',
        rawInput: { CommandLine: 'npm test', Cwd: home }
      };
      send({
        method: 'session/update',
        params: { sessionId: 'one', update: { ...tool, sessionUpdate: 'tool_call' } }
      });
      send({
        method: 'session/request_permission',
        id: 'p',
        params: {
          sessionId: 'one',
          toolCall: tool,
          options: [{ kind: 'allow_once', optionId: 'yes' }]
        }
      });
    } else {
      assert.deepEqual(result, { outcome: { outcome: 'cancelled' } });
      send({
        id: promptId,
        error: { message: '502 Bad Gateway: stream idle timeout with secret backend address' }
      });
    }
  });
  assert.equal(await acpDriver(turn)(h.host), false);
  assert.match(JSON.stringify(h.seen), /"reason":"idle"/);
  assert.doesNotMatch(h.transcript.stdout() + JSON.stringify(h.seen), /secret backend/);
});

test('slow review returns a bounded receipt without repeating the action, even after a second wait', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const turn = { signal: new AbortController().signal } as LiveTurn;
  const action = Promise.withResolvers<{ content: [] }>();
  let starts = 0;
  const invoke = () => {
    starts++;
    return action.promise;
  };
  let collect: (args: { receipt: string }) => Promise<{ content: unknown[] }>;
  const server = {
    registerTool(_name: string, _opts: unknown, callback: typeof collect) {
      collect = callback;
    }
  };
  registerAgyReceipts(server as unknown as Parameters<typeof registerAgyReceipts>[0], turn);
  const first = agyAction(turn, invoke);
  t.mock.timers.tick(110_000);
  const receipt = await first;
  assert.equal(receipt._meta?.['uuli/outcome'], 'waiting');
  const id = JSON.stringify(receipt.content).match(/[a-f0-9-]{36}/)![0];
  assert.deepEqual(await agyAction(turn, invoke), receipt);
  const again = collect!({ receipt: id });
  t.mock.timers.tick(110_000);
  assert.deepEqual(await again, receipt);
  const last = collect!({ receipt: id });
  action.resolve({ content: [] });
  assert.deepEqual(await last, { content: [] });
  assert.equal(await settledAgyActions(turn), true);
  assert.equal(starts, 1);
});

test('ACP loads only the matched session, omits replay and rechecks a native approval before responding', async () => {
  for (const invalidate of [false, true]) {
    let promptId: unknown;
    let valid = true;
    let reviews = 0;
    const h = harness(({ method, id, params, result }, send) => {
      if (method === 'session/load') {
        assert.equal((params as Frame).sessionId, 'previous');
        assert.equal((params as Frame).cwd, home);
        send({
          method: 'session/update',
          params: {
            sessionId: 'previous',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'replayed content' }
            }
          }
        });
        send({ id, result: {} });
      } else if (method === 'session/prompt') {
        promptId = id;
        assert.match(JSON.stringify(params), /follow up/);
        assert.match(
          JSON.stringify(params),
          /Do not launch native background subagents such as invoke_subagent/
        );
        assert.doesNotMatch(JSON.stringify(params), /What color/);
        const tool = {
          name: 'run_command',
          toolCallId: 'command',
          rawInput: { CommandLine: 'npm test', Cwd: home }
        };
        send({
          method: 'session/update',
          params: { sessionId: 'previous', update: { ...tool, sessionUpdate: 'tool_call' } }
        });
        send({
          method: 'session/request_permission',
          id: 'command-review',
          params: {
            sessionId: 'previous',
            toolCall: tool,
            options: [{ kind: 'allow_once', optionId: 'yes' }]
          }
        });
      } else {
        assert.equal(id, 'command-review');
        assert.deepEqual(result, {
          outcome: invalidate ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: 'yes' }
        });
        send({ id: promptId, result: { stopReason: 'end_turn' } });
      }
    });
    const native = {
      trusted: true,
      folder: home,
      current: () => valid,
      reviewMode: 'ask',
      provider: 'agy',
      thread: { resume: 'previous', prompt: 'follow up', accept: () => {}, finish: async () => {} },
      connection: () => false,
      addConnection: () => false,
      review: async () => {},
      command: async (request: string, cwd: string) => {
        assert.equal(cwd, home);
        assert.deepEqual(JSON.parse(request), { CommandLine: 'npm test', Cwd: home });
        reviews++;
        if (invalidate) valid = false;
        return true;
      }
    } satisfies NonNullable<AgyTurn['native']>;
    assert.equal(await acpDriver({ ...turn, native, mode: 'ask' })(h.host), !invalidate);
    assert.equal(reviews, 1);
    assert.doesNotMatch(h.transcript.stdout() + JSON.stringify(h.seen), /replayed content/);
    closeAgyPool();
  }
});

test('Stop cancels an unstarted MCP action and never leaves a reusable receipt', async () => {
  const abort = new AbortController();
  const turn = { signal: abort.signal } as LiveTurn;
  let count = 0;
  const result = agyAction(turn, async () => {
    count++;
    return { content: [] };
  });
  abort.abort();
  assert.equal((await result).isError, true);
  assert.equal(count, 0);
});

test('a scoped worker may ask Uuli MCP for approved writes and commands, never its native shell or another MCP server', async () => {
  const tools = [
    { name: 'run_command', rawInput: { CommandLine: 'npm test', Cwd: home } },
    { name: 'write_to_file', rawInput: { TargetFile: home + '/page.html', CodeContent: 'test' } },
    {
      name: 'call_mcp_tool',
      rawInput: { ServerName: 'other', ToolName: 'run_command', Arguments: { command: 'npm test' } }
    },
    {
      name: 'call_mcp_tool',
      rawInput: {
        ServerName: 'uuli-local',
        ToolName: 'run_command',
        Arguments: { command: 'npm test' }
      }
    },
    {
      name: 'call_mcp_tool',
      rawInput: {
        ServerName: 'uuli-local',
        ToolName: 'write_file',
        Arguments: { path: 'page.html', text: 'test' }
      }
    }
  ];
  let promptId: unknown;
  const decisions = new Set();
  const h = harness(({ method, id, result, params }, send) => {
    if (method === 'session/new') {
      assert.equal((params as Frame).cwd, home);
      send({ id, result: { sessionId: 'scoped' } });
    } else if (method === 'session/prompt') {
      promptId = id;
      assert.match(JSON.stringify(params), /Use only the uuli-local tools/);
      for (const [i, item] of tools.entries()) {
        const toolCall = { ...item, toolCallId: 'tool-' + i };
        send({
          method: 'session/update',
          params: { sessionId: 'scoped', update: { ...toolCall, sessionUpdate: 'tool_call' } }
        });
        send({
          method: 'session/request_permission',
          id: 'permit-' + i,
          params: {
            sessionId: 'scoped',
            toolCall,
            options: [{ kind: 'allow_once', optionId: 'yes' }]
          }
        });
      }
    } else {
      const i = Number(String(id).split('-')[1]);
      assert.deepEqual(result, {
        outcome: i < 3 ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: 'yes' }
      });
      decisions.add(i);
      send({
        method: 'session/update',
        params: {
          sessionId: 'scoped',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tool-' + i,
            status: i < 3 ? 'failed' : 'completed'
          }
        }
      });
      if (decisions.size === tools.length)
        send({ id: promptId, result: { stopReason: 'end_turn' } });
    }
  });
  const sandboxed = { ...turn, mode: 'auto' as const };
  assert.ok(acpArgs(sandboxed).includes('--sandbox'));
  assert.equal(await acpDriver(sandboxed)(h.host), true);
  assert.equal(decisions.size, 5);
  assert.deepEqual(
    agyToolsUsed(h.transcript.stdout())?.filter((item) => item.server === 'uuli-local'),
    [
      { server: 'uuli-local', tool: 'run_command', n: 1, done: 1 },
      { server: 'uuli-local', tool: 'write_file', n: 1, done: 1 }
    ]
  );
});

for (const [model, effort] of [
  ['gemini-pro-orchestrator-neon', 'high'],
  ['gemini-3-pro-high', undefined]
] as const)
  test('ACP selects ' + model + ' independently of thought level', async () => {
    const requests: Frame[] = [];
    const h = harness(({ method, id, params }, send) => {
      if (method === 'session/new')
        return send({
          id,
          result: {
            sessionId: 'choice',
            configOptions: effort
              ? [{ id: 'thought_level', type: 'select', options: [{ value: effort }] }]
              : []
          }
        });
      if (method === 'session/prompt') return send({ id, result: { stopReason: 'end_turn' } });
      requests.push({ method, params });
      send({ id, result: {} });
    });
    await acpDriver(turn, model, effort)(h.host);
    assert.deepEqual(requests, [
      { method: 'session/set_model', params: { sessionId: 'choice', modelId: model } },
      ...(effort
        ? [
            {
              method: 'session/set_config_option',
              params: { sessionId: 'choice', configId: 'thought_level', value: effort }
            }
          ]
        : [])
    ]);
  });

test('Antigravity asks once for session-only Auto commands and preserves unanswered denials', async () => {
  for (const scenario of ['approve', 'decline', 'plan', 'recover']) {
    const plan = scenario === 'plan';
    let reviews = 0;
    let promptId: unknown, reviewResult: unknown;
    const h = harness(({ method, id, result }, send) => {
      const update = (data: Frame) =>
        send({
          method: 'session/update',
          params: { sessionId: 'one', update: data }
        });
      const message = (text: string) =>
        update({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text }
        });
      if (method === 'session/new') send({ id, result: { sessionId: 'one' } });
      else if (method === 'session/prompt') {
        promptId = id;
        if (scenario !== 'plan') message('Checking now');
        const tool = {
          name: 'run_command',
          toolCallId: 'cmd',
          rawInput: { CommandLine: 'npm test', Cwd: home }
        };
        update({ ...tool, sessionUpdate: 'tool_call' });
        send({
          method: 'session/request_permission',
          id: 'review',
          params: {
            sessionId: 'one',
            toolCall: tool,
            options: [{ kind: 'allow_once', optionId: 'yes' }]
          }
        });
      } else {
        reviewResult = result;
        if (scenario === 'recover' || scenario === 'approve') message('Final reply');
        send({ id: promptId, result: { stopReason: 'end_turn' } });
      }
    });
    const native: NonNullable<AgyTurn['native']> = {
      trusted: plan,
      reviewMode: plan ? 'plan' : undefined,
      folder: home,
      provider: 'agy',
      current: () => true,
      connection: () => false,
      addConnection: () => false,
      review: async () => {},
      command: async (request, cwd) => {
        assert.equal(cwd, home);
        assert.deepEqual(JSON.parse(request), { CommandLine: 'npm test', Cwd: home });
        reviews++;
        return scenario === 'approve';
      }
    };
    assert.equal(await acpDriver({ ...turn, native, mode: plan ? 'plan' : 'auto' })(h.host), true);
    assert.equal(reviews, plan ? 0 : 1);
    assert.deepEqual(reviewResult, {
      outcome:
        scenario === 'approve' ? { outcome: 'selected', optionId: 'yes' } : { outcome: 'cancelled' }
    });

    assert.deepEqual(
      agyAnswer(h.transcript.stdout(), false),
      scenario === 'approve' || scenario === 'recover'
        ? { ok: true, value: 'Final reply' }
        : { ok: false, why: 'permission_denied' }
    );
    closeAgyPool();
  }
});
