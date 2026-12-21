import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import { decisionService } from '../src/decision.ts';

class Worker extends EventEmitter {
  pid = 12;
  killed = false;
  exitCode = null;
  ref() {}
  unref() {}
  send() {}
  kill() {
    this.killed = true;
  }
}
function setup() {
  const workers: Worker[] = [];
  const service = decisionService(() => {
    const worker = new Worker();
    workers.push(worker);
    return worker as unknown as ChildProcess;
  });
  return { service, workers };
}

test('a warning drains both active decisions, refusing new work until recovery', async () => {
  const { service, workers } = setup();
  const first = service.decide('Open the app');
  const second = service.decide('Switch to the app');
  service.pressure('warning');
  assert.equal(service.prepare(), false);
  assert.equal(await service.decide('Open the app'), null);
  workers[0].emit('message', { ready: true });
  workers[0].emit('message', { id: 2, score: 0.9 });
  assert.equal(await second, 0.9);
  assert.equal(workers[0].killed, false);
  workers[0].emit('message', { id: 1, score: 0.4 });
  assert.equal(await first, 0.4);
  assert.equal(workers[0].killed, true);
  assert.equal(service.prepare(), false);
  service.pressure('normal');
  assert.ok(service.prepare());
  assert.equal(workers.length, 2);
  workers[0].emit('exit', 0);
  service.pressure('warning');
  assert.ok(workers[1].killed);
});

test('critical pressure interrupts an active decision even after a warning', async () => {
  const { service, workers } = setup();
  const pending = service.decide('Open the app');
  service.pressure('warning');
  service.pressure('critical');
  assert.ok(workers[0].killed);
  workers[0].emit('message', { id: 1, score: 1 });
  assert.equal(await pending, null);
  assert.equal(service.prepare(), false);
});

test('warning keeps the original deadline and recovery can retain a busy worker', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { service, workers } = setup();
  const pending = service.decide('Open the app');
  t.mock.timers.tick(2900);
  service.pressure('warning');
  t.mock.timers.tick(100);
  assert.equal(await pending, null);
  assert.ok(workers[0].killed);
  service.pressure('normal');
  const next = service.decide('Open the app');
  service.pressure('warning');
  service.pressure('normal');
  workers[1].emit('message', { id: 1, score: 1 });
  assert.equal(await next, 1);
  assert.equal(workers[1].killed, false);
  t.mock.timers.tick(30000);
  assert.ok(workers[1].killed);
});
