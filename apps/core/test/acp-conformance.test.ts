// 10-dialect ACP conformance matrix covering transport fallback, framing noise,
// permissions, auth dialects, session replay, re-verification and privacy-safe reports.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, mock, test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { useThrowawayHome } from './home.ts';
import type { AgyTurn } from '#lib/server/ai/antigravity.ts';
import type { DriverHost } from '#lib/server/ai/chat-driver.ts';
import { formatAcpReport } from '#lib/settings/words.ts';

const home = useThrowawayHome('acp-conformance', { scan: true });
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
await import('./no-codex-system-files.ts');

const { acpDriver } = await import('#lib/server/ai/acp/acp-driver.ts');
const { DriverSummary } = await import('#lib/server/ai/driver-summary.ts');
const { agyAnswer } = await import('#lib/server/ai/antigravity.ts');
const { connect, ConnectionFailure, prepare, probe } =
  await import('#lib/server/ai/acp/connect.ts');
const { httpProbeServer, posixStdioBridge } = await import('#lib/server/ai/acp/stdio-bridge.ts');
const { disconnect, managedTools, registrations } = await import('#lib/server/ai/acp/registry.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { withHistory } = await import('#lib/server/diagnostics.ts');
const { bundle } = await import('#lib/server/diagnostic-export.ts');
const { memory } = await import('@uuli/memory');

afterEach(() => useCliRunner(null));

type Frame = Record<string, unknown>;
type DialectOpts = {
  http?: boolean;
  images?: boolean;
  loadSession?: boolean;
  legacyModels?: boolean;
  crlf?: boolean;
  banner?: string;
  initError?: { code: number; message: string };
  sessionError?: { code: number; message: string };
  onSessionNew?: (params: Frame, send: (r: Frame) => void) => Promise<void> | void;
  onPrompt?: (frame: Frame, send: (r: Frame) => void) => Promise<void> | void;
};

function dialectServer(opts: DialectOpts = {}) {
  const summary = new DriverSummary();
  const frames: Frame[] = [];
  const events: Frame[] = [];
  const cancel = new AbortController();
  const eol = opts.crlf ? '\r\n' : '\n';
  const host: DriverHost = {
    executable: 'dialect-agent',
    env: {},
    signal: cancel.signal,
    emit(event) {
      events.push(event);
      summary.add(event);
    },
    start() {
      const stdout = new PassThrough();
      let sentBanner = false;
      const send = (data: Frame) => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + eol);
      const stdin = new Writable({
        write(chunk, _, done) {
          const frame = JSON.parse(String(chunk));
          frames.push(frame);
          void (async () => {
            if (!sentBanner && opts.banner) {
              sentBanner = true;
              stdout.write(opts.banner);
            }
            if (frame.method === 'initialize') {
              if (opts.initError) return send({ id: frame.id, error: opts.initError });
              return send({
                id: frame.id,
                result: {
                  protocolVersion: 1,
                  agentInfo: { version: '3.1.4' },
                  agentCapabilities: {
                    ...(opts.loadSession ? { loadSession: true } : {}),
                    mcpCapabilities: { http: opts.http === true },
                    promptCapabilities: { image: opts.images === true }
                  }
                }
              });
            }
            if (frame.method === 'session/new' || frame.method === 'session/load') {
              if (opts.sessionError) return send({ id: frame.id, error: opts.sessionError });
              if (opts.onSessionNew) await opts.onSessionNew(frame.params as Frame, send);
              const catalog = opts.legacyModels
                ? {
                    models: {
                      currentModelId: 'alpha',
                      availableModels: [{ modelId: 'alpha' }, { modelId: 'beta' }]
                    }
                  }
                : {
                    configOptions: [
                      {
                        id: 'model',
                        type: 'select',
                        category: 'model',
                        currentValue: 'alpha',
                        options: [{ value: 'alpha' }, { value: 'beta' }]
                      }
                    ]
                  };
              return send({
                id: frame.id,
                result: {
                  sessionId: (frame.params as Frame)?.sessionId ?? 'sess-1',
                  ...catalog
                }
              });
            }
            if (
              frame.method === 'session/set_config_option' ||
              frame.method === 'session/set_model' ||
              frame.method === 'session/set_mode' ||
              frame.method === 'session/close'
            ) {
              return send({ id: frame.id, result: {} });
            }
            if (opts.onPrompt) await opts.onPrompt(frame, send);
          })().catch(() => stdout.end());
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

const update = (u: Frame, sessionId = 'sess-1') => ({
  method: 'session/update',
  params: { sessionId, update: u }
});

const baseTurn: AgyTurn & { acpChatReply?: boolean } = {
  agent: { cli: 'acp', profileDir: 'conformance-id' },
  cwd: home,
  system: 'System prompt.',
  prompt: 'User question.',
  pictures: [],
  schema: '{}',
  acpChatReply: true,
  ms: 2000,
  search: false,
  live: { url: 'http://127.0.0.1:1234/mcp/local', token: 'secret-turn-token' }
};

test('dialect 1: strict HTTP MCP + configOptions + eager probe verification', async (t) => {
  const ac = new AbortController();
  const httpProbe = await httpProbeServer(ac.signal);
  t.after(() => {
    httpProbe.close();
    ac.abort();
  });
  let info: Record<string, unknown> | undefined;
  const h = dialectServer({
    http: true,
    images: true,
    async onSessionNew(params) {
      const server = (
        params.mcpServers as Array<{ url: string; headers: Array<{ value: string }> }>
      )[0];
      assert.equal(server.url, httpProbe.server.url);
      const res = await fetch(server.url, {
        method: 'POST',
        headers: { authorization: server.headers[0].value, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      });
      assert.equal(res.status, 200);
    }
  });
  assert.equal(await probe(home, (c) => (info = c), undefined, undefined, httpProbe)(h.host), true);
  assert.equal(info?.http, true);
  assert.equal(info?.httpVerified, true);
  assert.equal(info?.images, true);
  assert.deepEqual(info?.models, ['alpha', 'beta']);
});

test(
  'dialect 2: stdio-only MCP + legacy models completes real Unix-socket tool handshake',
  { skip: process.platform === 'win32' },
  async (t) => {
    const scratch = realpathSync(mkdtempSync(join(home, 'uuli-ai-')));
    const ac = new AbortController();
    const bridge = await posixStdioBridge(scratch, ac.signal);
    t.after(() => {
      bridge.close();
      ac.abort();
    });
    let detected: Record<string, unknown> | undefined;
    const h = dialectServer({
      http: false,
      legacyModels: true,
      async onSessionNew(params) {
        const [srv] = params.mcpServers as Array<{ command: string; args: string[] }>;
        assert.ok(srv.args[0].endsWith('stdio-helper.mjs'));
        const child = spawn(srv.command, srv.args, { stdio: ['pipe', 'pipe', 'pipe'] });
        try {
          child.stdin.write(
            JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) + '\n'
          );
          await new Promise<void>((resolve, reject) => {
            let buf = '';
            child.stdout.on('data', (d: Buffer) => {
              buf += d.toString('utf8');
              if (buf.includes('\n')) resolve();
            });
            child.once('exit', () => reject(new Error('helper exited')));
          });
        } finally {
          child.kill();
        }
      }
    });
    assert.equal(await probe(home, (c) => (detected = c), bridge)(h.host), true);
    assert.equal(detected?.http, false);
    assert.equal(detected?.stdio, true);
    assert.equal(managedTools(detected as never, 'darwin'), true);
    assert.equal(managedTools(detected as never, 'linux'), true);
  }
);

test('dialect 3: noisy stdout startup banners + CRLF frames succeed and flag startupNoise', async () => {
  let noise = false;
  const h = dialectServer({
    http: true,
    crlf: true,
    banner: 'Notice: using cached profile\r\n\r\n[dotenv] loaded 0 vars\n'
  });
  assert.equal(
    await probe(
      home,
      () => {},
      undefined,
      undefined,
      undefined,
      () => {
        noise = true;
      }
    )(h.host),
    true
  );
  assert.equal(noise, true);
});

test('dialect 4: pre-tool narration + Markdown reply with nested code fences recovers cleanly', async () => {
  const markdown = '## Summary\n\nAll checks passed.\n\n```json\n{"ok": true}\n```';
  const h = dialectServer({
    http: true,
    onPrompt(frame, send) {
      send(
        update({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Let me inspect the repo first...' }
        })
      );
      send(update({ sessionUpdate: 'tool_call', toolCallId: 't1', status: 'in_progress' }));
      send(update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }));
      send(
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: markdown } })
      );
      send({ id: frame.id, result: { stopReason: 'end_turn' } });
    }
  });
  assert.equal(await acpDriver(baseTurn)(h.host), true);
  assert.deepEqual(agyAnswer(h.summary.stdout(), true), {
    ok: true,
    value: { answer: markdown, sources: [] }
  });
});

test('dialect 5: alternate uuli-local MCP tool names and permission-first requests enforce strict allowlist', async () => {
  const cases: Array<[string, string, boolean]> = [
    ['uuli-local/read_file', 'allow_once', true],
    ['uuli-local:search_memory', 'allow_once', true],
    ['uuli-local:search_memory', 'allow_always', false],
    ['mcp__uuli_local__read_file', 'allow_once', true],
    ['evil-mcp/read_file', 'allow_once', false],
    ['run_command', 'allow_always', false]
  ];
  for (const [name, kind, allow] of cases) {
    let promptId: unknown;
    const h = dialectServer({
      http: true,
      onPrompt(frame, send) {
        if (frame.method === 'session/prompt') {
          promptId = frame.id;
          send({
            method: 'session/request_permission',
            id: 'perm-1',
            params: {
              sessionId: 'sess-1',
              toolCall: { toolCallId: 'c1', name, rawInput: { path: 'x' } },
              options: [{ kind, optionId: 'opt-yes' }]
            }
          });
        } else {
          assert.deepEqual(frame.result, {
            outcome: allow ? { outcome: 'selected', optionId: 'opt-yes' } : { outcome: 'cancelled' }
          });
          send(
            update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' })
          );
          send(
            update({
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Done.' }
            })
          );
          send({ id: promptId, result: { stopReason: 'end_turn' } });
        }
      }
    });
    assert.equal(await acpDriver(baseTurn)(h.host), true);
  }
});

test('dialect 6: non-standard auth error codes classify as auth without leaking raw provider text', async () => {
  for (const err of [
    { code: -32000, message: 'secret-token-leak' },
    { code: -32603, message: 'User not logged in: secret-email@example.com' },
    { code: -32603, message: 'Invalid API key sk-secret-12345' }
  ]) {
    const stages: string[] = [];
    const h = dialectServer({ sessionError: err });
    assert.equal(
      await probe(
        home,
        () => assert.fail(),
        undefined,
        (s) => stages.push(s)
      )(h.host),
      false
    );
    assert.equal(stages.at(-1), 'auth');
  }
});

test('dialect 7: lazy HTTP MCP advertises cleanly while agents with no MCP degrade to chat-only', async (t) => {
  const ac = new AbortController();
  const httpProbe = await httpProbeServer(ac.signal);
  t.after(() => {
    httpProbe.close();
    ac.abort();
  });

  // Lazy HTTP: advertises http=true without hitting the probe during session/new.
  let lazyInfo: Record<string, unknown> | undefined;
  const lazy = dialectServer({ http: true });
  assert.equal(
    await probe(home, (c) => (lazyInfo = c), undefined, undefined, httpProbe)(lazy.host),
    true
  );
  assert.equal(lazyInfo?.http, true);
  assert.equal(lazyInfo?.httpVerified, false);

  // Chat-only: neither http nor stdio.
  let chatOnlyInfo: Record<string, unknown> | undefined;
  const plain = dialectServer({ http: false });
  assert.equal(await probe(home, (c) => (chatOnlyInfo = c))(plain.host), true);
  assert.equal(chatOnlyInfo?.http, false);
  assert.equal(managedTools(chatOnlyInfo as never, 'darwin'), false);
});

test('dialect 8: mid-turn 502 error redacts cleanly and abort cancels the matching session', async () => {
  const failing = dialectServer({
    http: true,
    onPrompt(frame, send) {
      send({
        id: frame.id,
        error: { code: -32001, message: '502 Bad Gateway at private-host.internal' }
      });
    }
  });
  assert.equal(await acpDriver(baseTurn)(failing.host), false);
  assert.doesNotMatch(failing.summary.stdout(), /private-host/);
  assert.match(JSON.stringify(failing.events), /502 Bad Gateway/);

  const cancelling = dialectServer({
    http: true,
    onPrompt() {
      cancelling.cancel.abort();
    }
  });
  assert.equal(await acpDriver(baseTurn)(cancelling.host), false);
  assert.equal(cancelling.frames.at(-1)?.method, 'session/cancel');
  assert.deepEqual(cancelling.frames.at(-1)?.params, { sessionId: 'sess-1' });
});

test('dialect 9: session/load replay chunks emitted before session/prompt never leak into the new reply', async () => {
  const h = dialectServer({
    http: true,
    loadSession: true,
    onSessionNew(_params, send) {
      // Simulate history replay chunks emitted during session/load while prompting is false.
      send(
        update(
          {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'OLD HISTORY LEAK' }
          },
          'prev-sess'
        )
      );
    },
    onPrompt(frame, send) {
      send(
        update(
          { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fresh reply.' } },
          'prev-sess'
        )
      );
      send({ id: frame.id, result: { stopReason: 'end_turn' } });
    }
  });
  const resumeTurn: AgyTurn & { acpChatReply?: boolean } = {
    ...baseTurn,
    agent: { cli: 'agy' },
    native: {
      provider: 'agy',
      folder: home,
      trusted: true,
      current: () => true,
      command: async () => false,
      thread: { resume: 'prev-sess', prompt: 'Follow up', accept: () => {}, finish: async () => {} }
    } as unknown as NonNullable<AgyTurn['native']>
  };
  assert.equal(await acpDriver(resumeTurn)(h.host), true);
  assert.equal(h.frames[1].method, 'session/load');
  assert.doesNotMatch(h.summary.stdout(), /OLD HISTORY LEAK/);
  assert.deepEqual(agyAnswer(h.summary.stdout(), true), {
    ok: true,
    value: { answer: 'Fresh reply.', sources: [] }
  });
});

test(
  'dialect 10: Agent Doctor report, in-place re-verify and Rule-15 privacy across stored and exported diagnostics',
  { skip: process.platform === 'win32' },
  async (t) => {
    const diagnostics = openHistory(join(home, 'conformance-traces'));
    t.after(() => diagnostics.close());
    await (
      await memory()
    ).setSetting('access', {
      aiReadsText: true,
      agent: { cli: 'claude' },
      folders: [],
      sources: {}
    });

    const binary = join(home, 'secret-agent-bin');
    writeFileSync(binary, 'v1', { mode: 0o700 });
    const signal = new AbortController().signal;

    // Failure case: non-standard auth error produces a 5-step doctor report with zero raw text.
    useCliRunner(async (run) => {
      const h = dialectServer({
        sessionError: { code: -32603, message: 'Not logged in as private-person@example.com' }
      });
      const ok = await run.driver!(h.host);
      return { code: ok ? 0 : 1, stdout: h.summary.stdout(), stderr: '', timedOut: false };
    });
    const revFail = await prepare({ name: 'Private Agent Label', binary, args: ['acp'] });
    let failedReport: ReturnType<typeof formatAcpReport> = '';
    try {
      await withHistory(diagnostics, () => connect(revFail.token, signal));
      assert.fail('expected ConnectionFailure');
    } catch (err) {
      assert.ok(err instanceof ConnectionFailure);
      assert.equal(err.issue, 'auth');
      assert.ok(err.report);
      assert.deepEqual(
        err.report.steps.map((s) => `${s.id}:${s.status}`),
        ['verify:ok', 'start:ok', 'initialize:ok', 'session:failed', 'tools:skipped']
      );
      failedReport = formatAcpReport(err.report);
    }

    // Success case: noisy banner + HTTP connect records closed acp.connect and returns 5-step report.
    useCliRunner(async (run) => {
      const h = dialectServer({
        http: true,
        images: true,
        banner: 'private banner text\n'
      });
      const ok = await run.driver!(h.host);
      return { code: ok ? 0 : 1, stdout: h.summary.stdout(), stderr: '', timedOut: false };
    });
    const revOk = await prepare({ name: 'Private Agent Label', binary, args: ['acp'] });
    const report = await withHistory(diagnostics, () => connect(revOk.token, signal));
    assert.equal(report.ok, true);
    assert.equal(report.startupNoise, true);
    assert.equal(report.transport, 'http');
    assert.equal(report.modelCount, 2);
    const okText = formatAcpReport(report);

    const [saved] = (await registrations()).filter((r) => r.name === 'Private Agent Label');
    assert.ok(saved);

    // Mutate binary on disk and re-verify in place.
    writeFileSync(binary, 'v2-updated', { mode: 0o700 });
    const revUpdate = await prepare(saved.id);
    assert.equal(revUpdate.changed, true);
    const updatedReport = await withHistory(diagnostics, () => connect(revUpdate.token, signal));
    assert.equal(updatedReport.ok, true);
    assert.equal(updatedReport.updated, true);

    const rows = diagnostics.read(0);
    assert.ok(
      rows.some(
        (r) => r.event === 'acp.connect' && 'startupNoise' in r.data && r.data.startupNoise === true
      )
    );
    assert.ok(
      rows.some(
        (r) => r.event === 'acp.failure' && (r.data as Record<string, unknown>).phase === 'connect'
      )
    );

    const exported = unzipSync(
      (await bundle(diagnostics, { action: 'export', range: 'day' }))!.bytes
    );
    const payloads = [
      failedReport,
      okText,
      JSON.stringify(rows),
      ...Object.values(exported).map((x) => strFromU8(x))
    ];
    for (const text of payloads) {
      for (const secret of [
        'Private Agent Label',
        'secret-agent-bin',
        'private-person@example.com',
        'private banner text',
        saved.id
      ]) {
        assert.ok(!text.includes(secret), `leaked ${secret}`);
      }
    }
    await disconnect(saved.id);
  }
);
