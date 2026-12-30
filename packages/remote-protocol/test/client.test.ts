import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { RemoteClient, SignInRequired, type RemoteOptions } from '../index.ts';
import {
  b64,
  invitationBox,
  generate,
  identity,
  readFrame,
  sign,
  unbox,
  type Signed
} from '../crypto.ts';
import { initiate, scan } from '../handshake.ts';

const direct = { url: 'https://desktop.test.ts.net:4614', pin: b64(new Uint8Array(32)) };
const vault = () => {
  let saved: string | null = null;
  return {
    load: async () => saved,
    save: async (value: string) => {
      saved = value;
    }
  };
};
function options(kind: 'mobile' | 'desktop'): RemoteOptions {
  return {
    ...vault(),
    kind,
    label: kind,
    direct: kind === 'desktop' ? direct : undefined,
    mode: 'direct',
    changed() {},
    io: {
      request: async () => assert.fail('unexpected HTTP'),
      connect: async () => assert.fail('unexpected socket')
    }
  };
}
async function until(fn: () => boolean) {
  for (let i = 0; i < 80 && !fn(); i++) await wait(5);
  assert.ok(fn());
}
test('email codes use the account service without persisting the address or code', async (t) => {
  const config = options('mobile');
  const email = 'garden@example.test';
  const code = '012345';
  const paths: string[] = [];
  config.mode = 'relay';
  config.io.request = async (url, init) => {
    paths.push(url);
    const data = JSON.parse(new TextDecoder().decode(init.body));
    if (url.endsWith('/challenge'))
      return new TextEncoder().encode(JSON.stringify({ challenge: b64(new Uint8Array(32)) }));
    assert.equal(data.email, email);
    if (url.endsWith('/email')) return new TextEncoder().encode('{"sent":true}');
    assert.equal(data.code, code);
    assert.equal(data.kind, 'mobile');
    throw Error('Simulated rejection');
  };
  const phone = new RemoteClient(config);
  t.after(() => phone.stop());
  await phone.start();
  await phone.requestEmail(email);
  await assert.rejects(phone.signIn(email, 'invalid'));
  await assert.rejects(phone.devLogin(email));
  await assert.rejects(phone.signIn(email, code), /Simulated rejection/);
  assert.deepEqual(paths, [
    'https://auth.uuli.com/v1/auth/email',
    'https://auth.uuli.com/v1/auth/challenge',
    'https://auth.uuli.com/v1/auth/verify'
  ]);
  const saved = await config.load();
  assert.ok(saved && !saved.includes(email) && !saved.includes(code));
});

test('even inside a valid channel, the desktop rejects repeated nonces and wrong signatures', async (t) => {
  const actions: string[] = [],
    outgoing: string[] = [];
  const client = new RemoteClient({
    ...options('desktop'),
    action: async (a) => {
      actions.push(a.type);
      return {};
    }
  });
  t.after(() => client.stop());
  await client.start();
  const invite = scan(client.offer());
  const key = generate(),
    me = identity(key, crypto.randomUUID(), 'Phone');
  const start = initiate(key, me, invite.peer, invite.nonce, true);
  const io = client.accept({ send: (message) => outgoing.push(message), close() {} });
  io.message(
    JSON.stringify(
      invitationBox(me.deviceId, invite.peer.deviceId, invite.nonce, {
        type: 'hello',
        signed: start.hello
      })
    )
  );
  await until(() => !!outgoing.length);
  const response = unbox<{ signed: Signed }>(key, readFrame(outgoing.shift()!));
  const { channel } = start.finish(response.signed);
  const send = (packet: unknown) => io.message(JSON.stringify(channel.encrypt(packet)));
  send({ type: 'proof', reveal: start.reveal });
  assert.ok(client.status().pending);
  await client.confirm(me.deviceId);
  const issuedAt = Date.now();
  const request = {
    channel: channel.id,
    from: me.deviceId,
    to: invite.peer.deviceId,
    nonce: crypto.randomUUID(),
    issuedAt,
    expiresAt: issuedAt + 10000,
    attachments: [],
    action: { type: 'permits.decide', approvalId: 'abc', chatId: 'chat', decision: 'allow' }
  };
  send({ type: 'request', signed: sign(generate(), 'action', request) });
  send({ type: 'request', signed: sign(key, 'action', { ...request, expiresAt: issuedAt }) });
  assert.deepEqual(actions, []);
  const signed = sign(key, 'action', request);
  send({ type: 'request', signed });
  send({ type: 'request', signed });
  assert.deepEqual(actions, ['permits.decide']);
  client.stop();
  send({
    type: 'request',
    signed: sign(key, 'action', { ...request, nonce: crypto.randomUUID() })
  });
  assert.deepEqual(actions, ['permits.decide']);
});
test('direct-only never falls back, including on network errors and failed sign-in', async (t) => {
  const mac = new RemoteClient(options('desktop'));
  const attempts: string[] = [];
  const phone = new RemoteClient({
    ...options('mobile'),
    io: {
      async connect(url) {
        attempts.push(url);
        throw Error('Offline');
      },
      async request(url) {
        attempts.push(url);
        throw Error('Unexpected HTTP');
      }
    }
  });
  t.after(() => {
    mac.stop();
    phone.stop();
  });
  await mac.start();
  await phone.start();
  await assert.rejects(phone.pair(mac.offer()));
  await assert.rejects(phone.requestEmail('test@example.test'));
  await assert.rejects(phone.desktops());
  assert.deepEqual(attempts, ['wss://desktop.test.ts.net:4614/v1/socket']);
});
test('prefer-direct uses a pinned link first and falls back without forwarding credentials', async (t) => {
  const mac = new RemoteClient(options('desktop'));
  await mac.start();
  const invite = scan(mac.offer());
  const keys = generate(),
    id = crypto.randomUUID();
  const stored = {
    keys,
    id,
    peers: [{ ...identity(generate(), invite.peer.deviceId, 'Desktop'), direct }],
    receipts: {},
    credentials: {
      kind: 'mobile',
      deviceId: id,
      userId: crypto.randomUUID(),
      expiresAt: Date.now() + 60000,
      accessToken: 'fixture'
    }
  };
  const attempts: string[] = [];

  const phone = new RemoteClient({
    ...options('mobile'),
    mode: 'prefer-direct',
    load: async () => JSON.stringify(stored),
    io: {
      async connect(url, { pin, token }) {
        attempts.push(url);
        if (pin) {
          assert.ok(!token);
          assert.equal(pin, direct.pin);
          throw Error('Unavailable');
        }
        assert.equal(token, 'fixture');
        return { send() {}, close() {} };
      },
      async request() {
        return assert.fail();
      }
    }
  });
  t.after(() => {
    mac.stop();
    phone.stop();
  });
  await phone.start();
  assert.equal(phone.status().relayOnline, true);
  assert.deepEqual(attempts, [
    'wss://desktop.test.ts.net:4614/v1/socket',
    'wss://relay.uuli.com/v1/socket'
  ]);
  assert.equal(phone.status().peers[0].connected, false);
});

test('a refresh interrupted by a network change retries, a rejected refresh needs sign-in', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const rejected of [false, true]) {
    const id = crypto.randomUUID(),
      userId = crypto.randomUUID();
    let requests = 0;
    const credentials = {
      userId,
      deviceId: id,
      kind: 'mobile',
      accessToken: 'expired',
      refreshToken: 'original',
      expiresAt: Date.now() - 1000
    };
    const state = { id, keys: generate(), credentials, peers: [], receipts: {} };
    const phone = new RemoteClient({
      ...options('mobile'),
      mode: 'relay',
      load: async () => JSON.stringify(state),
      io: {
        async request(url) {
          assert.equal(url, 'https://auth.uuli.com/v1/auth/refresh');
          requests++;
          if (rejected) throw new SignInRequired();
          if (requests === 1) throw Error('Wi-Fi disconnected');
          return new TextEncoder().encode(
            JSON.stringify({
              ...credentials,
              accessToken: 'new',
              refreshToken: 'next',
              expiresAt: Date.now() + 60_000
            })
          );
        },
        async connect(_, { token }) {
          assert.equal(token, 'new');
          return { send() {}, close() {} };
        }
      }
    });
    t.after(() => phone.stop());
    await phone.start();
    assert.equal(phone.status().signedIn, !rejected);
    assert.equal(phone.status().relayOnline, false);
    t.mock.timers.tick(1000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(requests, rejected ? 1 : 2);
    assert.equal(phone.status().relayOnline, !rejected);
    phone.stop();
  }
});

test('short relay opens back off until a stable connection', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  t.mock.method(Math, 'random', () => 0.5);
  const opts = options('desktop');
  opts.mode = 'relay';
  await opts.save(
    JSON.stringify({
      id: crypto.randomUUID(),
      keys: generate(),
      peers: [],
      receipts: {},
      credentials: { accessToken: 'fixture', expiresAt: Date.now() + 600000 }
    })
  );
  let close = () => {},
    opens = 0;
  opts.io.connect = async (_url, _options, handlers) => {
    opens++;
    close = () => handlers.closed();
    return { send() {}, close() {} };
  };
  const client = new RemoteClient(opts);
  t.after(() => client.stop());
  await client.start();
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  for (const [i, delay] of [750, 1500, 3000, 6000, 12000, 750].entries()) {
    assert.equal(opens, i + 1);
    t.mock.timers.tick(i === 5 ? 16000 : 100);
    close();
    t.mock.timers.tick(delay - 1);
    await flush();
    assert.equal(opens, i + 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(opens, i + 2);
  }
});

test('revoking while off removes trust first and retries relay cleanup after reconnection', async (t) => {
  const id = crypto.randomUUID(),
    deviceId = crypto.randomUUID();
  const peer = identity(generate(), deviceId, 'Phone');
  let state = JSON.stringify({
    id,
    keys: generate(),
    peers: [peer],
    receipts: {},
    credentials: { accessToken: 'fixture', expiresAt: Date.now() + 60_000 }
  });
  const opts: RemoteOptions = {
    ...options('desktop'),
    mode: 'off',
    load: async () => state,
    save: async (value) => {
      state = value;
    }
  };
  const local = new RemoteClient(opts);
  await local.start();
  await local.revoke(deviceId);
  local.stop();
  assert.deepEqual(JSON.parse(state).peers, []);
  assert.deepEqual(JSON.parse(state).pendingRevocations, [deviceId]);
  let attempts = 0;
  const live = new RemoteClient({
    ...opts,
    mode: 'relay',
    io: {
      async connect() {
        return { send() {}, close() {} };
      },
      async request(url, { method }) {
        if (method === 'DELETE') {
          assert.equal(url, 'https://relay.uuli.com/v1/devices/' + deviceId);
          if (++attempts === 1) throw Error('Temporarily offline');
        }
        return new TextEncoder().encode(JSON.stringify({ devices: [peer] }));
      }
    }
  });
  t.after(() => live.stop());
  await live.start();
  await until(() => attempts === 1);
  assert.deepEqual(live.status().peers, []);
  await live.revoke(deviceId);
  assert.equal(attempts, 2);
  assert.deepEqual(JSON.parse(state).pendingRevocations, []);
});

test('startup revocation persists locally even if relay is unavailable', async (t) => {
  const config = options('desktop');
  config.mode = 'relay';
  const deviceId = crypto.randomUUID();
  const peer = identity(generate(), deviceId, 'Phone');
  await config.save(
    JSON.stringify({
      id: crypto.randomUUID(),
      keys: generate(),
      peers: [peer],
      receipts: {},
      credentials: { accessToken: 'fixture', expiresAt: Date.now() + 600000 }
    })
  );
  config.io.connect = async () => {
    throw Error('offline');
  };
  config.io.request = async () => {
    throw Error('offline');
  };
  const client = new RemoteClient(config);
  t.after(() => client.stop());
  await client.start();
  await client.revoke(deviceId, { allowPending: true });
  const state = JSON.parse((await config.load())!);
  assert.deepEqual(state.peers, []);
  assert.deepEqual(state.pendingRevocations, [deviceId]);
});

test('renewal rotates the token without replacing the socket or rewriting offline preferences', async (t) => {
  const now = 1900000000000;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  for (const kind of ['mobile', 'desktop'] as const) {
    const id = crypto.randomUUID(),
      socketId = crypto.randomUUID();
    const credentials = {
      kind,
      deviceId: id,
      userId: crypto.randomUUID(),
      accessToken: 'initial',
      refreshToken: 'first',
      expiresAt: Date.now() + 900_000
    };
    const state = { id, keys: generate(), credentials, peers: [], receipts: {} };
    const calls: string[] = [];
    let opens = 0,
      closes = 0;
    const client = new RemoteClient({
      ...options(kind),
      mode: 'relay',
      load: async () => JSON.stringify(state),
      io: {
        async connect(_, { token }, handlers) {
          opens++;
          assert.equal(token, 'initial');
          handlers.message(
            JSON.stringify({
              type: 'lease',
              socketId,
              expiresAt: credentials.expiresAt,
              offline: false
            })
          );
          return {
            send() {
              assert.fail('no credentials over the socket');
            },
            close() {
              closes++;
            }
          };
        },
        async request(url, { token, body }) {
          const endpoint = new URL(url).pathname;
          calls.push(endpoint);
          const encode = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
          const expiresAt = Date.now() + 900_000;
          if (endpoint === '/v1/auth/refresh') {
            assert.equal(token, undefined);
            return encode({ ...credentials, accessToken: 'new', refreshToken: 'next', expiresAt });
          }
          assert.equal(endpoint, '/v1/renew');
          assert.equal(token, 'new');
          assert.deepEqual(JSON.parse(new TextDecoder().decode(body)), { socketId });
          return encode({ expiresAt, offline: false });
        }
      }
    });
    await client.start();
    for (let i = 1; i <= 2; i++) {
      t.mock.timers.tick(875_000);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(calls.length, i * 2);
      assert.deepEqual(calls.slice(-2), ['/v1/auth/refresh', '/v1/renew']);
      assert.equal(opens, 1);
      assert.equal(closes, 0);
      assert.equal(client.status().relayOnline, true);
    }
    client.stop();
    t.mock.timers.tick(900_000);
    assert.equal(calls.length, 4);
    assert.equal(closes, 1);
  }
});

test('legacy relays and unconfirmed offline preferences reconcile once without extending a stale lease', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1900000000000 });
  for (const legacy of [true, false]) {
    const id = crypto.randomUUID();
    const credentials = {
      kind: 'desktop',
      deviceId: id,
      userId: crypto.randomUUID(),
      accessToken: 'first',
      refreshToken: 'original',
      expiresAt: Date.now() + 900_000
    };
    const state = { id, keys: generate(), credentials, peers: [], receipts: {} };
    const paths: string[] = [];
    const client = new RemoteClient({
      ...options('desktop'),
      mode: 'relay',
      load: async () => JSON.stringify(state),
      io: {
        async connect(_, __, handlers) {
          if (!legacy)
            handlers.message(
              JSON.stringify({
                type: 'lease',
                socketId: crypto.randomUUID(),
                expiresAt: credentials.expiresAt
              })
            );
          return { send() {}, close() {} };
        },
        async request(url, init) {
          paths.push(new URL(url).pathname);
          if (url.endsWith('/refresh')) throw new SignInRequired();
          assert.deepEqual(JSON.parse(new TextDecoder().decode(init.body)), { enabled: false });
          return new TextEncoder().encode('{"ok":true}');
        }
      }
    });
    await client.start();
    t.mock.timers.tick(500);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(paths, ['/v1/offline']);
    t.mock.timers.tick(900_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(client.status().signedIn, legacy);
    assert.equal(client.status().relayOnline, legacy);
    assert.equal(paths.length, legacy ? 1 : 2);
    client.stop();
  }
});

test('ten phones block a new offer but not a reconnect, and unlink frees one slot', async (t) => {
  const stored = {
    keys: generate(),
    id: crypto.randomUUID(),
    receipts: {},
    peers: Array.from({ length: 9 }, () => identity(generate(), crypto.randomUUID(), 'Phone'))
  };
  const desktop = new RemoteClient({
    ...options('desktop'),
    load: async () => JSON.stringify(stored)
  });
  const config = options('mobile');
  config.io.connect = async (_url, _opts, handlers) => {
    const socket = desktop.accept({
      send: (data) => handlers.message(data),
      close() {},
      blobToken: b64(new Uint8Array(32))
    });
    return { send: (data) => socket.message(data), close() {} };
  };
  let phone = new RemoteClient(config);
  t.after(() => {
    phone.stop();
    desktop.stop();
  });
  await desktop.start();
  await phone.start();
  assert.equal(desktop.pairingFull, false);
  await phone.pair(desktop.offer());
  await until(() => !!desktop.status().pending);
  assert.equal(desktop.status().pending!.code, phone.status().pending!.code);
  await desktop.confirm(phone.status().deviceId);
  await until(() => !!phone.status().peers[0]?.connected);
  assert.equal(desktop.status().peers.length, 10);
  assert.equal(desktop.pairingFull, true);
  assert.throws(() => desktop.offer());
  phone.stop();
  phone = new RemoteClient(config);
  await phone.start();
  await until(() => !!phone.status().peers[0]?.connected);
  assert.equal(desktop.status().pending, undefined);
  await desktop.revoke(stored.peers[0].deviceId);
  assert.equal(desktop.pairingFull, false);
  assert.ok(desktop.offer());
});

test('an older identity requires fresh pairing once and cannot resume with legacy credentials', async (t) => {
  const config = options('mobile');
  const id = crypto.randomUUID();
  const { signingKey, dhKey } = generate();
  await config.save(
    JSON.stringify({
      id,
      keys: { signingKey, dhKey },
      peers: [{ deviceId: crypto.randomUUID() }],
      credentials: { accessToken: 'fixture' }
    })
  );
  const first = new RemoteClient(config);
  await first.start();
  const fresh = first.status();
  assert.notEqual(fresh.deviceId, id);
  assert.equal(fresh.signedIn, false);
  assert.deepEqual(fresh.peers, []);
  first.stop();
  const second = new RemoteClient(config);
  t.after(() => second.stop());
  await second.start();
  assert.equal(second.status().deviceId, fresh.deviceId);
});

test('a failed reconnect save keeps the paired desktop and previous offline key', async (t) => {
  const opts = options('mobile');
  const client = new RemoteClient(opts);
  t.after(() => client.stop());
  await client.start();
  const id = crypto.randomUUID();
  const old = { ...identity(generate(), id, 'Garden'), direct };
  const state = client['state'];
  state.peers = [old];
  state.etsiOfflineKeys = { [id]: 'previous' };
  let fail = true;
  opts.save = async () => {
    if (fail) throw Error('vault locked');
  };
  const next = { ...old, direct: { ...direct, url: 'https://second.test.ts.net:4614' } };
  function reconnect() {
    const trial = {
      peer: next,
      offlineKey: 'next',
      link: { closed: false },
      channel: { close() {} },
      expiresAt: Date.now() + 5000
    } as unknown as Parameters<RemoteClient['establish']>[0];
    client['trials'].set(id, trial);
    return client['establish'](trial);
  }
  await assert.rejects(reconnect(), /vault locked/);
  assert.equal(client.status().peers[0]?.direct?.url, direct.url);
  assert.equal(state.etsiOfflineKeys[id], 'previous');
  fail = false;
  await reconnect();
  assert.equal(client.status().peers[0]?.direct?.url, next.direct.url);
  assert.equal(state.etsiOfflineKeys[id], 'next');
});
