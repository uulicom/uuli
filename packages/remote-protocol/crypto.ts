import * as etsi from './etsi.ts';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { concatBytes, randomBytes } from '@noble/hashes/utils.js';
import type { Action, Media, Peer } from './api.ts';

export type Keys = { signingKey: string; dhKey: string; dsaSeed: string; kemSeed: string };
export type Frame = {
  fromDeviceId: string;
  toDeviceId: string;
  seq: number;
  ciphertext: string;
  tag: string;
};
export type Manifest = Omit<Media, 'bytes'> & {
  blobId: string;
  fileKey: string;
  nonce: string;
  sha256: string;
  sizeBytes: number;
};
export type Signed = { payload: string; signature: string };
export const FRAME_LIMIT = 256 * 1024;
export const FILE_LIMIT = 25 * 1024 * 1024;
export const TTL = 120_000;
export const DAY = 86400_000;
export const encode = (value: string) => new TextEncoder().encode(value);
export const decode = (bytes: Uint8Array) =>
  new TextDecoder('utf-8', { fatal: true }).decode(bytes);
export const json = (value: unknown) => encode(JSON.stringify(value));
export const digest = (bytes: Uint8Array) => b64(sha256(bytes));
export const random = (length = 32) => b64(randomBytes(length));
export const generate = (native = { signingKey: random(), dhKey: random() }): Keys => ({
  ...native,
  dsaSeed: random(),
  kemSeed: random(64)
});
function boxSeed(keys: Keys) {
  return concatBytes(bytes(keys.dhKey, 32), bytes(keys.kemSeed, 64));
}

export function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid remote request.');
}
export function uuid(value: unknown): asserts value is string {
  check(typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value));
}
export function b64(input: Uint8Array) {
  let out = '';
  for (let i = 0; i < input.length; i += 0x4000)
    out += String.fromCharCode(...input.subarray(i, i + 0x4000));
  return btoa(out).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export function bytes(value: string, size?: number) {
  check(typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value));
  const decoded = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
    c.charCodeAt(0)
  );
  check((size === undefined || decoded.length === size) && b64(decoded) === value);
  return decoded;
}
export function identity(keys: Keys, deviceId: string, label: string): Peer {
  const pq = ml_dsa65.keygen(bytes(keys.dsaSeed, 32));
  const seed = boxSeed(keys);
  try {
    return {
      deviceId,
      label,
      identityPubKey: b64(
        concatBytes(ed25519.getPublicKey(bytes(keys.signingKey, 32)), pq.publicKey)
      ),
      dhPubKey: b64(etsi.getPublicKey(seed))
    };
  } finally {
    pq.secretKey.fill(0);
    seed.fill(0);
  }
}
export function samePeer(a: Peer, b: Peer) {
  return (
    a.deviceId === b.deviceId && a.identityPubKey === b.identityPubKey && a.dhPubKey === b.dhPubKey
  );
}
export function validatePeer(p: Peer, fingerprint = false) {
  uuid(p.deviceId);
  bytes(p.identityPubKey, fingerprint ? 32 : 1984);
  bytes(p.dhPubKey, fingerprint ? 32 : 1216);
  check(typeof p.label === 'string' && p.label.length > 0 && p.label.length <= 80);
  if (p.direct !== undefined) {
    const url = new URL(p.direct.url);
    check(url.protocol === 'https:' && url.origin === p.direct.url);
    bytes(p.direct.pin, 32);
  }
}
// Fixed-width Ed25519 followed by FIPS 204 ML-DSA-65. Both cover the same bytes.
export function signBytes(keys: Keys, message: Uint8Array) {
  const pq = ml_dsa65.keygen(bytes(keys.dsaSeed, 32));
  try {
    return b64(
      concatBytes(
        ed25519.sign(message, bytes(keys.signingKey, 32)),
        ml_dsa65.sign(message, pq.secretKey)
      )
    );
  } finally {
    pq.secretKey.fill(0);
  }
}
export function sign(keys: Keys, domain: string, data: unknown): Signed {
  const payload = JSON.stringify(data);
  return { payload, signature: signBytes(keys, json(['uuli/4', domain, payload])) };
}
export function verify<T>(peer: Peer, domain: string, signed: Signed): T {
  check(typeof signed.payload === 'string');
  const sig = bytes(signed.signature, 3373),
    pub = bytes(peer.identityPubKey, 1984),
    message = json(['uuli/4', domain, signed.payload]);
  check(
    ed25519.verify(sig.subarray(0, 64), message, pub.subarray(0, 32), { zip215: false }) &&
      ml_dsa65.verify(sig.subarray(64), message, pub.subarray(32))
  );
  return JSON.parse(signed.payload);
}

function header(from: string, to: string, seq: number) {
  return json(['uuli/4', from, to, seq]);
}
// RFC 8439. Each direction has a fresh key per session. Frames count from one.
// Zero is reserved for one-use keys (a new ephemeral box or a single file).
function nonce(seq: number) {
  const n = new Uint8Array(12);
  new DataView(n.buffer).setBigUint64(4, BigInt(seq), false);
  return n;
}
export function readFrame(raw: string): Frame {
  check(raw.length <= FRAME_LIMIT && encode(raw).length <= FRAME_LIMIT);
  const f: Frame = JSON.parse(raw);
  uuid(f.fromDeviceId);
  uuid(f.toDeviceId);
  check(f.fromDeviceId !== f.toDeviceId && Number.isSafeInteger(f.seq) && f.seq >= 0);
  bytes(f.tag, 16);
  check(typeof f.ciphertext === 'string' && f.ciphertext.length > 0);
  return f;
}
function frame(fromDeviceId: string, toDeviceId: string, seq: number, sealed: Uint8Array): Frame {
  const f = {
    fromDeviceId,
    toDeviceId,
    seq,
    ciphertext: b64(sealed.subarray(0, -16)),
    tag: b64(sealed.subarray(-16))
  };
  check(json(f).length <= FRAME_LIMIT);
  return f;
}
// A scanned invitation supplies a 256-bit secret over the optical channel.
// Never send that secret over either transport. Each scan uses an independent salt.
export function invitationBox(from: string, to: string, secret: string, value: unknown) {
  const salt = randomBytes(32),
    aad = header(from, to, 0);
  const key = hkdf(sha256, bytes(secret, 32), salt, encode('uuli/invite/4'), 32);
  try {
    return frame(
      from,
      to,
      0,
      concatBytes(salt, chacha20poly1305(key, nonce(0), aad).encrypt(json(value)))
    );
  } finally {
    key.fill(0);
  }
}
export function openInvitation<T>(secret: string, f: Frame): T {
  check(f.seq === 0);
  const data = bytes(f.ciphertext),
    aad = header(f.fromDeviceId, f.toDeviceId, 0);
  const key = hkdf(sha256, bytes(secret, 32), data.subarray(0, 32), encode('uuli/invite/4'), 32);
  try {
    return JSON.parse(
      decode(
        chacha20poly1305(key, nonce(0), aad).decrypt(
          concatBytes(data.subarray(32), bytes(f.tag, 16))
        )
      )
    );
  } finally {
    key.fill(0);
  }
}
export function box(from: string, to: Peer, value: unknown) {
  return sealHybrid(from, to.deviceId, to.dhPubKey, value, 'box');
}
export function unbox<T>(keys: Keys, f: Frame): T {
  const seed = boxSeed(keys);
  try {
    return openHybrid(seed, f, 'box');
  } finally {
    seed.fill(0);
  }
}
// Offline messages have a separate hybrid recipient key learned inside a live session.
export function sealDrop(from: string, to: string, publicKey: string, value: Signed) {
  return sealHybrid(from, to, publicKey, value, 'drop');
}
function sealHybrid(
  from: string,
  to: string,
  publicKey: string,
  value: unknown,
  use: 'box' | 'drop'
) {
  const { cipherText, sharedSecret } = etsi.encapsulate(bytes(publicKey, 1216), use);
  const aad = header(from, to, 0);
  const key = hkdf(
    sha256,
    sharedSecret,
    sha256(concatBytes(cipherText, aad)),
    encode('uuli/' + use + '/4'),
    32
  );
  sharedSecret.fill(0);
  try {
    return frame(
      from,
      to,
      0,
      concatBytes(cipherText, chacha20poly1305(key, nonce(0), aad).encrypt(json(value)))
    );
  } finally {
    key.fill(0);
  }
}
export function openDrop(secret: string, f: Frame): Signed {
  return openHybrid(bytes(secret, etsi.seedSize), f, 'drop');
}
function openHybrid(seed: Uint8Array, f: Frame, use: 'box' | 'drop') {
  check(f.seq === 0);
  const data = bytes(f.ciphertext),
    ct = data.subarray(0, 1120);
  const aad = header(f.fromDeviceId, f.toDeviceId, 0);
  const shared = etsi.decapsulate(ct, seed, use);
  const key = hkdf(sha256, shared, sha256(concatBytes(ct, aad)), encode('uuli/' + use + '/4'), 32);
  shared.fill(0);
  try {
    return JSON.parse(
      decode(
        chacha20poly1305(key, nonce(0), aad).decrypt(
          concatBytes(data.subarray(1120), bytes(f.tag, 16))
        )
      )
    );
  } finally {
    key.fill(0);
  }
}
export function session(
  from: string,
  to: string,
  shared: Uint8Array,
  transcript: string,
  mobile: boolean
) {
  check(shared.length === 32);
  const material = hkdf(
    sha256,
    shared,
    bytes(transcript, 32),
    encode('uuli/session/4/etsi-cat'),
    64
  );
  shared.fill(0);
  const sendKey = material.subarray(mobile ? 0 : 32, mobile ? 32 : 64);
  const receiveKey = material.subarray(mobile ? 32 : 0, mobile ? 64 : 32);
  let sent = 0,
    received = 0,
    closed = false;
  return {
    id: transcript,
    close() {
      closed = true;
      material.fill(0);
    },
    encrypt(value: unknown) {
      check(!closed && sent < Number.MAX_SAFE_INTEGER);
      const data = json(value);
      check(data.length <= 196000);
      const seq = ++sent;
      return frame(
        from,
        to,
        seq,
        chacha20poly1305(sendKey, nonce(seq), header(from, to, seq)).encrypt(data)
      );
    },
    decrypt<T>(f: Frame): T {
      check(!closed && f.fromDeviceId === to && f.toDeviceId === from && f.seq === received + 1);
      const decrypted = chacha20poly1305(receiveKey, nonce(f.seq), header(to, from, f.seq)).decrypt(
        concatBytes(bytes(f.ciphertext), bytes(f.tag, 16))
      );
      received = f.seq;
      return JSON.parse(decode(decrypted));
    }
  };
}
export type Session = ReturnType<typeof session>;

export function sas(transcript: string, reveal: string) {
  const sum = sha256(json(['uuli/pair/4', transcript, reveal]));
  return String(new DataView(sum.buffer, sum.byteOffset).getUint32(0) % 1_000_000).padStart(6, '0');
}
export function encryptFile(file: Media) {
  check(file.bytes.length > 0 && file.bytes.length <= FILE_LIMIT);
  const k = randomBytes(32),
    n = nonce(0),
    data = chacha20poly1305(k, n).encrypt(file.bytes);
  const manifest = {
    fileKey: b64(k),
    nonce: b64(n),
    sha256: digest(data),
    sizeBytes: file.bytes.length,
    filename: file.filename,
    mimeType: file.mimeType
  };
  k.fill(0);
  return { data, manifest };
}
export function validateManifest(m: Manifest) {
  uuid(m.blobId);
  bytes(m.fileKey, 32);
  check(m.nonce === b64(nonce(0)));
  bytes(m.sha256, 32);
  check(Number.isSafeInteger(m.sizeBytes) && m.sizeBytes > 0 && m.sizeBytes <= FILE_LIMIT);
  check(
    typeof m.filename === 'string' &&
      m.filename.length > 0 &&
      m.filename.length <= 255 &&
      !/[\\/\x00-\x1f]/.test(m.filename)
  );
  check(typeof m.mimeType === 'string' && m.mimeType.length <= 100);
}
export function decryptFile(m: Manifest, data: Uint8Array): Media {
  validateManifest(m);
  check(data.length === m.sizeBytes + 16 && digest(data) === m.sha256);
  const key = bytes(m.fileKey);
  try {
    return {
      filename: m.filename,
      mimeType: m.mimeType,
      bytes: chacha20poly1305(key, bytes(m.nonce)).decrypt(data)
    };
  } finally {
    key.fill(0);
  }
}
export type Request = {
  channel: string;
  from: string;
  to: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  action: Action;
  attachments: Manifest[];
};
export function verifyRequest(
  signed: Signed,
  peer: Peer,
  to: string,
  channel: string,
  now = Date.now()
) {
  const r = verify<Request>(peer, 'action', signed),
    drop = channel === 'offline';
  check(r.channel === channel && r.from === peer.deviceId && r.to === to);
  uuid(r.nonce);
  check(
    Number.isSafeInteger(r.issuedAt) &&
      Number.isSafeInteger(r.expiresAt) &&
      r.issuedAt <= now + TTL &&
      r.expiresAt > now &&
      r.expiresAt > r.issuedAt &&
      r.expiresAt - r.issuedAt <= (drop ? DAY : TTL)
  );
  check(Array.isArray(r.attachments) && r.attachments.length <= 6);
  for (const m of r.attachments) validateManifest(m);
  const a = r.action;
  check(a.type === 'chats.send' || (!drop && !r.attachments.length));
  const id = (s: unknown) => typeof s === 'string' && s.length > 0 && s.length <= 256;
  const model = (m: import('./api.ts').PickModel) =>
    !!m &&
    id(m.profile) &&
    typeof m.model === 'string' &&
    m.model.length <= 300 &&
    typeof m.effort === 'string' &&
    m.effort.length <= 64;
  const day = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const pushToken = (value: unknown) =>
    typeof value === 'string' && /^(?:[0-9a-f]{2}){32,512}$/.test(value);
  const fields = (...allowed: string[]) =>
    check(Object.keys(a).every((k) => k === 'type' || allowed.includes(k)));
  switch (a.type) {
    case 'alerts.set':
      fields('mode', 'sandboxToken', 'previewKey', 'refresh');
      if (a.refresh !== undefined) check(a.refresh === true);
      if (a.previewKey !== undefined)
        check(
          !!a.sandboxToken &&
            typeof a.previewKey === 'string' &&
            /^[0-9a-f]{64}$/.test(a.previewKey)
        );
      check(['off', 'decisions', 'grouped', 'all'].includes(a.mode));
      if (a.sandboxToken !== undefined) check(a.mode !== 'off' && pushToken(a.sandboxToken));
      break;
    case 'alerts.activity':
      fields('token', 'chatId');
      check(pushToken(a.token));
      if (a.chatId !== undefined) uuid(a.chatId);
      break;
    case 'alerts.quiet': {
      fields('hours');
      const hours = a.hours;
      const time = (v: unknown) => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
      check(
        hours === null ||
          (typeof hours === 'object' &&
            !!hours &&
            Object.keys(hours).length === 2 &&
            time(hours.start) &&
            time(hours.end) &&
            hours.start !== hours.end)
      );
      break;
    }
    case 'alerts.mute':
      fields('chatId', 'runId', 'muted');
      uuid(a.chatId);
      uuid(a.runId);
      check(typeof a.muted === 'boolean');
      break;
    case 'alerts.pause':
      fields('paused');
      check(typeof a.paused === 'boolean');
      break;
    case 'alerts.primary':
    case 'alerts.inbox':
    case 'alerts.test':
      fields();
      break;
    case 'alerts.open':
      fields('handle');
      uuid(a.handle);
      break;
    case 'alerts.seen':
      fields('item');
      if (typeof a.item !== 'string' || !/^[\w-]{43}$/.test(a.item)) uuid(a.item);
      break;
    case 'folders.create':
      fields('name', 'parent');
      check(id(a.name) && a.name.length <= 60 && !!a.name.trim());
      if (a.parent !== undefined) uuid(a.parent);
      break;
    case 'folders.setup':
      fields('folderId', 'chatId');
      uuid(a.folderId);
      if (a.chatId !== undefined) uuid(a.chatId);
      break;
    case 'folders.configure': {
      fields('folderId', 'chatId', 'revision', 'change');
      uuid(a.folderId);
      uuid(a.chatId);
      check(typeof a.revision === 'string' && /^[a-f0-9]{64}$/.test(a.revision));
      const c = a.change;
      check(
        !!c &&
          Object.keys(c).length === 2 &&
          ((c.action === 'create' && id(c.name) && c.name.length <= 100 && !!c.name.trim()) ||
            (c.action === 'enable' && c.confirmed === true))
      );
      break;
    }
    case 'chats.create':
    case 'chats.send':
      if (a.setup !== undefined) {
        check(
          !drop &&
            (a.type === 'chats.create' || a.chatId === undefined) &&
            !!a.setup &&
            typeof a.setup === 'object'
        );
        for (const field of [a.setup.agent, a.setup.folder, a.setup.task])
          check(field === undefined || id(field));
        if (a.setup.choice !== undefined) check(model(a.setup.choice));
      }
      if (a.type === 'chats.create') {
        check(!!a.setup);
        break;
      }
      check(
        typeof a.text === 'string' &&
          a.text.length <= 64000 &&
          (a.chatId === undefined || id(a.chatId))
      );
      break;
    case 'media.read':
      check(
        id(a.chatId) &&
          id(a.mediaId) &&
          Number.isSafeInteger(a.offset) &&
          a.offset >= 0 &&
          a.offset <= 256 * 1024 * 1024 &&
          (a.page === undefined || (Number.isSafeInteger(a.page) && a.page >= 1 && a.page <= 1000))
      );
      break;
    case 'agents.portrait':
      check(id(a.id) && typeof a.icon === 'string' && /^avatar:[a-f0-9]{64}$/.test(a.icon));
      break;
    case 'options.read':
      check(a.chatId === undefined || id(a.chatId));
      break;
    case 'workspace.read':
      check(
        id(a.chatId) &&
          (a.search === undefined || (typeof a.search === 'string' && a.search.length <= 80)) &&
          (a.offset === undefined || (Number.isSafeInteger(a.offset) && a.offset >= 0))
      );
      break;
    case 'workspace.change': {
      const c = a.change;
      check(
        id(a.chatId) && typeof a.revision === 'string' && /^[a-f0-9]{64}$/.test(a.revision) && !!c
      );
      check(
        (c.action === 'mode' && ['plan', 'ask', 'edits', 'approve', 'auto'].includes(c.mode)) ||
          (c.action === 'link' && typeof c.id === 'string' && /^[0-9a-f]{64}$/.test(c.id)) ||
          (c.action === 'create' && id(c.name) && c.name.length <= 80)
      );
      break;
    }
    case 'models.set':
      check(id(a.chatId) && (a.choice === null || model(a.choice)));
      break;
    case 'tasks.detail':
      check(id(a.id));
      break;
    case 'tasks.change': {
      const c = a.change;
      check(
        id(a.id) &&
          !!c &&
          ['done', 'dismiss', 'commit', 'reopen', 'yours', 'note', 'priority', 'due'].includes(
            c.action
          )
      );
      if (c.action === 'note') check(typeof c.text === 'string' && c.text.length <= 2000);
      if (c.action === 'due') check(c.date === null || day(c.date));
      if (c.action === 'priority') check([-1, 0, 1].includes(c.priority));
      break;
    }
    case 'capture':
      check(
        ['note', 'task'].includes(a.kind) &&
          typeof a.text === 'string' &&
          a.text.length <= 280 &&
          (a.due === undefined || (a.kind === 'task' && day(a.due)))
      );
      break;
    case 'day.read':
      check(a.day === undefined || day(a.day));
      break;
    case 'day.pause':
      check([0, 15, 30, 60].includes(a.minutes));
      break;
    case 'tasks.board':
      break;
    case 'permits.decide':
      check(id(a.chatId) && id(a.approvalId) && (a.decision === 'allow' || a.decision === 'deny'));
      break;
    case 'chats.reviewDelete':
    case 'chats.delete':
      if (a.type === 'chats.delete' && a.cleanup !== undefined)
        check(
          !!a.cleanup &&
            typeof a.cleanup.revision === 'string' &&
            /^[a-f0-9]{64}$/.test(a.cleanup.revision) &&
            Array.isArray(a.cleanup.choices) &&
            a.cleanup.choices.length <= 256 &&
            a.cleanup.choices.every(
              (choice) => choice === 'keep' || choice === 'trash' || choice === 'permanent'
            )
        );
      check(
        id(a.chatId) &&
          Array.isArray(a.confirmedIds) &&
          a.confirmedIds.length <= 256 &&
          a.confirmedIds.includes(a.chatId) &&
          a.confirmedIds.every(id) &&
          new Set(a.confirmedIds).size === a.confirmedIds.length
      );
      break;
    case 'artifacts.list':
      break;
    case 'artifacts.draft':
    case 'artifacts.project':
    case 'artifacts.export':
      check(id(a.id) && json(a).length <= 2048);
      check(id(a.chatId) && id(a.line) && Number.isSafeInteger(a.index) && a.index >= 0);
      break;
    case 'artifacts.versions':
    case 'artifacts.save':
      check(id(a.chatId) && id(a.line) && Number.isSafeInteger(a.index) && a.index >= 0);
      break;
    case 'artifacts.read':
    case 'artifacts.remove':
    case 'artifacts.sync':
      check(id(a.chatId) && id(a.id) && json(a).length <= 65536);
      break;
    case 'repo.changes':
    case 'repo.diff':
    case 'repo.files':
    case 'repo.read':
    case 'repo.change':
    case 'repo.revert':
      uuid(a.chatId);
      check(!drop && json(a).length <= 8192);
      if ('offset' in a && a.offset !== undefined)
        check(Number.isSafeInteger(a.offset) && a.offset >= 0);
      if ('scope' in a) check(['working', 'branch', 'turn'].includes(a.scope));
      if (a.type === 'repo.change')
        check(
          a.confirm === true && id(a.revision) && ['stage', 'unstage', 'discard'].includes(a.action)
        );
      if (a.type === 'repo.revert' && a.confirm !== undefined)
        check(a.confirm === true && id(a.revision));
      break;
    case 'awake.reminders':
      check(
        !drop &&
          typeof a.hour === 'boolean' &&
          typeof a.final === 'boolean' &&
          Object.keys(a).length === 3
      );
      break;
    case 'awake.status':
      check(!drop && Object.keys(a).length === 1);
      break;
    case 'awake.change':
      check(!drop && a.confirmed === true && json(a).length <= 256);
      uuid(a.review);
      check(
        a.operation === 'stop'
          ? !('seconds' in a)
          : (a.operation === 'start' || a.operation === 'extend') &&
              [1800, 3600, 14400].includes(a.seconds)
      );
      break;
    case 'terminal.challenge':
    case 'terminal.start':
    case 'terminal.cancel':
      uuid(a.chatId);
      check(!drop && json(a).length <= 1024);
      if (a.type !== 'terminal.challenge')
        check(typeof a.challenge === 'string' && /^[A-Za-z0-9_-]{43}$/.test(a.challenge));
      if (a.type === 'terminal.start')
        check(
          typeof a.publicKey === 'string' &&
            /^[A-Za-z0-9+/]{87}=$/.test(a.publicKey) &&
            typeof a.signature === 'string' &&
            /^[A-Za-z0-9+/]{10,96}={0,2}$/.test(a.signature)
        );
      break;
    case 'terminal.read':
    case 'terminal.control':
    case 'terminal.release':
    case 'terminal.end':
    case 'terminal.write':
      uuid(a.chatId);
      check(!drop && ((a.type === 'terminal.read' && a.tab === undefined) || id(a.tab)));
      if (a.type === 'terminal.write' || a.type === 'terminal.end')
        check(id(a.grant) && Number.isSafeInteger(a.seq) && a.seq > 0);
      if (a.type === 'terminal.read' && a.size !== undefined) {
        check(
          id(a.tab) &&
            !!a.size &&
            Number.isSafeInteger(a.size.cols) &&
            a.size.cols >= 10 &&
            a.size.cols <= 300 &&
            Number.isSafeInteger(a.size.rows) &&
            a.size.rows >= 2 &&
            a.size.rows <= 160
        );
      }
      if (a.type === 'terminal.write')
        check(typeof a.data === 'string' && a.data.length > 0 && a.data.length <= 4096);
      if (a.type === 'terminal.read' && a.since !== undefined)
        check(Number.isSafeInteger(a.since) && a.since >= 0);
      break;
    case 'chat.retain':
    case 'chats.read':
    case 'cancel_turn':
      check(id(a.chatId));
      break;
    case 'workflows.team':
    case 'workflows.status':
      if (a.type === 'workflows.team') {
        fields('runId', 'known');
        uuid(a.runId);
      } else fields('known');
      if (a.known !== undefined)
        check(typeof a.known === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(a.known));
      break;
    case 'chats.list':
    case 'permits.list':
    case 'tasks.list':
    case 'revoke_device':
      break;
    default:
      a satisfies never;
      throw new Error('Unknown remote action.');
  }
  return r;
}
