import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import { background } from '../src/background.ts';

class Child extends EventEmitter {
  pid = 123;
  exitCode = null;
  killed = false;
  calls: number[] = [];
  ref() {}
  unref() {}
  kill() {
    this.killed = true;
  }
  send({ id }: { id: number }) {
    this.calls.push(id);
  }
  reply(i: number) {
    this.emit('message', { id: this.calls[i], result: i });
  }
}
function setup() {
  const children: Child[] = [];
  const service = background<{ q: string }, number>(() => {
    const child = new Child();
    children.push(child);
    return child as unknown as ChildProcess;
  }, 60000);
  const run = () => service.run({ q: 'sample' }, async () => 99);
  return { children, service, run };
}

test('pressure waits for concurrent work and a new request cancels retirement', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { children, service, run } = setup();
  const first = run(),
    second = run();
  const [child] = children;
  service.pressure('critical');
  child.reply(1);
  assert.equal(await second, 1);
  t.mock.timers.tick(120000);
  assert.equal(child.killed, false);
  child.reply(0);
  assert.equal(await first, 0);
  t.mock.timers.tick(999);
  const next = run();
  t.mock.timers.tick(1000);
  assert.equal(child.killed, false);
  child.reply(2);
  assert.equal(await next, 2);
  t.mock.timers.tick(1000);
  assert.equal(child.killed, true);
  service.pressure('normal');
  const again = run();
  child.emit('exit', 0);
  children[1].reply(0);
  assert.equal(await again, 0);
  t.mock.timers.tick(60000);
  assert.ok(children[1].killed);
});
test('an idle model exits on warning and a fresh one survives recovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { children, service, run } = setup();
  const first = run();
  children[0].reply(0);
  await first;
  service.pressure('warning');
  assert.ok(children[0].killed);
  const second = run();
  children[1].reply(0);
  await second;
  service.pressure('normal');
  t.mock.timers.tick(15000);
  assert.equal(children[1].killed, false);
  service.retireWhenIdle();
  assert.ok(children[1].killed);
});
test('a stopped child retries all pending calls locally, but a model error stays an error', async () => {
  const { children, run } = setup();
  const bad = run();
  children[0].emit('message', { id: children[0].calls[0], error: true });
  await assert.rejects(bad, /Local model failed/);
  const a = run(),
    b = run();
  children[0].emit('disconnect');
  assert.deepEqual(await Promise.all([a, b, run()]), [99, 99, 99]);
  assert.equal(children.length, 1);
});
test('a synchronous launch failure uses the local fallback', async () => {
  const service = background(() => {
    throw Error('Unavailable');
  });
  assert.equal(await service.run({}, async () => 42), 42);
});

test('speech makes room only after every in-flight model request completes', async () => {
  const { children, service, run } = setup();
  const a = run(),
    b = run();
  service.retireWhenIdle();
  children[0].reply(1);
  assert.equal(await b, 1);
  assert.equal(children[0].killed, false);
  children[0].reply(0);
  assert.equal(await a, 0);
  assert.equal(children[0].killed, true);
  const next = run();
  children[1].reply(0);
  assert.equal(await next, 0);
  assert.equal(children[1].killed, false);
  service.retireWhenIdle();
});
