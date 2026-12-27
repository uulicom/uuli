import * as etsi from './etsi.ts';
import {
  bytes,
  check,
  digest,
  encode,
  json,
  b64,
  random,
  samePeer,
  session,
  sign,
  TTL,
  validatePeer,
  verify,
  type Keys,
  type Signed
} from './crypto.ts';
import type { Peer } from './api.ts';
type Offer = { peer: Peer; accountId?: string; nonce: string; expiresAt: number };
type Hello = {
  peer: Peer;
  to: string;
  suite: string;
  etsiKey: string;
  commit: string;
  expiresAt: number;
  invite?: string;
};
type Reply = { suite: string; peer: Peer; to: string; hello: string; encapsulation: string };
// The QR is the out-of-band root of trust. Carry fingerprints instead of
// the large public keys, then authenticate the full keys in the signed reply.
function compact(peer: Peer): Peer {
  return {
    deviceId: peer.deviceId,
    label: peer.label,
    direct: peer.direct,
    identityPubKey: digest(bytes(peer.identityPubKey, 1984)),
    dhPubKey: digest(bytes(peer.dhPubKey, 1216))
  };
}
export function offer(peer: Peer, accountId?: string) {
  const nonce = random(),
    expiresAt = Date.now() + TTL;
  const payload = JSON.stringify({ version: 4, peer: compact(peer), accountId, nonce, expiresAt });
  return { peer, accountId, nonce, expiresAt, qr: JSON.stringify({ payload }) };
}
export function scan(qr: string, accountId?: string) {
  check(qr.length < 4096);
  const value: Offer & { version: number } = JSON.parse(JSON.parse(qr).payload);
  check(value.version === 4);
  validatePeer(value.peer, true);
  bytes(value.nonce, 32);
  check(value.expiresAt > Date.now() && value.expiresAt <= Date.now() + 2 * TTL);
  if (value.accountId) check(value.accountId === accountId);
  return value;
}

// Commit before the desktop chooses its ephemeral key. Reveal only after its signed reply.
export function initiate(keys: Keys, me: Peer, peer: Peer, invite?: string, scanned = false) {
  const { secretKey, publicKey } = etsi.keygen(),
    reveal = random();
  const payload: Hello = {
    peer: me,
    to: peer.deviceId,
    suite: etsi.suite,
    etsiKey: b64(publicKey),
    commit: digest(encode(reveal)),
    expiresAt: Date.now() + TTL,
    invite: scanned ? digest(bytes(invite!, 32)) : invite
  };
  const hello = sign(keys, 'hello', payload);
  return {
    peer,
    hello,
    expiresAt: payload.expiresAt,
    reveal,
    destroy() {
      secretKey.fill(0);
    },
    finish(signed: Signed) {
      const expected: Peer = scanned ? JSON.parse(signed.payload).peer : peer;
      validatePeer(expected);
      if (scanned) check(samePeer(compact(expected), peer));
      const reply = verify<Reply>(expected, 'reply', signed);
      check(
        reply.suite === etsi.suite &&
          samePeer(reply.peer, expected) &&
          reply.to === me.deviceId &&
          reply.hello === digest(json(hello)) &&
          Date.now() < payload.expiresAt
      );
      validatePeer(reply.peer);
      let shared;
      try {
        shared = etsi.decapsulate(bytes(reply.encapsulation, 1120), secretKey, 'session');
      } finally {
        secretKey.fill(0);
      }
      return {
        peer: reply.peer,
        channel: session(me.deviceId, peer.deviceId, shared, digest(json([hello, signed])), true)
      };
    }
  };
}
export function answer(
  keys: Keys,
  me: Peer,
  from: string,
  hello: Signed,
  known: Peer | undefined,
  invitation?: Offer
) {
  const message: Hello = JSON.parse(hello.payload);
  const peer = message.peer;
  validatePeer(peer);
  check(peer.deviceId === from && message.to === me.deviceId);
  verify(known ?? peer, 'hello', hello);
  check(message.expiresAt > Date.now() && message.expiresAt <= Date.now() + TTL * 2);
  if (known) check(samePeer(known, peer));
  else {
    check(invitation && Date.now() < invitation.expiresAt);
    check(message.invite === digest(bytes(invitation.nonce, 32)) || message.invite === 'directory');
  }
  check(message.suite === etsi.suite);
  const { cipherText, sharedSecret } = etsi.encapsulate(bytes(message.etsiKey, 1216), 'session');
  const reply = sign(keys, 'reply', {
    suite: etsi.suite,
    peer: me,
    to: from,
    hello: digest(json(hello)),
    encapsulation: b64(cipherText)
  } satisfies Reply);
  const channel = session(me.deviceId, from, sharedSecret, digest(json([hello, reply])), false);
  return { peer, reply, channel, commit: message.commit, expiresAt: message.expiresAt };
}
