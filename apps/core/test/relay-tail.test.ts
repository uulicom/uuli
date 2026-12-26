import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { Action, IO } from '@uuli/remote-protocol';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('relay-tail', { closeMemory: false });
const { relayTail } = await import('../src/lib/server/remote/relay-tail.ts');
const hidden = 'fictional-private@example.test';
const command = fileURLToPath(new URL('../../../scripts/relay-tail.command', import.meta.url));
const transport: IO = {
  async request(_, { method }) {
    if (method === 'DELETE') throw Error(hidden);
    return new Uint8Array(144);
  },
  async connect(_, __, handlers) {
    return {
      send(data) {
        handlers.message(data);
      },
      close() {
        handlers.closed();
      }
    };
  }
};

test(
  'the tail skips missing and regular files, and never follows a link',
  { skip: process.platform === 'win32' },
  async () => {
    const directory = join(root, 'disabled');
    mkdirSync(directory, { mode: 0o700 });
    const path = join(directory, 'relay-tail.pipe');
    const { io } = relayTail(transport, undefined, directory);
    const request = () => io.request('https://example.test', { method: 'GET' });
    await request();
    assert.equal(existsSync(path), false);
    writeFileSync(path, 'unchanged', { mode: 0o600 });
    await request();
    const links = join(root, 'links');
    mkdirSync(links, { mode: 0o700 });
    symlinkSync(path, join(links, 'relay-tail.pipe'));
    await relayTail(transport, undefined, links).io.request('https://example.test', {
      method: 'GET'
    });
    assert.equal(readFileSync(path, 'utf8'), 'unchanged');
  }
);

test(
  'Terminal receives both directions and local progress without contents or credentials',
  {
    skip: process.platform !== 'darwin',
    timeout: 8000
  },
  async (t) => {
    const directory = join(process.env.HOME!, 'Library/Logs/Uuli Dev/Diagnostics');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const pipe = join(directory, 'relay-tail.pipe');
    const tail = spawn('/bin/bash', [command]);
    t.after(() => {
      if (tail.exitCode === null) tail.kill();
    });
    let output = '';
    tail.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
    });
    async function until(text: string) {
      for (let i = 0; i < 150 && !output.includes(text) && tail.exitCode === null; i++)
        await wait(10);
      assert.ok(output.includes(text));
    }
    await until('Open Uuli Stage');
    assert.ok(lstatSync(pipe).isFIFO());
    assert.equal(lstatSync(pipe).mode & 0o777, 0o600);
    const { io, action } = relayTail(transport, async (_request, _files, progress) => {
      progress({ chatId: hidden, updates: [hidden] });
      progress({ chatId: hidden, done: true });
      return { chatId: hidden };
    });
    let received = '';
    const socket = await io.connect(
      'wss://example.test',
      { token: hidden },
      {
        message(data) {
          received = data;
        },
        closed() {}
      }
    );
    socket.send(hidden);
    assert.equal(received, hidden);
    const peer = { deviceId: hidden, identityPubKey: hidden, dhPubKey: hidden, label: hidden };
    const response = await action!({ type: 'chats.send', text: hidden }, [], () => {}, peer);
    assert.equal(response.chatId, hidden);
    await action!({ type: hidden } as unknown as Action, [], () => {}, peer);
    await io.request('/v1/blobs/' + hidden, { method: 'GET', token: hidden });
    await assert.rejects(io.request('/v1/blobs/' + hidden, { method: 'DELETE' }));
    socket.close();
    await until('Relay disconnected');
    assert.match(output, /→ +WebSocket sent +30 B/);
    assert.match(output, /← +WebSocket received +30 B/);
    assert.match(output, /Relay #1 +Phone +chats.send/);
    assert.match(output, /Progress update/);
    assert.match(output, /Turn finished/);
    assert.match(output, /Attachment response +144 B/);
    assert.match(output, /Attachment request failed/);
    assert.ok(!output.includes(hidden));
    const exit = once(tail, 'exit');
    tail.kill('SIGTERM');
    await exit;
    assert.equal(existsSync(pipe), false);
  }
);

test(
  'the action tail reads only phone summaries and advances without repeating rows',
  {
    skip: process.platform !== 'darwin',
    timeout: 8000
  },
  async (t) => {
    const directory = join(process.env.HOME!, 'Library/Logs/Uuli Dev/Diagnostics');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(directory, 'history.sqlite'));
    t.after(() => db.close());
    db.exec('CREATE TABLE history(seq INTEGER PRIMARY KEY, stamp INTEGER, body TEXT)');
    const insert = db.prepare('INSERT INTO history(stamp, body) VALUES(?,?)');
    function event(operation: string, name = 'phone.action') {
      insert.run(
        Date.now(),
        JSON.stringify({ event: name, data: { operation, outcome: 'ok', extra: hidden } })
      );
    }
    event('request', 'unrelated');
    event('chat');
    const tail = spawn('/bin/bash', [command, '--actions']);
    t.after(() => {
      if (tail.exitCode === null) tail.kill();
    });
    let output = '';
    tail.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
    });
    for (let i = 0; i < 100 && !output.includes('chat'); i++) await wait(20);
    assert.match(output, /chat +ok/);
    event(hidden);
    event('session');
    for (let i = 0; i < 125 && !output.includes('session'); i++) await wait(20);
    assert.match(output, /session +ok/);
    assert.equal(output.match(/ +ok\n/g)?.length, 2);
    assert.ok(!output.includes(hidden));
    assert.doesNotMatch(output, /request +ok/);
  }
);
