import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Agent, request } from 'node:https';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { PeerCertificate } from 'node:tls';
import {
  UploadInterrupted,
  RemoteClient,
  type IO,
  type Media,
  type RemoteOptions
} from '@uuli/remote-protocol';
import WebSocket from 'ws';
import { listenDirect, phonePort } from '../src/lib/server/remote/network.ts';
import { partOf, uploads } from '../src/lib/server/remote/uploads.ts';
import { dailyRelay, installedRelay } from '../src/lib/server/remote/lifetime.ts';
import { change, choice } from '../src/lib/server/remote/service.ts';

test('direct setup accepts only Tailscale or Off, with no offline delivery', () => {
  const choose = (mode: string, offlineDrops = false) =>
    choice.safeParse({ action: 'configure', mode, offlineDrops }).success;
  assert.ok(choose('direct'));
  assert.ok(choose('off'));
  assert.equal(choose('direct', true), false);
  for (const mode of ['relay', 'prefer-direct', 'lan']) assert.equal(choose(mode), false);
  assert.equal(choice.safeParse({ action: 'email', email: 'sample@example.test' }).success, false);
});

test('staging uses strict commands and refuses requests outside daily Dev', async () => {
  const stage = (command: unknown) => choice.safeParse({ action: 'staging', command }).success;
  assert.ok(stage({ action: 'configure', mode: 'relay', offlineDrops: false }));
  assert.ok(stage({ action: 'verify', email: 'sample@example.test', code: '012345' }));
  assert.equal(stage({ action: 'verify', email: 'sample@example.test', code: '12345' }), false);
  assert.equal(stage({ action: 'configure', mode: 'relay', offlineDrops: true }), false);
  assert.equal(stage({ action: 'configure', mode: 'direct', offlineDrops: false }), false);
  assert.equal(
    stage({ action: 'email', email: 'sample@example.test', authUrl: 'https://example.test' }),
    false
  );
  await assert.rejects(change({ action: 'staging', command: { action: 'status' } }));
});

test('only an installed desktop gets the production relay and ignores endpoint overrides', async () => {
  const env = {
    UULI_APP: '1',
    UULI_RESOURCES: '/example',
    UULI_AUTH_URL: 'https://auth-staging.uuli.com',
    UULI_RELAY_URL: 'wss://relay-staging.uuli.com'
  };
  for (const os of ['darwin', 'win32', 'linux'] as const) {
    assert.deepEqual(installedRelay(env, os, true), {
      action: 'relay',
      profile: 'phone-link-relay',
      options: { authUrl: 'https://auth.uuli.com', relayUrl: 'wss://relay.uuli.com' }
    });
    assert.equal(installedRelay(env, os, false), undefined);
    for (const override of [
      { UULI_APP: '0' },
      { UULI_RESOURCES: '' },
      { UULI_SANDBOX: '1' },
      { UULI_SCAN_HOME: '/tmp' },
      { VITE_UULI_DESKTOP_DEV: 'daily' },
      { VITE_UULI_DESKTOP_DEV: 'fresh' }
    ])
      assert.equal(installedRelay({ ...env, ...override }, os, true), undefined);
  }
  const relay = (command: unknown) => choice.safeParse({ action: 'relay', command }).success;
  assert.ok(relay({ action: 'email', email: 'sample@example.test' }));
  assert.ok(relay({ action: 'configure', mode: 'relay', offlineDrops: false }));
  assert.equal(relay({ action: 'configure', mode: 'direct', offlineDrops: false }), false);
  assert.equal(relay({ action: 'configure', mode: 'relay', offlineDrops: true }), false);
  assert.equal(relay({ action: 'status', relayUrl: 'wss://example.test' }), false);
  await assert.rejects(change({ action: 'relay', command: { action: 'status' } }));
});

test('Daily Dev and installed Uuli use separate direct endpoints', () => {
  assert.equal(phonePort(true), 4615);
  assert.equal(phonePort(false), 4614);
});

test(
  'direct pairing, pinned HTTPS upload, revoke and Private Mode stay on loopback',
  { timeout: process.env.UULI_SLOW_UPLOAD_TEST ? 140000 : 20000 },
  async (t) => {
    let saved: string | null = null;
    let active = true;
    const events: string[] = [];
    const secrets = {
      load: async () => saved,
      save: async (value: string) => {
        saved = value;
      }
    };
    const record: NonNullable<RemoteOptions['record']> = async (event, _n, via, send) => {
      assert.equal(via, 'direct');
      assert.ok(active);
      events.push(event);
      return send();
    };
    let mac: RemoteClient;
    const listener = await listenDirect({
      ...secrets,
      record,
      active: () => active,
      accept: (socket) => mac.accept(socket)
    });
    t.after(() => listener.close());
    const { url, pin } = listener.direct;
    assert.equal(new URL(url).hostname, '127.0.0.1');
    const ca = JSON.parse(saved!).cert;
    const tls = {
      ca,
      checkServerIdentity(_host: string, cert: PeerCertificate) {
        if (createHash('sha256').update(cert.raw).digest('base64url') !== pin)
          return Error('Unexpected certificate');
      }
    };
    const wire: string[] = [];
    const offsets: number[] = [];
    let connection: WebSocket;
    let interrupt = false;
    let lostReceipt = false;
    const io: IO = {
      connect(endpoint, options, handlers) {
        assert.equal(endpoint, url.replace('https:', 'wss:') + '/v1/socket');
        assert.equal(options.pin, pin);
        assert.ok(!options.token);
        return new Promise((resolve, reject) => {
          const ws = (connection = new WebSocket(endpoint, { agent: new Agent(tls) }));
          ws.on('error', reject);
          ws.on('close', handlers.closed);
          ws.on('message', (m) => {
            wire.push(m.toString());
            handlers.message(m.toString());
          });
          ws.once('open', () =>
            resolve({
              send(raw) {
                wire.push(raw);
                ws.send(raw);
              },
              close() {
                ws.terminate();
              }
            })
          );
        });
      },
      async request(endpoint, options) {
        const { part } = options;
        const n = options.body!.length;
        if (part) {
          offsets.push(part.offset);
          if (interrupt && part.offset === 49152) {
            interrupt = false;
            connection.terminate();
            await wait(80);
            throw Error('Link dropped');
          }
        }
        assert.equal(options.pin, pin);
        assert.equal(endpoint, url + '/api/remote/blobs');
        return new Promise((resolve, reject) => {
          const req = request(
            endpoint,
            {
              ...tls,
              method: options.method,
              headers: {
                ...(part
                  ? {
                      'Content-Range':
                        'bytes ' + part.offset + '-' + (part.offset + n - 1) + '/' + part.total,
                      'X-Uuli-Upload': part.id
                    }
                  : {}),
                authorization: 'Bearer ' + options.token,
                'content-type': 'application/octet-stream',
                'content-length': options.body!.length
              }
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (c) => chunks.push(c));
              res.on('end', () => {
                if (lostReceipt && part?.offset === 98304) {
                  lostReceipt = false;
                  reject(Error('Receipt lost'));
                } else if (res.statusCode === 200) resolve(Buffer.concat(chunks));
                else reject(Error('Denied'));
              });
            }
          );
          req.on('error', reject);
          if (part && process.env.UULI_SLOW_UPLOAD_TEST && n > 100) {
            const payload = options.body!;
            let position = 0;
            const interval = setInterval(() => {
              req.write(payload.subarray(position, position + 8192));
              position += 8192;
              if (position >= n) {
                clearInterval(interval);
                req.end();
              }
            }, 1000);
            req.once('close', () => clearInterval(interval));
          } else req.end(options.body);
        });
      }
    };
    function options(kind: 'mobile' | 'desktop'): RemoteOptions {
      return {
        kind,
        io,
        label: kind,
        mode: 'direct',
        load: async () => null,
        save: async () => {},
        changed() {}
      };
    }
    const received: string[] = [];
    const media: Media[] = [];
    mac = new RemoteClient({
      ...options('desktop'),
      record,
      direct: listener.direct,
      active: () => active,
      action: async (action, files) => {
        received.push(action.type);
        media.push(...files);
        return { chatId: 'river' };
      }
    });
    const phone = new RemoteClient(options('mobile'));
    t.after(() => {
      phone.stop();
      mac.stop();
    });
    await mac.start();
    await phone.start();
    await assert.rejects(phone.requestEmail('device@example.test'));
    await assert.rejects(
      io.request(url + '/api/remote/blobs', { pin, method: 'POST', body: new Uint8Array(80) })
    );
    await phone.pair(mac.offer());
    for (let i = 0; i < 100 && !mac.status().pending; i++) await wait(20);
    assert.match(mac.status().pending?.code ?? '', /^\d{6}$/);
    assert.equal(mac.status().pending?.code, phone.status().pending?.code);
    const id = mac.status().deviceId;
    await assert.rejects(phone.send(id, { type: 'tasks.list' }));
    await mac.confirm(phone.status().deviceId);
    for (let i = 0; i < 100 && !phone.status().peers[0]?.connected; i++) await wait(20);
    assert.equal(phone.status().peers[0]?.transport, 'direct');
    const token = 'ab'.repeat(32);
    await phone.send(id, {
      type: 'alerts.set',
      mode: 'grouped',
      previewKey: 'cd'.repeat(32),
      sandboxToken: token
    });
    await phone.send(id, { type: 'alerts.test' });
    await phone.send(id, { type: 'alerts.activity', token });
    await phone.send(id, { type: 'alerts.seen', item: crypto.randomUUID() });
    await phone.send(id, { type: 'alerts.open', handle: crypto.randomUUID() });
    assert.deepEqual(received, [
      'alerts.set',
      'alerts.test',
      'alerts.activity',
      'alerts.seen',
      'alerts.open'
    ]);
    assert.ok(!wire.some((m) => m.includes(token) || m.includes('cd'.repeat(32))));
    await phone.send(id, { type: 'folders.create', name: 'Autumn parade' });
    assert.equal(received.at(-1), 'folders.create');
    assert.ok(!wire.some((m) => m.includes('Autumn parade')));
    const file = {
      filename: 'parade.txt',
      mimeType: 'text/plain',
      bytes: new TextEncoder().encode('Blue finch')
    };
    const result = await phone.send(id, { type: 'chats.send', text: 'Read the schedule' }, [file]);
    assert.equal(result.chatId, 'river');
    assert.deepEqual(media, [file]);
    assert.ok(!wire.some((m) => m.includes('parade.txt') || m.includes('Read the schedule')));
    assert.ok(events.includes('blob'));
    assert.ok(events.includes('session'));
    offsets.length = 0;
    const photo = {
      filename: 'stage.jpg',
      mimeType: 'image/jpeg',
      bytes: new Uint8Array(49152 * 11 + 7).fill(37)
    };
    const message = { type: 'chats.send' as const, text: 'Describe the stage' };
    const progress: number[] = [];
    const update = (received: number, total: number) => {
      assert.equal(total, photo.bytes.length + 16);
      progress.push(received);
    };
    interrupt = true;
    await assert.rejects(phone.send(id, message, [photo], update), UploadInterrupted);
    assert.equal(media.length, 1);
    assert.equal(progress.at(-1), 49152);
    for (let i = 0; i < 200 && !phone.status().peers[0]?.connected; i++) await wait(25);
    assert.ok(phone.status().peers[0].connected);
    lostReceipt = true;
    const retry = await phone.send(id, message, [photo], update);
    assert.equal(retry.chatId, 'river');
    assert.deepEqual(media, [file, photo]);
    assert.equal(offsets.filter((o) => o === 0).length, 1);
    assert.equal(offsets.filter((o) => o === 98304).length, 2);
    assert.equal(progress.at(-1), photo.bytes.length + 16);
    assert.equal(progress.filter((n) => n === 147456).length, 1);
    await mac.revoke(phone.status().deviceId);
    assert.deepEqual(mac.status().peers, []);
    active = false;
    mac.stop();
    await assert.rejects(phone.send(id, { type: 'tasks.list' }));
  }
);
test('partial uploads require the same verified phone, an exact range and a live receipt', () => {
  const store = uploads(),
    id = crypto.randomUUID();
  const peer = { deviceId: 'stage', identityPubKey: 'one', dhPubKey: 'two', label: 'Phone' };
  const other = { ...peer, identityPubKey: 'different' };
  const headers = { 'x-uuli-upload': id, 'content-range': 'bytes 0-49151/49153' };
  const part = partOf(headers, 49152)!;
  assert.deepEqual(part, { id, offset: 0, total: 49153 });
  assert.equal(partOf(headers, 49151), undefined);
  assert.equal(partOf({ ...headers, 'content-range': 'bytes 0-49151/80000000' }, 49152), undefined);
  assert.equal(partOf({ ...headers, 'content-range': 'bytes 1-49152/49153' }, 49152), undefined);
  const bytes = Buffer.alloc(49152, 7);
  const last = { ...part, offset: 49152 };
  assert.equal(store.put(peer, part, bytes), 49152);
  assert.equal(store.take(peer, id), undefined);
  assert.equal(store.put(peer, part, bytes), 49152);
  assert.throws(() => store.put(peer, part, Buffer.alloc(49152, 8)));
  assert.equal(store.put(other, last, Buffer.from([1])), 0);
  assert.equal(store.put(peer, last, Buffer.from([1])), 49153);
  assert.equal(store.take(other, id), undefined);
  assert.deepEqual(store.take(peer, id), Buffer.concat([bytes, Buffer.from([1])]));
  assert.equal(store.take(peer, id), undefined);
  store.put(peer, part, bytes);
  store.sweep(Date.now() + 901000);
  assert.equal(store.put(peer, last, Buffer.from([1])), 0);
  store.put(peer, part, bytes);
  store.forget(peer);
  assert.equal(store.put(peer, last, Buffer.from([1])), 0);
});

test('guest staging is confined to daily desktop profiles', () => {
  const env = {
    VITE_UULI_DESKTOP_DEV: 'daily',
    UULI_APP: '1',
    UULI_HOME: 'fixture',
    UULI_RESOURCES: 'fixture'
  };
  for (const os of ['win32', 'linux'] as const) {
    assert.equal(dailyRelay(env, os, true), true);
    assert.equal(dailyRelay(env, os, false), false);
    for (const change of [
      { UULI_SCAN_HOME: 'fixture' },
      { UULI_APP: '' },
      { VITE_UULI_DESKTOP_DEV: 'fresh' },
      { UULI_HOME: '' },
      { UULI_RESOURCES: '' }
    ])
      assert.equal(dailyRelay({ ...env, ...change }, os, true), false);
  }
});
