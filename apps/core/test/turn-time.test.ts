import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { TurnTime, CHAT_IDLE_MS } from '#lib/server/ai/turn-time.ts';

function turn(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const time = new TurnTime(() => Date.now());
  let ended = 0;
  time.start(150_000, () => ended++);
  const advance = (ms: number) => t.mock.timers.tick(ms);
  return { time, advance, ended: () => ended };
}

test('a nested lookup can finish after the old outer deadline and the agent can keep answering', (t) => {
  const { time, advance, ended } = turn(t);
  advance(7000);
  time.event({ type: 'item.completed', item: { type: 'agent_message' } });
  advance(89000 - 7000);
  time.activity('tool');
  advance(122000 - 89000);
  time.activity('tool');
  advance(150500 - 122000);
  assert.equal(ended(), 0);
  time.activity('tool');
  for (let n = 0; n < 12; n++) {
    advance(120000);
    time.event({ type: 'item.completed', item: { type: 'mcp_tool_call' } });
    assert.equal(ended(), 0);
  }
  time.stop();
  advance(CHAT_IDLE_MS);
  assert.equal(ended(), 0);
});

test('two completed tools and 133s of silence do not kill the active Codex turn', (t) => {
  const { time, advance, ended } = turn(t);
  advance(5000);
  time.event({ type: 'item.completed', item: { type: 'agent_message' } });
  advance(17000 - 5000);
  time.event({ type: 'item.completed', item: { type: 'mcp_tool_call' } });
  advance(150000 - 17000);
  assert.equal(ended(), 0);
  advance(CHAT_IDLE_MS - (150000 - 17000) - 1);
  time.event({ type: 'error', message: 'retry' });
  time.event({ type: 'turn.started' });
  time.event({ type: 'system', subtype: 'api_retry' });
  advance(1);
  assert.equal(ended(), 1);
  assert.deepEqual(time.metrics(), {
    deadline: 'idle',
    lastActivity: 'tool',
    idleMs: CHAT_IDLE_MS
  });
});
test('startup still ends if the provider emits only status and error lines', (t) => {
  const { time, advance, ended } = turn(t);
  advance(149999);
  for (const type of ['ping', 'error', 'system', 'thread.started']) time.event({ type });
  advance(1);
  assert.equal(ended(), 1);
  assert.deepEqual(time.metrics(), { deadline: 'startup', lastActivity: 'none', idleMs: 150000 });
});
test('Claude stream progress extends the turn but cancellation disarms it immediately', (t) => {
  const { time, advance, ended } = turn(t);
  advance(100);
  time.event({ type: 'stream_event', event: { type: 'message_start' } });
  advance(CHAT_IDLE_MS - 1);
  time.event({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { text: 'fictional' } }
  });
  advance(60000);
  time.stop();
  advance(CHAT_IDLE_MS);
  assert.equal(ended(), 0);
  assert.deepEqual(time.metrics(), { lastActivity: 'output', idleMs: 60000 });
});

test('file work and commands can cross both former limits, then expire on silence', (t) => {
  const { time, advance, ended } = turn(t);
  time.event({ type: 'turn.started' });
  advance(120_000);
  time.event({ type: 'item.started', item: { type: 'file_change' } });
  advance(240_000);
  assert.equal(ended(), 0);
  time.event({ type: 'item.completed', item: { type: 'file_change' } });
  for (let i = 0; i < 2; i++) {
    time.event({ type: 'item.started', item: { type: 'command_execution' } });
    advance(600_000);
    assert.equal(ended(), 0);
    time.event({ type: 'item.completed', item: { type: 'command_execution' } });
  }
  advance(CHAT_IDLE_MS - 1);
  assert.equal(ended(), 0);
  advance(1);
  assert.equal(ended(), 1);
  assert.deepEqual(time.metrics(), {
    deadline: 'idle',
    lastActivity: 'tool',
    idleMs: CHAT_IDLE_MS
  });
});

test('silent native builds stay active until all commands finish, then idle expires', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const time = new TurnTime(() => Date.now(), true);
  let expired = false;
  time.start(150_000, () => (expired = true));
  const item = { type: 'command_execution', id: 'build' };
  time.event({ type: 'item.started', item });
  time.event({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Bash', id: 'tests' }] }
  });
  t.mock.timers.tick(2 * CHAT_IDLE_MS);
  assert.equal(expired, false);
  time.event({ type: 'item.completed', item });
  t.mock.timers.tick(2 * CHAT_IDLE_MS);
  assert.equal(expired, false);
  time.event({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tests' }] }
  });
  t.mock.timers.tick(CHAT_IDLE_MS - 1);
  assert.equal(expired, false);
  t.mock.timers.tick(1);
  assert.equal(expired, true);
});

test('idle time resumes after the last local approval or action finishes', (t) => {
  const { time, advance, ended } = turn(t);
  time.activity('tool');
  const first = time.pauseIdle();
  const last = time.pauseIdle();
  advance(CHAT_IDLE_MS * 2);
  first();
  first();
  advance(CHAT_IDLE_MS * 2);
  assert.equal(ended(), 0);
  last();
  advance(CHAT_IDLE_MS - 1);
  assert.equal(ended(), 0);
  advance(1);
  assert.equal(ended(), 1);
});
