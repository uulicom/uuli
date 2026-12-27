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
const { acpDriver: driver } = await import('#lib/server/ai/acp/acp-driver.ts');
const { brokerSession, windowsHelper } = await import('#lib/server/ai/acp/windows.ts');
function fixtureBridge() {
  const signal = new AbortController().signal;
  const session = brokerSession(signal);
  const id = crypto.randomUUID();
  const cwd = String.raw`C:\Temp\uuli-ai-abcdef\box`;
  return {
    session,
    id,
    token: 'private-bridge-token',
    helper: 'uuli.exe',
    server: {
      name: 'uuli-local',
      command: cwd + '\\uuli-acp-tools.exe',
      args: ['--uuli-acp-tools', id],
      env: []
    },
    cwd,
    close() {}
  };
}
function acpDriver(...args: Parameters<typeof driver>) {
  if (process.platform === 'win32' && !args[4]) {
    const bridge = fixtureBridge();
    void bridge.session.handle(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      new AbortController().signal
    );
    args[4] = bridge;
  }
  return driver(...args);
}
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

test('Windows session/new offers only the stdio helper, never a bearer, and rechecks each tool handshake', async () => {
  const { managedTools } = await import('#lib/server/ai/acp/registry.ts');
  const detected = { http: true, current: '', models: [], images: false, version: '' };
  assert.equal(managedTools(detected, 'win32'), false);
  assert.equal(managedTools({ ...detected, http: false, stdio: true }, 'win32'), true);
  assert.equal(windowsHelper('helper.exe'), undefined);
  const bridge = fixtureBridge();
  const unavailable = mockServer(() => assert.fail());
  assert.equal(
    await driver(turn, undefined, undefined, () => true, bridge)(unavailable.host),
    false
  );
  assert.equal(unavailable.frames.length, 2);
  const probeServer = mockServer(() => assert.fail());
  let stdio = false;
  const signal = new AbortController().signal;
  const request = (id: number, method: string) => ({ jsonrpc: '2.0', id, method });
  assert.deepEqual(await bridge.session.handle(request(1, 'tools/list'), signal), {
    jsonrpc: '2.0',
    id: 1,
    result: { tools: [] }
  });
  assert.ok(
    await bridge.session.handle(request(2, 'tools/call'), signal).then((m) => m && 'error' in m)
  );
  assert.ok(
    await probe(
      home,
      (info) => {
        stdio = !!info.stdio;
      },
      bridge
    )(probeServer.host)
  );
  assert.ok(stdio);
  const h = mockServer(success);
  assert.ok(await driver(turn, 'two', undefined, () => true, bridge)(h.host));
  assert.deepEqual(h.frames[1].params, { cwd: bridge.cwd, mcpServers: [bridge.server] });
  assert.doesNotMatch(
    JSON.stringify(h.frames),
    /one-turn-secret|private-bridge-token|127\.0\.0\.1|Authorization/
  );
});
test('Windows bridge forwards only tool methods in the active prompt and rejects stale, duplicate and unsupported requests', async () => {
  const lifetime = new AbortController(),
    connection = new AbortController();
  const sent: Request[] = [];
  const session = brokerSession(lifetime.signal, turn.live, async (request) => {
    sent.push(request);
    const body = await request.json();
    assert.equal(request.headers.get('authorization'), 'Bearer one-turn-secret');
    assert.deepEqual(body.params, { name: 'read_file', arguments: { path: 'some-file' } });
    return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [] } });
  });
  const request = (method: string) =>
    session.handle(
      {
        jsonrpc: '2.0',
        id: 'fixture',
        method,
        params: {
          name: 'read_file',
          arguments: { path: 'some-file' },
          _meta: { progressToken: 'secret' },
          authorization: 'not allowed'
        }
      },
      connection.signal
    );
  for (const method of ['initialize', 'ping'])
    assert.ok(await request(method).then((m) => m && 'result' in m));
  for (const method of ['resources/list', 'prompts/list', 'tools/call'])
    assert.ok(await request(method).then((m) => m && 'error' in m));
  assert.equal(sent.length, 0);
  session.prompt(true);
  const pending = request('tools/call');
  assert.ok(session.pending);
  assert.ok(await request('tools/call').then((m) => m && 'error' in m));
  assert.deepEqual(await pending, { jsonrpc: '2.0', id: 'fixture', result: { content: [] } });
  assert.ok(!session.pending);
  session.prompt(false);
  assert.ok(await request('tools/call').then((m) => m && 'error' in m));
  session.prompt(true);
  lifetime.abort();
  assert.equal(await request('tools/call'), undefined);
  assert.equal(sent.length, 1);
});
test('Windows bridge lists the open turn’s actual MCP tools and fails after revocation', async () => {
  const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
  const { handleLocalMcp } = await import('#lib/server/live/server.ts');
  const { agent } = turn;
  const access = {
    agent,
    aiReadsText: true,
    liveReads: true,
    agentOwnSetup: false,
    sources: {},
    folders: []
  };
  await (await memory()).setSetting('access', access);
  const open = openTurn({ agent, access, firstLine: 1, now: new Date() })!;
  const signal = new AbortController().signal;
  const session = brokerSession(signal, { url: turn.live!.url, token: open.token }, handleLocalMcp);
  const list = () => session.handle({ id: 1, jsonrpc: '2.0', method: 'tools/list' }, signal);
  try {
    const reply = JSON.stringify(await list());
    assert.match(reply, /"tools":\[\{/);
    assert.ok(!reply.includes(open.token));
    assert.ok(session.ready);
  } finally {
    closeTurn(open);
  }
  assert.ok(await list().then((m) => m && 'error' in m));
});

// Opt in with the local test build only. The disposable agent is the current Node binary,
// no installed ACP agent, real AI account or user project is involved.
test(
  'native ACP AppContainer, stdio MCP and isolated working directory',
  {
    skip: process.platform !== 'win32' || !process.env.UULI_TEST_ACP_HELPER,
    timeout: 35_000
  },
  async (t) => {
    const { windowsBridge } = await import('#lib/server/ai/acp/windows.ts');
    const { pinLaunch } = await import('#lib/server/ai/acp/registry.ts');
    const { providerTemp, releaseProviderTemp } = await import('#lib/server/ai/provider-temp.ts');
    const { acpLaunch } = await import('#lib/server/ai/acp/launch.ts');
    const { spawnTool } = await import('@uuli/platform');
    const { readFileSync } = await import('node:fs');
    const old = process.env.UULI_PROJECT_HELPER;
    process.env.UULI_PROJECT_HELPER = process.env.UULI_TEST_ACP_HELPER!;
    t.after(() => {
      if (old === undefined) delete process.env.UULI_PROJECT_HELPER;
      else process.env.UULI_PROJECT_HELPER = old;
    });
    const marker = join(home, 'private.txt');
    writeFileSync(marker, 'outside');
    const binary = await pinLaunch({ name: 'Fixture', binary: process.execPath, args: [] });
    const signal = AbortSignal.timeout(25_000);
    const cwd = providerTemp();
    const seen: string[] = [];
    try {
      const bridge = await windowsBridge(cwd, signal, turn.live, async (request) => {
        assert.equal(request.headers.get('authorization'), 'Bearer ' + turn.live!.token);
        const payload = await request.json();
        seen.push(payload.method);
        return Response.json({
          jsonrpc: '2.0',
          id: payload.id,
          result:
            payload.method === 'tools/list'
              ? { tools: [{ name: 'echo' }] }
              : { content: [{ type: 'text', text: payload.params.arguments.value }] }
        });
      });
      const source = String.raw`
 const assert=require('node:assert/strict');
 const fs=require('node:fs');
 const {createInterface}=require('node:readline');
 for(const key of ['UULI_ACP_TOKEN','UULI_ACP_OWNER','UULI_ACP_SHA256'])assert.equal(process.env[key],undefined);
 assert.throws(()=>fs.readFileSync(process.argv[1]));
 assert.throws(()=>fs.writeFileSync(process.argv[1],'changed'));
 fs.writeFileSync('scratch','ok');
 const out=(id,result)=>console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
 let ask,prompt;
 createInterface({input:process.stdin}).on('line',line=>{
  const {id,params,method}=JSON.parse(line);
  if(method==='initialize')out(id,{protocolVersion:1});
  if(method==='session/new'){
   assert.equal(process.cwd().toLowerCase(),params.cwd.toLowerCase());
   const server=params.mcpServers[0];
   assert.ok(server.command && !server.url && !server.headers);
   const child=require('node:child_process').spawn(server.command,server.args,{windowsHide:true});
   child.on('exit',()=>process.exit(5));
   ask=(id,method,params={})=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
   createInterface({input:child.stdout}).on('line',str=>{
    const reply=JSON.parse(str);
    if(reply.id===1){assert.ok(reply.result.capabilities.tools);ask(2,'tools/list')}
    if(reply.id===2){assert.equal(reply.result.tools[0].name,'echo');out(id,{sessionId:'s'})}
    if(reply.id===3){assert.ok(reply.error);ask(4,'tools/call',{name:'echo',arguments:{value:'ack'}})}
    if(reply.id===4){assert.equal(reply.result.content[0].text,'ack');out(prompt,{stopReason:'end_turn'})}
   });
   ask(1,'initialize');
  }
  if(method==='session/prompt'){prompt=id;ask(3,'resources/list')}
 });
 `;
      let child: ReturnType<typeof spawnTool> | undefined;
      try {
        const env = callEnv(turn.agent, process.env.PATH ?? '');
        const { file, prefix } = acpLaunch(
          { ...binary, args: ['--eval', source, marker] },
          cwd,
          env,
          bridge
        );
        const result = await driver(
          { ...turn, signal },
          undefined,
          undefined,
          () => true,
          bridge
        )({
          executable: process.execPath,
          env,
          signal,
          emit() {},
          start() {
            child = spawnTool(file, prefix, { env, cwd, stdio: 'pipe' });
            child.stderr?.resume();
            child.stdin?.on('error', () => child?.kill());
            return child as ReturnType<DriverHost['start']>;
          }
        });
        assert.equal(result, true);
        assert.deepEqual(seen, ['tools/list', 'tools/call']);
        assert.equal(readFileSync(marker, 'utf8'), 'outside');
      } finally {
        child?.kill();
        bridge.close();
      }
    } finally {
      releaseProviderTemp(cwd);
    }
  }
);
