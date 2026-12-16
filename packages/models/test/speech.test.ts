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

function setup() {
  const children: Recognizer[] = [];
  const service = speechService(
    () => {
      const child = new Recognizer();
      children.push(child);
      return child as unknown as ChildProcess;
    },
    8 * 2 ** 30
  );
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
