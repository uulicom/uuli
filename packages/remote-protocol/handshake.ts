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
export function offer(keys: Keys, peer: Peer, accountId?: string) {
  const value: Offer = { peer, accountId, nonce: random(), expiresAt: Date.now() + TTL };
  return { ...value, qr: JSON.stringify(sign(keys, 'offer', value)) };
}
export function scan(qr: string, accountId?: string) {
  check(qr.length < 4096);
  const signed: Signed = JSON.parse(qr);
  const value: Offer = JSON.parse(signed.payload);
  validatePeer(value.peer);
  verify(value.peer, 'offer', signed);
  bytes(value.nonce, 32);
  check(value.expiresAt > Date.now() && value.expiresAt <= Date.now() + 2 * TTL);
  if (value.accountId) check(value.accountId === accountId);
  return value;
}

// Commit before the desktop chooses its ephemeral key. Reveal only after its signed reply.
export function initiate(keys: Keys, me: Peer, peer: Peer, invite?: string) {
  const { secretKey, publicKey } = etsi.keygen(),
    reveal = random();
  const payload: Hello = {
    peer: me,
    to: peer.deviceId,
    suite: etsi.suite,
    etsiKey: b64(publicKey),
    commit: digest(encode(reveal)),
    expiresAt: Date.now() + TTL,
    invite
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
      const reply = verify<Reply>(peer, 'reply', signed);
      check(
        reply.suite === etsi.suite &&
          samePeer(reply.peer, peer) &&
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
    check(message.invite === invitation.nonce || message.invite === 'directory');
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
