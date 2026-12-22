import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { useThrowawayHome } from './home.ts';
import { axis } from './fake-embed.ts';
import { claudeStream, fakeCli, sealedAsk } from './fake-cli.ts';

const root = useThrowawayHome('turn-metrics');
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
delete process.env.VITE_UULI_DESKTOP_DEV;
const { memory } = await import('@uuli/memory');
const { useEmbedder, useReactor } = await import('@uuli/models');
const { say, createChat, deleteChat } = await import('../src/lib/server/chats.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { outsideCallLog } = await import('../src/lib/server/ai/call-log.ts');
const { measureTurn, DevCall, beginDevCall, withLiveMetrics } =
  await import('../src/lib/server/ai/turn-metrics.ts');
const mem = await memory();
const db = mem.db;
const profileDir = join(root, 'profile');
mkdirSync(profileDir);
after(() => {
  useCliRunner(null);
  useEmbedder(null);
  useReactor(null);
});

test('Antigravity records fresh input separately from cache reads and writes', () => {
  const call = new DevCall('agy', performance.now());
  const { uncached, read, written } = call.finish(
    null,
    { input_tokens: 9, cache_read_tokens: 100, cache_write_tokens: 10 },
    null,
    null,
    null
  );
  assert.deepEqual({ uncached, read, written }, { uncached: 9, read: 100, written: 10 });
});

test('only desktop Dev measures chat attempts, even with the debug switch off', async () => {
  const run = async () => {
    assert.equal(beginDevCall('claude', performance.now()), undefined);
    return { failed: false };
  };
  await measureTurn({ chat: 'absent', line: 'absent' }, run);
  assert.equal((await db.query("select to_regclass('dev_chat_turns') as t")).rows[0].t, null);
  process.env.VITE_UULI_DESKTOP_DEV = 'fresh';
  useEmbedder(async (texts) => texts.map(() => axis(0)));
  useReactor(async () => null);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude', profileDir }
  });
  const tools = [
    {
      name: 'mcp__uuli-local__read_calendar',
      input: { text: 'private-input' },
      result: 'private-result'
    }
  ];
  const usage = {
    input_tokens: 10,
    cache_read_input_tokens: 30,
    cache_creation_input_tokens: 4,
    output_tokens: 6
  };
  useCliRunner(
    fakeCli(() => ({
      text: 'Ready.',
      stream: claudeStream({ text: 'Ready.', tools, sources: [] }),
      usage
    })).runner
  );
  const { id } = await createChat({});
  assert.ok(await say(id, 'Draft a short welcome.'));
  const { rows } =
    await db.query(`select t.chat_id,t.status,c.uncached,c.read,c.written,c.steps,e.tokens
 from dev_chat_turns t join dev_chat_calls c on t.id=c.turn_id join egress e on c.egress_id=e.id
 where e.purpose='chat'`);
  assert.equal(rows.length, 1);
  const [r] = rows;
  assert.deepEqual(
    [r.chat_id, r.status, r.uncached, r.read, r.written, r.tokens],
    [id, 'ok', 10, 30, 4, 50]
  );
  assert.match(JSON.stringify(r.steps), /read_calendar/);
  assert.doesNotMatch(JSON.stringify(r.steps), /private|Ready|welcome/);
  await deleteChat(id);
  assert.equal((await db.query('select * from dev_chat_calls')).rows.length, 0);
});

test('overlapping calls, retries, local tool callbacks and background work stay separate', async () => {
  process.env.VITE_UULI_DESKTOP_DEV = 'fresh';
  for (const id of ['one', 'two']) {
    await db.query("insert into chats(id,title) values($1,'test')", [id]);
    await db.query("insert into chat_messages(id,chat_id,role,text) values($1,$1,'you','test')", [
      id
    ]);
  }
  useCliRunner(
    fakeCli(() => ({
      value: {},
      stream: [
        {
          type: 'turn.completed',
          usage: { input_tokens: 30, cached_input_tokens: 24, output_tokens: 2 }
        }
      ]
    })).runner
  );
  const live = {};
  await Promise.all(
    ['one', 'two'].map((chat) =>
      measureTurn({ chat, line: chat }, async () => {
        await outsideCallLog(async () => {
          await Promise.resolve();
          assert.equal(beginDevCall('codex', performance.now()), undefined);
        });
        if (chat === 'one') {
          beginDevCall('claude', performance.now(), live)?.finish(null, null, null, null, null);
          outsideCallLog(() =>
            withLiveMetrics(live, () =>
              beginDevCall('claude', performance.now())?.finish(null, null, null, null, null)
            )
          );
        }
        const result = await callAi({
          ...(await sealedAsk('sort', 'Sort', 'Test')),
          agent: { cli: 'codex', profileDir },
          ms: 5000,
          schema: {}
        });
        assert.ok(result.ok);
        return { failed: false };
      })
    )
  );
  assert.deepEqual(
    (await db.query('select chat_id,calls from dev_chat_turns order by chat_id')).rows,
    [
      { chat_id: 'one', calls: 3 },
      { chat_id: 'two', calls: 1 }
    ]
  );
  assert.deepEqual(
    (
      await db.query(
        'select uncached,read,written,tokens from dev_chat_calls c join egress e on e.id=c.egress_id'
      )
    ).rows,
    Array(2).fill({ uncached: 6, read: 24, written: null, tokens: 32 })
  );
  const abort = AbortSignal.abort();
  await measureTurn({ chat: 'one', line: 'one', signal: abort }, async () => ({ failed: false }));
  await assert.rejects(
    measureTurn({ chat: 'one', line: 'one' }, async () => {
      throw new Error('test');
    })
  );
  assert.deepEqual(
    (
      await db.query("select status from dev_chat_turns where line_id='one' order by status")
    ).rows.map((r) => r.status),
    ['cancelled', 'failed', 'ok']
  );
});

test('Claude stream boundaries retain only elapsed times and fixed labels', () => {
  const call = new DevCall('claude', performance.now());
  const emit = (type: string, index = 0, content_block = {}) =>
    call.event({
      type: 'stream_event',
      event: { type, index, content_block, delta: { thinking: 'hidden' } }
    });
  emit('message_start');
  emit('content_block_start', 0, { type: 'thinking', thinking: 'private' });
  emit('content_block_delta');
  emit('content_block_stop', 1);
  assert.equal(call.steps.length, 2);
  emit('content_block_stop');
  emit('content_block_start', 1, { type: 'tool_use', name: 'StructuredOutput', input: 'private' });
  emit('content_block_stop', 1);
  emit('message_stop');
  assert.deepEqual(
    call.steps.map((s) => s.kind),
    ['stream_start', 'thinking_start', 'thinking_stop', 'structured_start', 'stream_stop']
  );
  for (const step of call.steps) assert.deepEqual(Object.keys(step).sort(), ['at', 'kind']);
  assert.doesNotMatch(JSON.stringify(call.steps), /hidden|private/);
});

for (const cli of ['codex', 'claude'] as const) {
  test(
    cli + ' groups repeated external tools only within one call without saving identifiers',
    () => {
      const record = (
        call: InstanceType<typeof DevCall>,
        id: string,
        server: string,
        tool: string
      ) => {
        const input = { token: 'private-' + id };
        if (cli === 'codex') {
          const item = { type: 'mcp_tool_call', id, server, tool, arguments: input };
          call.event({ type: 'item.started', item });
          call.event({ type: 'item.completed', item: { ...item, status: 'completed' } });
        } else {
          const block = { type: 'tool_use', id, name: 'mcp__' + server + '__' + tool, input };
          call.event({ type: 'assistant', message: { content: [block] } });
          call.event({
            type: 'user',
            message: { content: [{ type: 'tool_result', tool_use_id: id }] }
          });
        }
      };
      const first = new DevCall(cli, performance.now());
      record(first, 'private-1', 'private-a', 'private-task');
      record(first, 'private-2', 'private-b', 'private-task');
      record(first, 'private-3', 'private-a', 'private-status');
      record(first, 'private-4', 'private-a', 'private-task');
      record(first, 'private-5', 'uuli-local', 'read_file');
      const second = new DevCall(cli, performance.now());
      record(second, 'private-1', 'private-b', 'private-task');
      const groups = (call: InstanceType<typeof DevCall>) => {
        const result = call.finish(null, null, null, null, null);
        assert.doesNotMatch(JSON.stringify(result), /private|token/);
        return result.steps.map((s) => s.kind === 'tool' && s.external_group);
      };
      assert.deepEqual(groups(first), [1, 2, 3, 1, undefined]);
      assert.deepEqual(groups(second), [1]);
    }
  );
}

test('tool outcomes, missing events and repeated usage snapshots never store content', () => {
  const a = new DevCall('claude', performance.now());
  const block = {
    type: 'tool_use',
    id: 'private-id',
    name: 'mcp__private-host__private-tool',
    input: { name: 'private' }
  };
  for (const output_tokens of [5, 7])
    a.event({
      type: 'assistant',
      message: { id: 'private-message', usage: { output_tokens }, content: [block] }
    });
  a.event({ type: 'system', subtype: 'api_retry', error: 'private' });
  a.event({
    type: 'user',
    message: {
      content: [{ type: 'tool_result', tool_use_id: block.id, is_error: true, content: 'é' }]
    }
  });
  assert.equal(a.steps.length, 3);
  assert.equal(a.steps[0].kind === 'message' && a.steps[0].output, 7);
  const t = a.steps[1];
  assert.ok(t.kind === 'tool' && t.status === 'failed' && t.result_bytes === 2 && t.ms !== null);
  assert.doesNotMatch(JSON.stringify(a.steps), /private|é/);
  const b = new DevCall('codex', performance.now());
  b.event({ type: 'item.started', item: { type: 'command_execution', id: 'a' } });
  b.event({ type: 'item.started', item: { type: 'command_execution', id: 'b' } });
  b.event({ type: 'item.completed', item: { type: 'command_execution', id: 'b', exit_code: 1 } });
  b.event({
    type: 'item.completed',
    item: {
      type: 'mcp_tool_call',
      id: 'c',
      status: 'completed',
      server: 'uuli-local',
      tool: 'read_file'
    }
  });
  assert.deepEqual(
    b.steps.map((s) => s.kind === 'tool' && [s.status, s.ms === null]),
    [
      ['incomplete', true],
      ['failed', false],
      ['ok', true]
    ]
  );
  assert.equal(b.finish(null, { input_tokens: 4 }, null, null, null).uncached, null);
});

test('continuity reasons record only fixed labels', () => {
  const call = new DevCall('codex', performance.now());
  for (const phase of ['closed', 'clock', 'masked', 'private example'])
    call.event({ type: 'thread.state', phase });
  const result = call.finish(null, null, null, null, null);
  assert.deepEqual(
    result.steps.map((s) => s.kind),
    ['thread_closed', 'thread_clock', 'thread_masked']
  );
  assert.ok(!JSON.stringify(result).includes('private example'));
});
