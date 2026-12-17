import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { speechService, type SpeechRequest } from '../src/speech.ts';

class Recognizer extends EventEmitter {
  pid = 123;
  killed = false;
  exitCode = null;
  calls: SpeechRequest[] = [];
  ref() {}
  unref() {}
  kill() {
    this.killed = true;
  }
  send(request: SpeechRequest) {
    this.calls.push(request);
  }
  reply(index: number, text = '') {
    this.emit('message', { id: this.calls[index].id, text });
  }
}

function setup(gib = 8, makeRoom?: () => void) {
  const children: Recognizer[] = [];
  const service = speechService({
    spawn: () => {
      const child = new Recognizer();
      children.push(child);
      return child as unknown as ChildProcess;
    },
    ram: gib * 2 ** 30,
    makeRoom
  });
  return { children, service };
}

const model = { path: 'local', engine: 'parakeet' } as const;
const audio = new Float32Array(16000);

test('a press and a fast release share a process even under critical pressure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { children, service } = setup();
  const press = service.run(model);
  const final = service.run(model, audio);
  const [child] = children;
  assert.equal(child.calls[0].samples, undefined);
  assert.equal(child.calls[1].samples, audio);
  service.pressure('critical');
  child.reply(0);
  await press;
  t.mock.timers.tick(600000);
  assert.equal(child.killed, false);
  child.reply(1, 'Hello');
  assert.equal(await final, 'Hello');
  t.mock.timers.tick(1001);
  assert.equal(child.killed, true);
  assert.equal(children.length, 1);
});

test('pressure protects a recording, releases idle speech and allows a fresh press', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { children, service } = setup();
  const press = service.run(model);
  children[0].reply(0);
  await press;
  service.pressure('warning');
  t.mock.timers.tick(120000);
  assert.equal(children[0].killed, false);
  const final = service.run(model, audio);
  children[0].reply(1, 'Hello');
  await final;
  service.pressure('critical');
  assert.equal(children[0].killed, true);
  service.pressure('normal');
  const next = service.run(model, audio);
  children[0].emit('exit', 0);
  children[1].reply(0, 'Again');
  assert.equal(await next, 'Again');
  t.mock.timers.tick(5 * 60000);
  assert.equal(children[1].killed, true);
});

test('a crashed worker rejects pending audio and can be restarted', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { children, service } = setup();
  const failed = service.run(model, audio);
  children[0].emit('exit', 1);
  await assert.rejects(failed, /stopped/);
  const next = service.run(model, audio);
  children[1].reply(0, 'Again');
  assert.equal(await next, 'Again');
  service.pressure('warning');
  assert.equal(children[1].killed, true);
});

for (const [gib, minutes] of [
  [8, 1],
  [16, 2],
  [24, 2],
  [128, 2]
]) {
  test(`${gib} GiB keeps a recording alive, then releases idle speech after ${minutes} min`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const makeRoom = t.mock.fn();
    const { children, service } = setup(gib, makeRoom);
    const press = service.run(model);
    assert.equal(service.deferIndexing(), true);
    const [child] = children;
    child.reply(0);
    await press;
    const preview = service.run(model, audio, { preview: true });
    child.reply(1, 'Partial');
    await preview;
    t.mock.timers.tick(120000);
    assert.equal(child.killed, false);
    assert.equal(service.deferIndexing(), true);
    const final = service.run(model, audio);
    assert.equal(service.deferIndexing(), true);
    child.reply(2, 'Done');
    assert.equal(await final, 'Done');
    assert.equal(service.deferIndexing(), false);
    assert.equal(makeRoom.mock.callCount(), gib <= 16 ? 3 : 0);
    t.mock.timers.tick(minutes * 60000 - 1);
    assert.equal(child.killed, false);
    t.mock.timers.tick(1);
    assert.equal(child.killed, true);
    assert.equal(children.length, 1);
  });
}

test('a large Mac keeps search ready until memory pressure and resumes after recovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const makeRoom = t.mock.fn();
  const { children, service } = setup(128, makeRoom);
  for (const level of ['normal', 'warning', 'critical', 'normal'] as const) {
    service.pressure(level);
    makeRoom.mock.resetCalls();
    const final = service.run(model, audio);
    const child = children.at(-1)!;
    child.reply(child.calls.length - 1, 'Done');
    await final;
    assert.equal(makeRoom.mock.callCount(), level === 'normal' ? 0 : 1);
  }
});

test('a delayed preview cannot restart a completed hold', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { children, service } = setup(24);
  const final = service.run(model, audio);
  children[0].reply(0, 'Done');
  await final;
  const late = service.run(model, audio, { preview: true });
  children[0].reply(1, 'Partial');
  await late;
  assert.equal(service.deferIndexing(), false);
});

test('a cancelled press cannot defer indexing indefinitely', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { children, service } = setup();
  const press = service.run(model);
  children[0].reply(0);
  await press;
  t.mock.timers.tick(125000);
  assert.equal(service.deferIndexing(), false);
  assert.equal(children[0].killed, true);
});
