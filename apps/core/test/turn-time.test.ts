import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pauseForDecision } from '#lib/server/decision-time.ts';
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

test('worker silence resets on output, pauses for concurrent tools and approvals, then expires once', (t) => {
  const clock = t.mock.timers;
  clock.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const time = new TurnTime(Date.now, 100, 'worker');
  let expired = 0;
  time.start(() => expired++);
  clock.tick(90);
  time.event({ type: 'turn.started' });
  for (let i = 0; i < 6; i++) {
    clock.tick(90);
    time.event({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { thinking: '…' } }
    });
  }
  assert.equal(time.metrics().lastActivity, 'output');
  const resume = pauseForDecision('worker');
  const item = { type: 'command_execution', id: 'tool' };
  time.event({ type: 'item.started', item });
  clock.tick(3600000);
  time.event({ type: 'item.completed', item });
  clock.tick(3600000);
  resume();
  clock.tick(99);
  assert.equal(expired, 0);
  time.event({ type: 'ping' });
  clock.tick(1);
  assert.equal(expired, 1);
  assert.deepEqual(time.metrics(), { idleMs: 100, lastActivity: 'tool' });
  clock.tick(10000);
  assert.equal(expired, 1);
});

test('only workers stop after two idle failures on one turn, after any open decision', () => {
  for (const limit of [undefined, 240000]) {
    const time = new TurnTime(Date.now, limit);
    let expired = false;
    time.start(() => {
      expired = true;
    });
    const idle = { type: 'agy.stream', reason: 'idle' };
    time.event(idle);
    time.event({ type: 'agy.stream', reason: 'error' });
    assert.equal(expired, false);
    const done = time.pauseIdle();
    time.event(idle);
    assert.equal(expired, false);
    done();
    assert.equal(expired, !!limit);
    time.stop();
  }
});

test('terminal handoff re-arms silence immediately despite a missing tool result, preserving real waits', (t) => {
  const clock = t.mock.timers;
  clock.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let expiries = 0;
  const time = new TurnTime(Date.now, 150000, 'team');
  time.start(() => expiries++);
  const tool = (id: string, name: string) =>
    time.event({ type: 'assistant', message: { content: [{ id, name, type: 'tool_use' }] } });
  clock.tick(149999);
  tool('report', 'mcp__uuli-local__report_handoff');
  tool('other', 'read_file');
  time.handoff(true);
  assert.equal(time.idleLimitMs, 25000);
  clock.tick(90000);
  assert.equal(expiries, 0);
  const resume = pauseForDecision('team');
  time.event({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'other' }] }
  });
  clock.tick(3600000);
  assert.equal(expiries, 0);
  resume();
  assert.equal(time.busy, false);
  clock.tick(24999);
  assert.equal(expiries, 0);
  clock.tick(1);
  assert.equal(expiries, 1);
  clock.tick(25000);
  assert.equal(expiries, 1);
});
test('an accepted report shortens the active worker deadline only and a non-terminal correction restores it', (t) => {
  const clock = t.mock.timers;
  clock.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let expiries = 0;
  for (const limit of [undefined, 240000, 150000]) {
    const time = new TurnTime(Date.now, limit);
    time.start(() => expiries++);
    time.handoff(true);
    assert.equal(time.idleLimitMs, limit ? 25000 : undefined);
    time.handoff(false);
    assert.equal(time.idleLimitMs, limit);
    clock.tick(26000);
    time.handoff(true);
    clock.tick(24000);
    time.activity('output');
    clock.tick(24000);
    assert.equal(time.metrics().idleMs, 0);
    clock.tick(1000);
    time.stop();
  }
  assert.equal(expiries, 2);
});

test('Antigravity waits 45s from init only, then allows six minutes of active silence', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let expired = 0;
  const time = new TurnTime(Date.now, 360_000, 'agy');
  time.start(() => expired++);
  t.mock.timers.tick(64_000);
  time.agyInit();
  t.mock.timers.tick(44_999);
  time.agyInit();
  assert.equal(expired, 0);
  t.mock.timers.tick(1);
  assert.equal(expired, 1);
  const active = new TurnTime(Date.now, 360_000, 'agy');
  active.start(() => expired++);
  active.agyInit();
  t.mock.timers.tick(40_000);
  active.agyStep();
  t.mock.timers.tick(359_999);
  assert.equal(expired, 1);
  const resume = active.pauseIdle();
  t.mock.timers.tick(900_000);
  assert.equal(expired, 1);
  resume();
  t.mock.timers.tick(360_000);
  assert.equal(expired, 2);
});
