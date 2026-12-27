import { test } from 'node:test';
import assert from 'node:assert/strict';
import { devPush } from '../src/lib/server/remote/dev-push.ts';

for (const mode of ['direct', 'relay'] as const) {
  test(mode + ' sandbox push is opt-in, revocable, and uses opaque routes', async () => {
    const peer = {
      deviceId: crypto.randomUUID(),
      label: 'Test',
      identityPubKey: 'fixture',
      dhPubKey: 'fixture'
    };
    const id = peer.deviceId;
    let trusted = true;
    const peers = () => (trusted ? [peer] : []);
    const sent: Record<string, unknown>[] = [];
    let relay = 0;
    const sender = devPush(
      peers,
      async (body, valid) => {
        assert.ok(valid());
        sent.push(JSON.parse(Buffer.from(body).toString()));
      },
      mode === 'relay'
        ? {
            peers,
            send: async () => {
              relay++;
            }
          }
        : undefined
    );
    const route = { handle: crypto.randomUUID(), group: crypto.randomUUID(), quiet: false };
    await sender.send(id, 'reply', route);
    assert.equal(sent.length, 0);
    assert.equal(relay, mode === 'relay' ? 1 : 0);
    const token = 'aa'.repeat(32),
      activity = 'bb'.repeat(64);
    sender.sandbox!.register(id, token);
    sender.sandbox!.track(id, activity);
    await sender.send(id, 'approval', route);
    await sender.sandbox!.update(id, 1);
    await sender.sandbox!.update(id, 0);
    await sender.send(id, 'reply', route);
    await sender.sandbox!.update(id, null);
    assert.deepEqual(sent, [
      { kind: 'approval', ...route, token },
      { kind: 'update', approvals: 1, token: activity },
      { kind: 'update', approvals: 0, token: activity },
      { kind: 'reply', ...route, token },
      { kind: 'end', approvals: 0, token: activity }
    ]);
    trusted = false;
    await assert.rejects(sender.send(id, 'reply', route));
    sender.sandbox!.register(id);
    assert.throws(() => sender.sandbox!.track(id, activity));
    assert.equal(sent.length, 5);
    assert.equal(relay, mode === 'relay' ? 1 : 0);
  });
}

test('a test alert is limited to the opted-in peer and rate limited', async () => {
  const peer = {
    deviceId: crypto.randomUUID(),
    label: 'Test',
    identityPubKey: 'fixture',
    dhPubKey: 'fixture'
  };
  let calls = 0;
  const sandbox = devPush(
    () => [peer],
    async (body) => {
      calls++;
      assert.deepEqual(JSON.parse(Buffer.from(body).toString()), {
        kind: 'test',
        token: 'ab'.repeat(32)
      });
    }
  ).sandbox!;
  await assert.rejects(sandbox.test(peer.deviceId));
  sandbox.register(peer.deviceId, 'ab'.repeat(32));
  await sandbox.test(peer.deviceId);
  await assert.rejects(sandbox.test(peer.deviceId));
  assert.equal(calls, 1);
});

for (const path of ['direct', 'relay']) {
  test(path + ' restores only a matching pairing and traces no private values', async () => {
    const id = crypto.randomUUID(),
      token = 'ab'.repeat(32);
    const peer = {
      deviceId: id,
      label: 'SecretLabel',
      identityPubKey: 'KeyOne',
      dhPubKey: 'KeyTwo'
    };
    let saved: string | null = null;
    const lines: string[] = [];
    const store = {
      read: async () => saved,
      write: async (_id: string, v?: string) => {
        saved = v ?? null;
      }
    };
    const route = { handle: crypto.randomUUID(), group: crypto.randomUUID(), quiet: false };
    let sent = 0;
    const start = () =>
      devPush(
        () => [peer],
        async (body, valid) => {
          assert.ok(valid());
          assert.equal(JSON.parse(Buffer.from(body).toString()).token, token);
          sent++;
        },
        path === 'relay'
          ? {
              peers: () => [peer],
              send: async () => {
                throw Error('unexpected fallback');
              }
            }
          : undefined,
        store,
        (_, line) => lines.push(line)
      );
    await start().sandbox!.register(id, token);
    const resumed = start();
    await resumed.send(id, 'reply', route);
    assert.equal(sent, 1);
    assert.ok(lines.includes('registration restored'));
    assert.ok(lines.includes('reply accepted by APNs'));
    for (const value of [id, token, peer.label, peer.identityPubKey, route.handle, route.group])
      assert.ok(!lines.join('').includes(value));
    peer.identityPubKey = 'replacement';
    await assert.rejects(start().send(id, 'approval', route));
    await resumed.sandbox!.register(id);
    assert.equal(saved, null);
    await assert.rejects(start().send(id, 'reply', route));
    assert.equal(sent, 1);
  });
}

test('an expired sandbox address is removed, and rejection logs only the status', async () => {
  const peer = {
    deviceId: crypto.randomUUID(),
    label: 'private',
    identityPubKey: 'a',
    dhPubKey: 'b'
  };
  let saved: string | null = null;
  const lines: string[] = [];
  const transport = devPush(
    () => [peer],
    async () => {
      throw Error('Phone service unavailable 410');
    },
    undefined,
    {
      read: async () => saved,
      write: async (_, v) => {
        saved = v ?? null;
      }
    },
    (_, label) => lines.push(label)
  );
  await transport.sandbox!.register(peer.deviceId, 'ab'.repeat(32));
  assert.ok(saved);
  await assert.rejects(transport.sandbox!.test(peer.deviceId));
  assert.equal(saved, null);
  assert.ok(lines.includes('test delivery request failed HTTP 410'));
});

for (const kind of ['approval', 'reply'] as const) {
  test(kind + ' previews require opt-in, survive restart and stay sealed', async () => {
    const peer = {
      deviceId: crypto.randomUUID(),
      label: 'test',
      identityPubKey: 'fixture',
      dhPubKey: 'fixture'
    };
    const id = peer.deviceId,
      token = 'ab'.repeat(32),
      key = 'ca'.repeat(32);
    const route = { handle: crypto.randomUUID(), group: crypto.randomUUID(), quiet: false };
    let stored: string | undefined;
    let packet = '';
    const start = () =>
      devPush(
        () => [peer],
        async (bytes) => {
          packet = Buffer.from(bytes).toString();
        },
        undefined,
        {
          async read() {
            return stored ?? null;
          },
          async write(_, data) {
            stored = data;
          }
        }
      );
    let sender = start();
    const details = { title: 'Agent', body: 'private example' };
    await sender.sandbox!.register(id, token, key);
    sender = start();
    await sender.send(id, kind, route, async () => details);
    assert.ok(!packet.includes(key) && !packet.includes(details.body));
    const raw = Buffer.from(JSON.parse(packet).preview, 'base64');
    assert.equal(raw.length, 540);
    const { createDecipheriv, hkdfSync } = await import('node:crypto');
    const cipher = createDecipheriv(
      'chacha20-poly1305',
      new Uint8Array(
        hkdfSync(
          'sha256',
          Buffer.from(key, 'hex'),
          raw.subarray(0, 12),
          Buffer.from('uuli-preview-v3:' + route.handle + ':' + route.group),
          32
        )
      ),
      Buffer.alloc(12),
      { authTagLength: 16 }
    );
    cipher.setAAD(Buffer.from('uuli-preview-v3:' + route.handle + ':' + route.group), {
      plaintextLength: 512
    });
    cipher.setAuthTag(raw.subarray(-16));
    assert.deepEqual(
      JSON.parse(Buffer.concat([cipher.update(raw.subarray(12, -16)), cipher.final()]).toString()),
      details
    );
    await sender.sandbox!.register(id, token);
    let used = false;
    await start().send(id, kind, route, async () => {
      used = true;
      return details;
    });
    assert.equal(used, false);
    assert.ok(!JSON.parse(packet).preview);
  });
}
