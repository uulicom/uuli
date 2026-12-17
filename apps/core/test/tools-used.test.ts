import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('tools-used');
await (
  await (await import('@uuli/memory')).memory()
).setSetting('access', { sources: {}, folders: [], aiReadsText: true });

const { memory } = await import('@uuli/memory');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { claudeToolsUsed, codexToolsUsed } = await import('../src/lib/server/ai/tools-used.ts');
const { fakeCli, sealedAsk } = await import('./fake-cli.ts');

const mem = await memory();

// The events below take the shapes a live call printed (claude 2.1.331 with `--output-format
// stream-json --verbose`, codex-cli 0.167.0 with `exec --json`), with invented values.
const lines = (...events: unknown[]) => events.map((e) => JSON.stringify(e)).join('\n') + '\n';

const toolUse = (id: string, name: string, input: unknown) => ({
  type: 'tool_use',
  id,
  name,
  input,
  caller: { type: 'direct' }
});

/** One `assistant` event, with the input copies Claude adds beside the message. */
const assistant = (...blocks: { id: string; input: unknown }[]) => ({
  type: 'assistant',
  message: {
    id: 'msg_example',
    type: 'message',
    role: 'assistant',
    content: blocks,
    stop_reason: 'tool_use'
  },
  wire_tool_inputs: Object.fromEntries(blocks.map((b) => [b.id, b.input])),
  session_id: 'session-example'
});

const toolResult = (id: string, text: string) => ({
  type: 'user',
  message: {
    role: 'user',
    content: [{ tool_use_id: id, type: 'tool_result', content: [{ type: 'text', text }] }]
  },
  tool_use_result: [{ type: 'text', text }]
});

const claudeInit = {
  type: 'system',
  subtype: 'init',
  model: 'claude-example',
  tools: ['mcp__gmail__create_draft'],
  mcp_servers: [{ name: 'gmail', status: 'connected', source: 'dynamic' }]
};

const claudeResult = (extra: Record<string, unknown> = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'Drafted it.',
  permission_denials: [],
  usage: { input_tokens: 4, output_tokens: 20 },
  ...extra
});

const sam = { to: 'sam@example.invalid', body: 'Lunch on Friday?' };

test("Claude's stream gives each tool by server and name, never its input", () => {
  const stdout = lines(
    claudeInit,
    assistant(toolUse('t1', 'mcp__gmail__create_draft', sam)),
    toolResult('t1', 'Draft saved for sam@example.invalid'),
    assistant(toolUse('t2', 'mcp__gmail__create_draft', sam)),
    // Claude can print the same block again; it ran once.
    assistant(toolUse('t1', 'mcp__gmail__create_draft', sam)),
    claudeResult()
  );
  const used = claudeToolsUsed(stdout);
  // t1 has its result back; t2 has none, so it did not finish.
  assert.deepEqual(used, [{ server: 'gmail', tool: 'create_draft', n: 2, done: 1 }]);
  assert.ok(!JSON.stringify(used).includes('sam@'));
});

test("a Claude tool that is not a server's is the app's own, and a server's name ends at its first __", () => {
  const stdout = lines(
    assistant(toolUse('t1', 'Read', {}), toolUse('t2', 'mcp__acme__hr__find', {})),
    claudeResult()
  );
  assert.deepEqual(claudeToolsUsed(stdout), [
    { server: 'builtin', tool: 'Read', n: 1, done: 0 },
    { server: 'acme', tool: 'hr__find', n: 1, done: 0 }
  ]);
});

test('the answer Claude gives through a schema is not counted as a tool', () => {
  const answer = { echoed: 'a word' };
  const stdout = lines(
    assistant(toolUse('t1', 'mcp__gmail__create_draft', sam)),
    assistant(toolUse('t2', 'StructuredOutput', answer)),
    claudeResult({ structured_output: answer })
  );
  assert.deepEqual(claudeToolsUsed(stdout), [
    { server: 'gmail', tool: 'create_draft', n: 1, done: 0 }
  ]);
});

const codexMcp = (id: string, status: string) => ({
  id,
  type: 'mcp_tool_call',
  server: 'linear',
  tool: 'save_issue',
  arguments: { title: 'Invented issue' },
  result: null,
  error: null,
  status
});

test("Codex's events count the MCP tools and the commands it ran", () => {
  const stdout = lines(
    { type: 'thread.started', thread_id: 'thread-example' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'On it.' } },
    { type: 'item.started', item: codexMcp('item_1', 'in_progress') },
    { type: 'item.completed', item: codexMcp('item_1', 'completed') },
    { type: 'item.completed', item: codexMcp('item_2', 'completed') },
    { type: 'item.completed', item: codexMcp('item_1', 'completed') },
    {
      type: 'item.completed',
      item: { id: 'item_3', type: 'command_execution', command: 'ls', status: 'completed' }
    },
    { type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 10 } }
  );
  const used = codexToolsUsed(stdout);
  assert.deepEqual(used, [
    { server: 'linear', tool: 'save_issue', n: 2, done: 2 },
    { server: 'builtin', tool: 'command_execution', n: 1, done: 1 }
  ]);
  assert.ok(!JSON.stringify(used).includes('Invented issue'));
});

test('Codex transport completion still counts a tool error as unsuccessful', () => {
  const item = {
    type: 'mcp_tool_call',
    server: 'uuli-local',
    tool: 'search_web',
    status: 'completed'
  };
  const events = [{ isError: true }, { is_error: true }, { isError: false }].map((result, id) => ({
    type: 'item.completed',
    item: { ...item, id: String(id), result }
  }));
  assert.deepEqual(codexToolsUsed(lines({ type: 'thread.started' }, ...events)), [
    { server: 'uuli-local', tool: 'search_web', n: 3, done: 1 }
  ]);
});

test('a tool call finishes only when its result came back: Claude without an error, Codex completed', () => {
  const failed = {
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          tool_use_id: 't2',
          type: 'tool_result',
          is_error: true,
          content: [{ type: 'text', text: 'The server did not answer.' }]
        }
      ]
    }
  };
  const claude = lines(
    assistant(toolUse('t1', 'mcp__gmail__create_draft', sam)),
    toolResult('t1', 'Draft saved'),
    assistant(toolUse('t2', 'mcp__gmail__create_draft', sam)),
    failed,
    claudeResult()
  );
  assert.deepEqual(claudeToolsUsed(claude), [
    { server: 'gmail', tool: 'create_draft', n: 2, done: 1 }
  ]);
  const codex = lines(
    { type: 'thread.started' },
    { type: 'item.completed', item: codexMcp('item_1', 'completed') },
    { type: 'item.completed', item: codexMcp('item_2', 'failed') },
    { type: 'turn.completed' }
  );
  assert.deepEqual(codexToolsUsed(codex), [
    { server: 'linear', tool: 'save_issue', n: 2, done: 1 }
  ]);
});

test('output with no events means Uuli could not tell', () => {
  assert.equal(claudeToolsUsed(''), null);
  assert.equal(claudeToolsUsed('not json'), null);
  assert.equal(codexToolsUsed('{"type":"other"}'), null);
  assert.deepEqual(claudeToolsUsed(lines(claudeInit, claudeResult())), []);
  assert.deepEqual(codexToolsUsed(lines({ type: 'turn.completed' })), []);
});

test('a tool whose name cannot be read means Uuli could not tell', () => {
  const unnamed = { type: 'tool_use', id: 't1', input: {} };
  assert.equal(claudeToolsUsed(lines(assistant(unnamed), claudeResult())), null);
  const noServer = { id: 'item_1', type: 'mcp_tool_call', tool: 'save_issue', status: 'completed' };
  assert.equal(
    codexToolsUsed(lines({ type: 'thread.started' }, { type: 'item.completed', item: noServer })),
    null
  );
});

beforeEach(async () => {
  useCliRunner(null);
  await mem.db.query('delete from egress');
});

/** The request each call sends, sealed for `purpose` by a gate of its own. */
const ask = async (purpose: 'sort' | 'chat') => ({
  ...(await sealedAsk(purpose, 'You sort.', 'Sort this.')),
  ms: 5000
});
const codex = { cli: 'codex' as const };

async function lastToolsUsed() {
  const [row] = await mem.egress({ limit: 1 });
  return row.toolsUsed;
}

test('a Codex call reads its events, and a command it ran is recorded even with tools off', async () => {
  const command = { id: 'item_0', type: 'command_execution', command: 'ls', status: 'completed' };
  const fake = fakeCli(() => ({
    text: 'Sorted.',
    stdout: lines(
      { type: 'thread.started' },
      { type: 'item.completed', item: command },
      { type: 'turn.completed' }
    )
  }));
  useCliRunner(fake.runner);
  const r = await callAi({ ...(await ask('sort')), agent: codex });
  assert.equal(r.ok && r.value, 'Sorted.');
  assert.ok(fake.runs[0].args.includes('--json'));
  assert.deepEqual(await lastToolsUsed(), [
    { server: 'builtin', tool: 'command_execution', n: 1, done: 1 }
  ]);
});

test('a Codex call with tools off whose output has no events records no tools', async () => {
  useCliRunner(fakeCli(() => ({ text: 'Sorted.' })).runner);
  await callAi({ ...(await ask('sort')), agent: codex });
  // Read the column itself: the row's reader shows a tools-off null as none too.
  const { rows } = await mem.db.query<{ used: unknown }>('select tools_used as used from egress');
  assert.deepEqual(rows, [{ used: [] }]);
});

test('a Codex tool call that was refused or failed is counted as asked for, and the answer is passed on as the AI gave it', async () => {
  const call = (id: string, tool: string, status: string, message: string | null) => ({
    id,
    type: 'mcp_tool_call',
    server: 'cal',
    tool,
    arguments: { title: 'Invented lunch' },
    result: null,
    error: message === null ? null : { message },
    status
  });
  const answer = 'I could not add the lunch to your calendar.';
  useCliRunner(
    fakeCli(() => ({
      text: answer,
      stdout: lines(
        { type: 'thread.started', thread_id: 'thread-example' },
        { type: 'turn.started' },
        { type: 'item.started', item: call('item_0', 'create_event', 'in_progress', null) },
        {
          type: 'item.completed',
          item: call(
            'item_0',
            'create_event',
            'failed',
            'MCP tool call requires approval, but approval policy is never'
          )
        },
        {
          type: 'item.completed',
          item: call('item_1', 'find_time', 'failed', 'The calendar did not answer.')
        },
        { type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: answer } },
        { type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 10 } }
      )
    })).runner
  );
  const r = await callAi({ ...(await ask('chat')), agent: codex, tools: true });
  // The app exited cleanly, so the call answered; Uuli adds nothing to what the AI said.
  assert.equal(r.ok && r.value, answer);
  assert.deepEqual(await lastToolsUsed(), [
    { server: 'cal', tool: 'create_event', n: 1, done: 0 },
    { server: 'cal', tool: 'find_time', n: 1, done: 0 }
  ]);
});

test('a Codex call asked for tools gets none, so output with no events records none', async () => {
  useCliRunner(fakeCli(() => ({ text: 'Sorted.' })).runner);
  await callAi({ ...(await ask('chat')), agent: codex, tools: true });
  assert.deepEqual(await lastToolsUsed(), []);
});
