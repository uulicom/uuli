import { mock, test, after } from 'node:test';
import { createServer } from 'node:http';
import { useThrowawayHome } from './test/home.ts';
import { ownAxes } from './test/fake-embed.ts';
import { once } from 'node:events';
import assert from 'node:assert/strict';
const live = process.argv[2] === '--live',
  login = process.env.HOME,
  providerEnv = { ...process.env };
const scratch = useThrowawayHome('latency', { scan: true, tmp: true });
const fs = await import('node:fs');
mock.module('node:fs', {
  exports: {
    ...fs,
    default: { ...fs.default },
    /** @param {string} p @param {BufferEncoding} o */
    mkdtempSync: (p, o) => fs.mkdtempSync(p.endsWith('uuli-ai-') ? scratch + '/driver-' : p, o)
  }
});
const home = process.env.UULI_SCAN_HOME;
mock.module('#lib/server/homes.ts', {
  exports: { ...(await import('#lib/server/homes.ts')), readHome: () => home }
});
delete process.env.UULI_SCAN_HOME;
Object.assign(process.env, {
  UULI_APP: '1',
  VITE_UULI_DESKTOP_DEV: 'daily',
  UULI_TOKEN_METRICS: '1',
  UULI_DIAGNOSTICS: '1'
});
const sdk = await import('@anthropic-ai/claude-agent-sdk');
/** @type {{i:number, mode:string, calls:number, help:number, search:number, passes:number, ok?:boolean, correct?:boolean, [key:string]:unknown}} */
let row;
let begin = 0;
const elapsed = () => Math.round(performance.now() - begin);
mock.module('@anthropic-ai/claude-agent-sdk', {
  exports: {
    ...sdk,
    /** @param {Parameters<typeof sdk.query>[0]} args */
    query: ({ prompt, options }) => {
      assert(live && options?.strictMcpConfig && Array.isArray(options.tools));
      row.searchEnabled = options.tools.includes('ToolSearch');
      const { spawnClaudeCodeProcess, pathToClaudeCodeExecutable, ...rest } = options;
      return sdk.query({
        prompt,
        options: { ...rest, maxTurns: 6, env: { ...providerEnv, ...options.env, HOME: login } }
      });
    }
  }
});
/** @type {Parameters<typeof ai.callAi>[0]['live'] | null} */
let current;
const ai = await import('#lib/server/ai/call.ts');
mock.module('#lib/server/ai/call.ts', {
  exports: {
    ...ai,
    /** @param {Parameters<typeof ai.callAi>[0]} req */
    callAi: async (req) => {
      current = req.live;
      try {
        return await ai.callAi(req);
      } finally {
        current = null;
      }
    }
  }
});
const { answerQuestion } = await import('#lib/server/ask.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { previewKey } = await import('#lib/server/ai/chat-driver.ts');
const { handleLocalMcp } = await import('#lib/server/live/server.ts');
const server = createServer(async (req, res) => {
  try {
    const t = performance.now();
    let body = '';
    for await (const c of req) body += c;
    const m = JSON.parse(body);
    if (
      !['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'ping'].includes(
        m.method
      ) ||
      (m.method === 'tools/call' && !['list_items', 'capability_help'].includes(m.params.name))
    )
      return res.writeHead(403).end();
    const response = await handleLocalMcp(
      new Request(base + req.url, {
        method: 'POST',
        headers: /** @type {Record<string,string>} */ (req.headers),
        body
      })
    );
    const data = await response.text();
    const ms = +(performance.now() - t).toFixed(1);
    if (m.method === 'tools/call') {
      const r = JSON.parse(data);
      if (m.params.name === 'list_items') {
        row.calls++;
        row.local = ms;
        row.at = elapsed();
        row.ok = !!r.result && !r.result.isError;
      } else row.help++;
    }
    if (m.method === 'tools/list') row.catalog = ms;
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(data);
  } catch {
    res.writeHead(400).end();
  }
});
let base = '';
after(() => {
  server.close();
  useCliRunner(null);
  useEmbedder(null);
  mock.restoreAll();
});
test('turn', async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  process.env.PORT = String(address.port);
  base = 'http://127.0.0.1:' + process.env.PORT;
  useEmbedder(ownAxes());
  const db = await memory(),
    agent = /** @type {const} */ ({ cli: 'claude' });
  await db.setSetting('access', {
    agent,
    aiReadsText: true,
    folders: [],
    sources: { browser: true },
    deep: { messages: true, mail: true, searches: true, calendar: true },
    liveReads: true,
    liveWrites: true,
    liveCalendar: true,
    agentTools: true
  });
  await db.setSetting(previewKey(agent), { driver: 'claude-sdk', profile: '', connectors: true });
  useCliRunner(async (run) => {
    assert(run.driver && run.cli === 'claude' && run.cwd.startsWith(scratch));
    row.pre = elapsed();
    const events = [];
    if (live) {
      const done = await run.driver({
        signal: AbortSignal.timeout(35000),
        env: { ...run.env, ENABLE_TOOL_SEARCH: row.mode === 'help' ? 'true' : 'false' },
        executable: 'claude',
        start() {
          throw Error('unexpected launch');
        },
        emit(event) {
          const e = /** @type {import('@anthropic-ai/claude-agent-sdk').SDKMessage} */ (event);
          const s = JSON.stringify(e);
          events.push(s);
          run.onLine?.(s);
          if (e.type === 'system' && e.subtype === 'init') {
            row.init = elapsed();
            row.model = e.model;
          }
          if (e.type === 'assistant') {
            if (e.error) row.error = e.error;
            row.first ??= elapsed();
            row.passes++;
            for (const b of e.message.content)
              if (b.type === 'tool_use' && b.name === 'ToolSearch') row.search++;
          }
          if (e.type === 'result') {
            row.reason = String('result' in e ? e.result : '')
              .match(
                /\b(?:40[013429]|5\d\d|not logged in|login|expired|limit|quota|authenticat\w+|credit|billing|unsupported|model|invalid|permission|network)\b/gi
              )
              ?.slice(0, 5);
            row.status = e.subtype;
            row.api = e.duration_api_ms;
            row.correct =
              e.subtype === 'success' &&
              /** @type {{answer?:string}|undefined} */ (e.structured_output)?.answer === 'EMPTY';
          }
        }
      });
      assert(done);
    } else {
      assert(current);
      await fetch(base + '/mcp/local', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + current.token,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'tools/call',
          id: 1,
          params: { name: 'list_items', arguments: {} }
        })
      });
      assert(row.ok);
      events.push(
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          structured_output: { answer: 'EMPTY', sources: [], permissions: [] }
        })
      );
    }
    return { code: 0, timedOut: false, stderr: '', stdout: events.join('\n') };
  });
  for (let i = 0; i < 10; i++)
    for (const mode of i % 2 ? ['help', 'original'] : ['original', 'help']) {
      process.env.UULI_CLAUDE_PROMPT = mode;
      process.env.UULI_CLAUDE_SEARCH = mode === 'help' ? '1' : '0';
      row = { i, mode, calls: 0, help: 0, search: 0, passes: 0 };
      begin = performance.now();
      const result = await answerQuestion({
        question:
          'Call list_items exactly once. If my list is empty answer exactly EMPTY, otherwise answer PRESENT. Do not use any other data sources.',
        history: [],
        chat: 'fixture' + i + mode
      });
      row.total = elapsed();
      row.failed = !!result.failed;
      console.log(JSON.stringify(row));
      assert(!result.failed && (!live || (row.calls === 1 && row.ok && row.correct)));
    }
});
