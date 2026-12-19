import { splitUsage, catalogSize } from './src/lib/server/ai/token-metrics.ts';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createServer } from 'node:http';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
if (process.argv[2] !== '--live') throw Error('Requires explicit --live');
const core = process.argv.includes('--core');
const deferred = process.argv.includes('--search'),
  invoke = process.argv.includes('--invoke');
const cwd = mkdtempSync(tmpdir() + '/probe-');
let prompt = invoke
    ? 'Use fixture_1 once with label sample. Reply only with its returned code.'
    : 'Reply only OK. Do not use tools.',
  system = invoke
    ? 'Synthetic benchmark. Use only the requested fixture and tool search if needed.'
    : 'This is a synthetic benchmark. Never invoke tools.';
/** @type {Array<{name:string, description:string, inputSchema:object}>} */
let tools = [];
/** @param {string} text */
function matches(text) {
  if (core) {
    try {
      return JSON.parse(text).answer?.trim() === 'OK';
    } catch {}
  }
  return text.trim() === (invoke ? 'F37K' : 'OK');
}
let lists = 0,
  calls = 0,
  correct = false,
  searches = 0;
function fixtures() {
  const child = spawnSync(
    process.execPath,
    ['--experimental-test-module-mocks', 'test/token-baseline.test.ts'],
    {
      env: { ...process.env, UULI_PROBE_PIPE: '3' },
      stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
      maxBuffer: 2000000
    }
  );
  if (child.status !== 0 || !child.output[3]) throw Error('Fixture assembly failed');
  const rows = child.output[3]
    .toString()
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
  if (rows.length !== 6) throw Error('Missing fixtures');
  return rows;
}
const rows = core ? fixtures() : [];
if (process.argv.includes('--dry')) {
  console.log('Prepared', rows.length);
  rmdirSync(cwd);
  process.exit(0);
}
const server = createServer(async (req, res) => {
  if (req.method !== 'POST') return res.writeHead(405).end();
  try {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { method, id, params } = JSON.parse(body);
    if (id == null) return res.writeHead(202).end();
    let result = {};
    if (method === 'initialize')
      result = {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1.0.0' }
      };
    if (method === 'tools/list') {
      lists++;
      result = { tools };
    }
    if (method === 'tools/call') {
      calls++;
      correct = invoke && params.name === 'fixture_1' && params.arguments?.label === 'sample';
      result = correct
        ? { content: [{ type: 'text', text: 'F37K' }] }
        : { isError: true, content: [] };
    }
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  } catch {
    res.writeHead(400).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
const address = server.address();
if (!address || typeof address === 'string') throw Error('Missing port');
const url = 'http://127.0.0.1:' + address.port + '/mcp';
async function codex() {
  const p = spawn(
    'codex',
    [
      'app-server',
      ...[
        'shell_tool',
        'unified_exec',
        'view_image',
        'browser_use',
        'computer_use',
        'memories',
        'plugins',
        'apps',
        'hooks',
        'multi_agent',
        'goals'
      ].flatMap((x) => ['--disable', x]),
      '-c',
      'web_search="disabled"',
      '-c',
      'mcp_servers={fixture={url="' + url + '",required=true}}'
    ],
    { cwd, stdio: ['pipe', 'pipe', 'ignore'] }
  );
  /** @param {number|undefined} id @param {string} method @param {unknown} params */
  const send = (id, method, params) => p.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  const timer = setTimeout(() => p.kill(), 55000);
  let model,
    usage,
    answerOK = false,
    passes = 0;
  try {
    send(0, 'initialize', {
      clientInfo: { name: 'probe', version: '1.0.0' },
      capabilities: { experimentalApi: true }
    });
    for await (const line of createInterface({ input: p.stdout })) {
      const { method, id, result, error, params } = JSON.parse(line);
      if (error) throw Error('rpc ' + id + ' code ' + error.code);
      if (method && id != null) throw Error('unexpected permission');
      if (id === 0) {
        send(undefined, 'initialized', {});
        send(1, 'config/read', { cwd });
      }
      if (id === 1) {
        const config = Object.fromEntries(
          Object.keys(result.config.mcp_servers || {})
            .filter((k) => k !== 'fixture')
            .map((k) => ['mcp_servers.' + k + '.enabled', false])
        );
        send(2, 'thread/start', {
          config,
          cwd,
          ephemeral: true,
          approvalPolicy: 'on-request',
          sandbox: 'read-only',
          developerInstructions: system
        });
      }
      if (id === 2) {
        model = result.model;
        send(3, 'turn/start', {
          threadId: result.thread.id,
          input: [{ type: 'text', text: prompt, text_elements: [] }]
        });
      }
      if (method === 'thread/tokenUsage/updated') {
        usage = params.tokenUsage.total;
        passes++;
      }
      if (method === 'item/completed' && params.item.type === 'agentMessage')
        answerOK = matches(params.item.text);
      if (method === 'turn/completed')
        return {
          model,
          answerOK,
          status: params.turn.status,
          passes,
          ...splitUsage('codex-app', usage)
        };
    }
    throw Error('app closed');
  } finally {
    clearTimeout(timer);
    p.kill();
  }
}
async function claude() {
  let model, available;
  const abortController = new AbortController(),
    timer = setTimeout(() => abortController.abort(), 55000);
  try {
    for await (const m of query({
      prompt,
      options: {
        cwd,
        abortController,
        pathToClaudeCodeExecutable: process.env.HOME + '/.local/bin/claude',
        tools: deferred ? ['ToolSearch'] : [],
        ...(deferred ? { env: { ...process.env, ENABLE_TOOL_SEARCH: 'true' } } : {}),
        maxTurns: invoke ? 5 : 1,
        settingSources: [],
        strictMcpConfig: true,
        mcpServers: { fixture: { type: 'http', url } },
        persistSession: false,
        systemPrompt: system,
        canUseTool: async (name, input) =>
          (deferred && name === 'ToolSearch') || (invoke && name === 'mcp__fixture__fixture_1')
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: 'disabled' }
      }
    })) {
      if (m.type === 'system' && m.subtype === 'init') {
        model = m.model;
        available = m.tools.filter((x) => x.startsWith('mcp__fixture__')).length;
      }
      if (m.type === 'assistant')
        searches += m.message.content.filter(
          (b) => b.type === 'tool_use' && b.name === 'ToolSearch'
        ).length;
      if (m.type === 'assistant' && m.error) console.log('Claude error category', m.error);
      if (m.type === 'result' && m.is_error) {
        const categories = String('result' in m ? m.result : '').match(
          /\b(?:40[013429]|5\d\d|not logged in|login|expired|limit|resets?|quota|authenticat\w+|credit|billing|unsupported|model|overloaded|invalid|permission|network|connect\w*|timeout|unavailable)\b/gi
        );
        console.log('Failure indicators', categories);
      }
      if (m.type === 'result')
        return {
          model,
          answerOK: 'result' in m && matches(m.result),
          available,
          status: m.subtype,
          error: m.is_error,
          turns: m.num_turns,
          ...splitUsage('claude-sdk', m.usage)
        };
    }
  } finally {
    clearTimeout(timer);
  }
}
for (const run of [codex, claude].filter((fn) => !process.argv[3] || process.argv[3] === fn.name))
  for (const variant of core
    ? rows.filter(
        (r) => r.cli === run.name && (!process.argv.includes('--help-only') || r.mode === 'help')
      )
    : [null])
    for (const n of variant ? [variant.tools.length] : invoke ? [50] : [2, 50]) {
      if (variant) {
        if (invoke) throw Error('Core sizing never executes tools');
        system = variant.system;
        prompt = 'Question: Reply only OK. Do not use tools.';
      }
      tools =
        variant?.tools ??
        Array.from({ length: n }, (_, i) => ({
          name: 'fixture_' + i,
          description: (
            'Synthetic record lookup for sample group ' +
            i +
            '. This benchmark function has no side effects and is unavailable for execution. '
          ).repeat(8),
          inputSchema: {
            type: 'object',
            properties: { label: { type: 'string', description: 'Sample label for group ' + i } },
            required: ['label']
          }
        }));
      for (const trial of [1, 2]) {
        const start = Date.now();
        lists = calls = searches = 0;
        correct = false;
        try {
          const data = await run();
          console.log(
            JSON.stringify({
              mode: variant?.mode,
              driver: run.name,
              n,
              trial,
              lists,
              calls,
              correct,
              searches,
              deferred,
              invoke,
              ms: Date.now() - start,
              ...catalogSize(tools),
              ...data
            })
          );
          if (
            !data?.input ||
            !lists ||
            !data.answerOK ||
            (invoke ? calls !== 1 || !correct : calls !== 0) ||
            ('error' in data && data.error)
          ) {
            process.exitCode = 1;
            break;
          }
        } catch (e) {
          process.exitCode = 1;
          if (!(e instanceof Error)) throw e;
          console.log(
            run.name,
            n,
            trial,
            'failure',
            e.name,
            /^(rpc |other servers|app closed|unexpected permission)/.test(e.message)
              ? e.message
              : 'code' in e
                ? e.code
                : undefined
          );
          break;
        }
      }
    }
server.close();
try {
  rmdirSync(cwd);
} catch {}
