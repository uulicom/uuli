import assert from 'node:assert/strict';
import * as etsi from '../etsi.ts';
import {
  verify as nativeVerify,
  createDecipheriv,
  createPublicKey,
  generateKeyPairSync,
  createHash,
  hkdfSync,
  diffieHellman,
  encapsulate
} from 'node:crypto';
import { test } from 'node:test';
import { answer, initiate, offer, scan } from '../handshake.ts';
import {
  b64,
  box,
  DAY,
  decryptFile,
  encryptFile,
  FILE_LIMIT,
  FRAME_LIMIT,
  generate,
  identity,
  bytes,
  readFrame,
  session,
  sign,
  TTL,
  unbox,
  verify,
  verifyRequest,
  type Request
} from '../crypto.ts';

const phoneKeys = generate(),
  macKeys = generate();
const phone = identity(phoneKeys, crypto.randomUUID(), 'Phone');
const mac = identity(macKeys, crypto.randomUUID(), 'Desktop');
function handshake() {
  const start = initiate(phoneKeys, phone, mac);
  const end = answer(macKeys, mac, phone.deviceId, start.hello, phone);
  return [start.finish(end.reply).channel, end.channel] as const;
}

test('native signing, directional keys and AEAD use the same bytes', () => {
  const signingKey = b64(new Uint8Array(32).fill(1)),
    dhKey = b64(new Uint8Array(32).fill(2));
  const sessionId = b64(new Uint8Array(32).fill(3));
  const message = { text: 'hello' };
  const keys = generate({ signingKey, dhKey });
  const signed = sign(keys, 'action', message);
  assert.equal(
    b64(bytes(signed.signature, 3373).subarray(0, 64)),
    'hl3u-WND4-Kgdjtk97HFhG91HNGXLp2O90esd5Kh2FUXcilo3bZbg3Jh6sB_6TIPMiGNyZrQXU8387lC7v0mDA'
  );
  // The v2 signing domain must not be accepted after an in-place upgrade.
  assert.throws(() =>
    verify(identity(keys, crypto.randomUUID(), 'Test'), 'action', {
      ...signed,
      signature:
        'NdSSWAw3VDtgZMdiQcFeOPIF6WGDwAKeoxEDi6XXUMyBrAzYumk7Alj26XnZi0J_hQBWO_7xSCO_N3tv37bTDA'
    })
  );
  // The v1 signing domain must not be accepted with an existing device identity.
  assert.throws(() =>
    verify(identity(keys, crypto.randomUUID(), 'Test'), 'action', {
      ...signed,
      signature:
        'GkG-n1CE88-R1-weaNuSQm6RpwIcYDO1nuEN3histoG5otXRsMUXPRrTQkHIPWFVO8m4jhJZMX7EW2D6F7ZQBQ'
    })
  );
  const channel = session('phone', 'desktop', bytes(signingKey), sessionId, true);
  const frame = channel.encrypt(message);
  assert.equal(frame.ciphertext, 'URY02PopN4SfsPSupqaLwA');
  assert.equal(frame.tag, 'oBbOP5iane6mlzs-YPRrIQ');
});
test('a box is for one desktop and one claimed sender', () => {
  const message = { text: 'unpublished flyer' };
  const frame = box(phone.deviceId, mac, message);
  assert.deepEqual(unbox(macKeys, frame), message);
  assert.throws(() => unbox(phoneKeys, frame));
  assert.throws(() => unbox(macKeys, { ...frame, fromDeviceId: crypto.randomUUID() }));
  assert.ok(!JSON.stringify(frame).includes(message.text));
});
test('handshake binds both identity keys and ephemeral keys, rotates on reconnect and rejects reordered frames', () => {
  const [source, dest] = handshake(),
    [next, other] = handshake();
  assert.notEqual(source.id, next.id);
  const first = source.encrypt('one'),
    second = source.encrypt('two');
  assert.deepEqual(readFrame(JSON.stringify(first)), first);
  assert.throws(() => readFrame('x'.repeat(FRAME_LIMIT + 1)));
  assert.throws(() => source.encrypt('x'.repeat(FRAME_LIMIT)));
  assert.throws(() => dest.decrypt(second));
  assert.throws(() => dest.decrypt({ ...first, tag: second.tag }));
  assert.throws(() => dest.decrypt({ ...first, ciphertext: second.ciphertext }));
  assert.throws(() => dest.decrypt({ ...first, fromDeviceId: mac.deviceId }));
  assert.throws(() => other.decrypt(first));
  assert.equal(dest.decrypt(first), 'one');
  assert.throws(() => dest.decrypt(first));
  assert.equal(dest.decrypt(second), 'two');
  assert.equal(source.decrypt(dest.encrypt('ok')), 'ok');
  source.close();
  assert.throws(() => source.encrypt('later'));
  const bad = initiate(generate(), phone, mac);
  assert.throws(() => answer(macKeys, mac, phone.deviceId, bad.hello, phone));
  const qr = offer(mac, 'account');
  assert.throws(() => scan(qr.qr, 'other'));
  const attempt = initiate(
    phoneKeys,
    phone,
    scan(qr.qr, 'account').peer,
    scan(qr.qr, 'account').nonce,
    true
  );
  assert.throws(() => answer(macKeys, mac, phone.deviceId, attempt.hello, undefined));
  assert.throws(() =>
    answer(macKeys, mac, phone.deviceId, attempt.hello, undefined, { ...qr, expiresAt: 0 })
  );
  const ok = answer(macKeys, mac, phone.deviceId, attempt.hello, undefined, qr);
  assert.throws(() => bad.finish(ok.reply));
  assert.equal(attempt.finish(ok.reply).channel.id, ok.channel.id);
});
test('every field of a permit is signed. Offline boxes accept only chat', () => {
  const channel = crypto.randomUUID(),
    now = Date.now();
  const action: Request['action'] = {
    type: 'permits.decide',
    approvalId: 'card',
    chatId: 'chat',
    decision: 'deny'
  };
  const request: Request = {
    channel,
    from: phone.deviceId,
    to: mac.deviceId,
    nonce: crypto.randomUUID(),
    issuedAt: now,
    expiresAt: now + TTL,
    action,
    attachments: []
  };
  const signed = sign(phoneKeys, 'action', request);
  const check = (s: typeof signed, t = now) => verifyRequest(s, phone, mac.deviceId, channel, t);
  assert.deepEqual(check(signed), request);
  assert.throws(() => check({ ...signed, payload: signed.payload.replace('deny', 'allow') }));
  assert.throws(() => verify(mac, 'action', signed));
  assert.throws(() => verifyRequest(signed, phone, mac.deviceId, 'other'));
  assert.throws(() => check(signed, now + TTL));
  assert.throws(() => check(signed, now - TTL - 1));
  assert.throws(() => check(sign(phoneKeys, 'action', { ...request, expiresAt: now + TTL + 1 })));
  const offline = sign(phoneKeys, 'action', {
    ...request,
    channel: 'offline',
    expiresAt: now + DAY
  });
  assert.throws(() => verifyRequest(offline, phone, mac.deviceId, 'offline'));
});

// Exercise the same action boundary as a paired client, with invented requests only.
function readAction(action: unknown, channel = 'live') {
  const now = Date.now();
  const signed = sign(phoneKeys, 'action', {
    channel,
    from: phone.deviceId,
    to: mac.deviceId,
    nonce: crypto.randomUUID(),
    issuedAt: now,
    expiresAt: now + TTL,
    attachments: [],
    action
  });
  return verifyRequest(signed, phone, mac.deviceId, channel, now).action;
}
test('phone features require a live session and preserve the selected chat settings', () => {
  const chatId = crypto.randomUUID();
  const choice = { profile: 'studio', model: 'small', effort: 'medium' };
  const setup = { folder: crypto.randomUUID(), agent: 'builtin-pm', task: 'task-1', choice };
  const id = 'task-1';
  const actions: Request['action'][] = [
    { type: 'alerts.set', mode: 'grouped', sandboxToken: 'ab'.repeat(32) },
    {
      type: 'alerts.set',
      mode: 'grouped',
      sandboxToken: 'ab'.repeat(32),
      previewKey: 'cd'.repeat(32)
    },
    { type: 'alerts.set', mode: 'off' },
    { type: 'alerts.activity', token: 'ab'.repeat(64), chatId },
    { type: 'alerts.open', handle: crypto.randomUUID() },
    { type: 'alerts.seen', item: chatId },
    { type: 'alerts.seen', item: 'A'.repeat(43) },
    { type: 'alerts.inbox' },
    { type: 'alerts.pause', paused: true },
    { type: 'alerts.quiet', hours: { start: '22:00', end: '08:00' } },
    { type: 'alerts.quiet', hours: null },
    { type: 'alerts.primary' },
    { type: 'alerts.mute', runId: crypto.randomUUID(), chatId, muted: true },
    { type: 'alerts.test' },
    { type: 'chats.send', text: 'Plan the rehearsal.', setup },
    { type: 'media.read', chatId, mediaId: 'A'.repeat(43), offset: 72 * 1024, page: 2 },
    { type: 'folders.create', name: 'Concerts', parent: setup.folder },
    { type: 'folders.setup', folderId: setup.folder },
    { type: 'folders.setup', folderId: setup.folder, chatId },
    {
      type: 'folders.configure',
      folderId: setup.folder,
      chatId,
      revision: 'a'.repeat(64),
      change: { action: 'create', name: 'Concerts' }
    },
    {
      type: 'folders.configure',
      folderId: setup.folder,
      chatId,
      revision: 'b'.repeat(64),
      change: { action: 'enable', confirmed: true }
    },
    { type: 'chats.create', setup },
    { type: 'chats.reviewDelete', chatId, confirmedIds: [chatId] },
    {
      type: 'chats.delete',
      chatId,
      confirmedIds: [chatId],
      cleanup: { revision: 'a'.repeat(64), choices: ['keep', 'trash', 'permanent'] }
    },
    { type: 'chats.delete', chatId, confirmedIds: [chatId] },
    { type: 'workspace.read', chatId, search: 'stage', offset: 2 },
    {
      type: 'workspace.change',
      chatId,
      revision: 'c'.repeat(64),
      change: { action: 'mode', mode: 'auto' }
    },
    {
      type: 'workspace.change',
      chatId,
      revision: 'd'.repeat(64),
      change: { action: 'link', id: 'a'.repeat(64) }
    },
    {
      type: 'workspace.change',
      chatId,
      revision: 'e'.repeat(64),
      change: { action: 'create', name: 'Score' }
    },
    { type: 'options.read' },
    { type: 'options.read', chatId },
    { type: 'agents.portrait', id: 'fern', icon: 'avatar:' + 'e'.repeat(64) },
    { type: 'models.set', chatId, choice },
    { type: 'models.set', chatId, choice: null },
    { type: 'day.read' },
    { type: 'day.read', day: '2027-03-04' },
    { type: 'day.pause', minutes: 15 },
    { type: 'day.pause', minutes: 0 },
    { type: 'tasks.board' },
    { type: 'tasks.detail', id },
    { type: 'tasks.change', id, change: { action: 'due', date: '2027-03-04' } },
    { type: 'tasks.change', id, change: { action: 'due', date: null } },
    { type: 'tasks.change', id, change: { action: 'note', text: 'Check the sound system.' } },
    { type: 'tasks.change', id, change: { action: 'priority', priority: -1 } },
    { type: 'capture', kind: 'note', text: 'Check the rehearsal room.' },
    { type: 'capture', kind: 'task', text: 'Print flyers.', due: '2027-03-04' }
  ];
  for (const action of ['commit', 'dismiss', 'done', 'reopen', 'yours'] as const)
    actions.push({ type: 'tasks.change', id, change: { action } });
  for (const action of actions) {
    assert.deepEqual(readAction(action), action, action.type);
    assert.throws(() => readAction(action, 'offline'), action.type);
  }
  const plain = { type: 'chats.send', text: 'Remember the rehearsal.' };
  assert.deepEqual(readAction(plain, 'offline'), plain);
});

test('invalid app actions are refused before dispatch', () => {
  const chatId = crypto.randomUUID();
  const choice = { profile: 'studio', model: '', effort: '' };
  const send = { type: 'chats.send', text: 'Plan the rehearsal.' };
  const media = { type: 'media.read', chatId, mediaId: 'A'.repeat(43), offset: 0 };
  const model = { type: 'models.set', chatId };
  const task = { type: 'tasks.change', id: 'task-1' };
  const invalid = [
    { type: 'folders.create', name: '  ' },
    { type: 'folders.create', name: 'a'.repeat(61) },
    { type: 'folders.create', name: 'Concerts', parent: 'bad' },
    { type: 'folders.create', name: 'Concerts', developer: true },
    { type: 'folders.setup', folderId: 'bad' },
    {
      type: 'folders.configure',
      folderId: chatId,
      chatId,
      revision: 'b'.repeat(64),
      change: { action: 'enable', confirmed: false }
    },
    {
      type: 'folders.configure',
      folderId: chatId,
      chatId,
      revision: 'b'.repeat(64),
      change: { action: 'enable', confirmed: true, project: 'override' }
    },
    {
      type: 'folders.configure',
      folderId: chatId,
      chatId,
      revision: 'a'.repeat(64),
      change: { action: 'enable' }
    },
    {
      type: 'folders.configure',
      folderId: chatId,
      chatId,
      revision: 'a'.repeat(64),
      change: { action: 'create', name: 'Concerts', developer: true }
    },
    { type: 'alerts.set', mode: 'other' },
    { type: 'alerts.set', mode: 'off', sandboxToken: 'ab'.repeat(32) },
    { type: 'alerts.set', mode: 'all', sandboxToken: 'short' },
    { type: 'alerts.set', mode: 'all', previewKey: 'cd'.repeat(32) },
    { type: 'alerts.activity', token: 'ab'.repeat(513) },
    { type: 'alerts.activity', token: 'ab'.repeat(32), chatId: 'bad' },
    { type: 'alerts.open', handle: 'invalid' },
    { type: 'alerts.seen', item: 42 },
    { type: 'alerts.primary', deviceId: crypto.randomUUID() },
    { type: 'alerts.quiet', hours: { start: '23:00', end: '24:00' } },
    { type: 'alerts.quiet', hours: { start: '22:00', end: '22:00' } },
    { type: 'alerts.mute', runId: 'fake', chatId: crypto.randomUUID(), muted: true },
    { type: 'alerts.test', extra: true },
    { ...send, chatId, setup: { choice } },
    { ...send, setup: { folder: '' } },
    { ...send, setup: { agent: 42 } },
    { ...send, setup: { task: '' } },
    { ...send, setup: { choice: {} } },
    { ...media, offset: -1 },
    { ...media, offset: 0.5 },
    { ...media, offset: 256 * 1024 * 1024 + 1 },
    { ...media, page: 0 },
    { ...media, page: 1001 },
    { ...media, mediaId: '' },
    { type: 'options.read', chatId: '' },
    { type: 'agents.portrait', id: 'fern', icon: '../a.png' },
    model,
    { ...model, choice: { ...choice, profile: '' } },
    { ...model, choice: { ...choice, model: 'x'.repeat(301) } },
    { ...model, choice: { ...choice, effort: 'x'.repeat(65) } },
    { type: 'day.read', day: 'next Tuesday' },
    { type: 'day.pause', minutes: -1 },
    { type: 'tasks.detail', id: '' },
    { ...task, change: { action: 'remove' } },
    { ...task, change: { action: 'note', text: 'x'.repeat(2001) } },
    { ...task, change: { action: 'due', date: 'soon' } },
    { ...task, change: { action: 'priority', priority: 2 } },
    { type: 'capture', kind: 'note', text: 'Idea', due: '2027-03-04' },
    { type: 'capture', kind: 'task', text: 'x'.repeat(281) },
    { type: 'capture', kind: 'unknown', text: 'Idea' }
  ];
  for (const action of invalid) assert.throws(() => readAction(action), JSON.stringify(action));
});
test('file hash, size, authentication tag, nonce and key all have to match', () => {
  const media = {
    filename: 'test.png',
    mimeType: 'image/png',
    bytes: new Uint8Array(1000).fill(3)
  };
  const { manifest, data } = encryptFile(media),
    other = encryptFile(media);
  const pointer = { ...manifest, blobId: crypto.randomUUID() };
  assert.notDeepEqual(other.data, data);
  assert.deepEqual(decryptFile(pointer, data), media);
  assert.notEqual(pointer.fileKey, other.manifest.fileKey);
  assert.equal(pointer.nonce, b64(new Uint8Array(12)));
  for (const invalid of [new Uint8Array(24), new Uint8Array(12).fill(1)]) {
    assert.throws(() => decryptFile({ ...pointer, nonce: b64(invalid) }, data));
  }
  assert.throws(() => decryptFile({ ...pointer, fileKey: other.manifest.fileKey }, data));
  assert.throws(() => decryptFile({ ...pointer, sizeBytes: 999 }, data));
  assert.throws(() => decryptFile({ ...pointer, filename: '../path' }, data));
  data[0] ^= 1;
  assert.throws(() => decryptFile(pointer, data));
  assert.throws(() => encryptFile({ ...media, bytes: new Uint8Array(FILE_LIMIT + 1) }));
});

test('v4 attachments interoperate with the platform RFC 8439 implementation', () => {
  const original = new TextEncoder().encode('Synthetic attachment');
  const { manifest, data } = encryptFile({
    filename: 'sample.txt',
    mimeType: 'text/plain',
    bytes: original
  });
  const decipher = createDecipheriv(
    'chacha20-poly1305',
    Buffer.from(manifest.fileKey, 'base64url'),
    Buffer.from(manifest.nonce, 'base64url'),
    { authTagLength: 16 }
  );
  decipher.setAuthTag(data.subarray(-16));
  assert.deepEqual(
    Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]),
    Buffer.from(original)
  );
});

test('v4 carries a fresh ETSI hybrid public key and a signed encapsulation on each connection', () => {
  const a = initiate(phoneKeys, phone, mac),
    b = initiate(phoneKeys, phone, mac);
  const hello = JSON.parse(a.hello.payload);
  assert.equal(bytes(hello.etsiKey).length, 1216);
  assert.notEqual(hello.etsiKey, JSON.parse(b.hello.payload).etsiKey);
  const response = answer(macKeys, mac, phone.deviceId, a.hello, phone);
  assert.equal(bytes(JSON.parse(response.reply.payload).encapsulation).length, 1120);
  assert.throws(() => b.finish(response.reply));
  const mobile = a.finish(response.reply).channel;
  assert.deepEqual(response.channel.decrypt(mobile.encrypt({ ok: true })), { ok: true });
  mobile.close();
  response.channel.close();
  b.destroy();
});

test('ETSI CatKDF agrees with an independent OpenSSL responder', () => {
  const a = etsi.keygen();
  const raw = (prefix: string, data: Uint8Array) =>
    createPublicKey({
      type: 'spki',
      format: 'der',
      key: Buffer.concat([Buffer.from(prefix, 'hex'), data])
    });
  const x = generateKeyPairSync('x25519');
  const ec = diffieHellman({
    privateKey: x.privateKey,
    publicKey: raw('302a300506032b656e032100', a.publicKey.slice(0, 32))
  });
  const kem = encapsulate(
    raw('308204b2300b0609608648016503040402038204a100', a.publicKey.slice(32))
  );
  const reply = Buffer.concat([
    x.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32),
    kem.ciphertext
  ]);
  for (const use of ['session', 'drop'] as const) {
    const hash = createHash('sha256');
    const info = Buffer.from(
      'uuli/4/' + use + '/ETSI-103744-1.2.2-CatKDF-HKDF-SHA256-X25519-MLKEM768'
    );
    for (const item of [info, a.publicKey, reply]) {
      const n = Buffer.alloc(4);
      n.writeUInt32BE(item.length);
      hash.update(n).update(item);
    }
    const expected = hkdfSync(
      'sha256',
      Buffer.concat([ec, kem.sharedKey]),
      Buffer.alloc(32),
      hash.digest(),
      32
    );
    assert.deepEqual(etsi.decapsulate(reply, a.secretKey, use), new Uint8Array(expected));
  }
});

test('reject incompatible signed suites and malformed shares', () => {
  const a = initiate(phoneKeys, phone, mac);
  const payload = JSON.parse(a.hello.payload);
  const incompatible = sign(phoneKeys, 'hello', { ...payload, suite: 'unknown' });
  assert.throws(() => answer(macKeys, mac, phone.deviceId, incompatible, phone));
  const response = answer(macKeys, mac, phone.deviceId, a.hello, phone);
  assert.throws(() =>
    a.finish(sign(macKeys, 'reply', { ...JSON.parse(response.reply.payload), suite: undefined }))
  );
  const ma = bytes(payload.etsiKey);
  assert.throws(() => etsi.encapsulate(ma.slice(1), 'session'));
  ma.fill(0, 0, 32);
  assert.throws(() => etsi.encapsulate(ma, 'session'));
  assert.throws(() => etsi.decapsulate(new Uint8Array(1120), new Uint8Array(96), 'session'));
  a.destroy();
});

test('OpenSSL verifies each v4 signature and both components are required', () => {
  const signed = sign(phoneKeys, 'action', { op: 'check' });
  const sig = bytes(signed.signature, 3373),
    pub = bytes(phone.identityPubKey, 1984);
  const data = Buffer.from(JSON.stringify(['uuli/4', 'action', signed.payload]));
  for (const [header, raw, proof] of [
    ['302a300506032b6570032100', pub.subarray(0, 32), sig.subarray(0, 64)],
    ['308207b2300b0609608648016503040312038207a100', pub.subarray(32), sig.subarray(64)]
  ] as const) {
    const key = createPublicKey({
      key: Buffer.concat([Buffer.from(header, 'hex'), raw]),
      type: 'spki',
      format: 'der'
    });
    assert.ok(nativeVerify(null, data, key, proof));
    assert.throws(() => verify(phone, 'action', { ...signed, signature: b64(proof) }));
  }
  for (const i of [0, 64]) {
    const altered = sig.slice();
    altered[i] ^= 1;
    assert.throws(() => verify(phone, 'action', { ...signed, signature: b64(altered) }));
  }
});

test('the QR binds both public keys without exposing the pairing secret in the signed greeting', () => {
  const invitation = offer(mac);
  assert.ok(invitation.qr.length < 1024);
  const scanned = scan(invitation.qr);
  for (const field of ['identityPubKey', 'dhPubKey'] as const) {
    const mismatch = { ...scanned.peer, [field]: b64(new Uint8Array(32)) };
    const start = initiate(phoneKeys, phone, mismatch, scanned.nonce, true);
    assert.ok(!start.hello.payload.includes(scanned.nonce));
    const response = answer(macKeys, mac, phone.deviceId, start.hello, undefined, invitation);
    assert.throws(() => start.finish(response.reply));
    start.destroy();
    response.channel.close();
  }
});

test('review and terminal requests travel only on live paired channels', () => {
  const chatId = crypto.randomUUID(),
    tab = crypto.randomUUID(),
    revision = 'b'.repeat(64),
    path = 'src/demo.ts';
  const actions: Request['action'][] = [
    { type: 'repo.changes', chatId, scope: 'turn' },
    { type: 'repo.diff', chatId, scope: 'working', revision, path },
    { type: 'repo.files', chatId, search: 'demo' },
    { type: 'repo.read', chatId, path },
    { type: 'repo.change', chatId, action: 'stage', revision, path, confirm: true },
    { type: 'repo.revert', chatId, turnId: tab },
    { type: 'terminal.read', chatId, tab, since: 25 },
    { type: 'terminal.control', chatId, tab },
    { type: 'terminal.write', chatId, tab, grant: revision, seq: 1, data: 'hello' },
    { type: 'terminal.release', chatId, tab },
    { type: 'terminal.challenge', chatId },
    {
      type: 'terminal.start',
      chatId,
      challenge: 'q'.repeat(43),
      publicKey: 'B'.repeat(87) + '=',
      signature: 'D'.repeat(96)
    },
    { type: 'terminal.cancel', chatId, challenge: 'q'.repeat(43) },
    { type: 'terminal.read', chatId, tab, since: 27, size: { cols: 94, rows: 36 } },
    { type: 'terminal.end', chatId, tab, grant: revision, seq: 2 },
    { type: 'repo.changes', chatId, scope: 'branch', approvalId: 'a'.repeat(43) },
    { type: 'repo.diff', chatId, scope: 'branch', approvalId: 'a'.repeat(43), revision, path },
    {
      type: 'permits.decide',
      chatId,
      approvalId: 'a'.repeat(43),
      proposalRevision: revision,
      choice: 0,
      decision: 'allow'
    }
  ];
  for (const a of actions) {
    assert.deepEqual(readAction(a), a);
    assert.throws(() => readAction(a, 'offline'));
  }
  assert.throws(() => readAction({ ...actions[11], challenge: 'no' }));
  assert.throws(() => readAction({ ...actions[11], signature: 'short' }));
  const resize = { type: 'terminal.read', chatId, tab, size: { cols: 88, rows: 23 } };
  assert.throws(() => readAction({ ...resize, tab: undefined }));
  for (const size of [
    { cols: 301, rows: 20 },
    { cols: 96, rows: 0 },
    { cols: 96, rows: 10.5 }
  ])
    assert.throws(() => readAction({ ...resize, size }));
  assert.throws(() => readAction({ type: 'terminal.end', chatId, tab, grant: revision, seq: 0 }));
  assert.throws(() => readAction({ ...actions[4], confirm: false }));
  assert.throws(() => readAction({ ...actions[8], seq: 0 }));
  assert.throws(() => readAction({ ...actions[8], data: 'x'.repeat(4097) }));
});

test('Keep Awake reviews, changes and reminders require a live connection', () => {
  const update = {
    type: 'awake.change',
    operation: 'extend',
    seconds: 3600,
    review: crypto.randomUUID(),
    confirmed: true
  };
  for (const a of [
    update,
    { type: 'awake.status' },
    { type: 'awake.reminders', hour: true, final: false }
  ]) {
    assert.deepEqual(readAction(a), a);
    assert.throws(() => readAction(a, 'offline'));
  }
  for (const invalid of [
    { seconds: 1 },
    { review: 'stale' },
    { confirmed: false },
    { operation: 'stop' },
    { operation: 'other' }
  ])
    assert.throws(() => readAction({ ...update, ...invalid }));
});

test('team activity is scoped to signed live reads', () => {
  const runId = crypto.randomUUID();
  const known = 'a'.repeat(43);
  for (const action of [
    { type: 'workflows.status', known },
    { type: 'workflows.team', runId, known }
  ]) {
    assert.deepEqual(readAction(action), action);
    assert.throws(() => readAction(action, 'offline'));
    assert.throws(() => readAction({ ...action, known: 'bad' }));
    assert.throws(() => readAction({ ...action, text: 'send' }));
  }
  assert.throws(() => readAction({ type: 'workflows.team', runId: 'invalid' }));
});
