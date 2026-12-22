import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TurnTime } from '#lib/server/ai/turn-time.ts';

test('quiet interactive startup and reasoning have no expiry timer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const time = new TurnTime(() => Date.now());
  time.start();
  t.mock.timers.tick(36_000_000);
  time.event({ type: 'turn.started' });
  time.event({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { text: 'Hello' } }
  });
  t.mock.timers.tick(36_000_000);
  time.event({ type: 'ping' });
  time.stop();
  assert.deepEqual(time.metrics(), { idleMs: 36_000_000, lastActivity: 'output' });
});

test('parallel native tools and local actions remain active through silence until each result arrives', () => {
  const time = new TurnTime();
  time.start();
  const done = time.pauseIdle();
  const names = [
    'run_command',
    'bash',
    'shell',
    'execute',
    'mcp__uuli-local__folder_settings',
    'Bash'
  ];
  time.event({
    type: 'assistant',
    message: { content: names.map((name) => ({ type: 'tool_use', name, id: name })) }
  });
  const item = { type: 'command_execution', id: 'codex' };
  time.event({ type: 'item.started', item });
  done();
  done();
  for (const name of names) {
    assert.ok(time.busy);
    time.event({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: name }] }
    });
  }
  assert.ok(time.busy);
  time.event({ type: 'item.completed', item });
  assert.equal(time.busy, false);
  time.stop();
});

test('Codex image, wait and helper steps count as work while the stream is quiet', () => {
  for (const type of ['image_generation', 'image_view', 'sleep', 'sub_agent']) {
    const time = new TurnTime();
    time.start();
    const item = { type, id: 'test' };
    time.event({ type: 'item.started', item });
    assert.equal(time.busy, true);
    time.event({ type: 'item.completed', item });
    assert.equal(time.busy, false);
    assert.equal(time.metrics().lastActivity, 'tool');
    time.event({ type: 'item.started', item: { type: 'plan', id: 'plan' } });
    assert.equal(time.metrics().lastActivity, 'output');
    time.stop();
  }
});
