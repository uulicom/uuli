// ETSI TS 103 744 V1.2.2, sections 7.7.2 and 8.2.
// Both wire messages encode X25519 first, followed by ML-KEM-768.
import { x25519 } from '@noble/curves/ed25519.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { concatBytes, randomBytes } from '@noble/hashes/utils.js';

export const suite = 'ETSI-103744-1.2.2-CatKDF-HKDF-SHA256-X25519-MLKEM768';
export const seedSize = 96;
type Use = 'session' | 'drop' | 'box';

function sized(value: Uint8Array, size: number) {
  if (value.length !== size) throw Error('Invalid hybrid key size');
  return value;
}

// Section 7.2.3 uses 32-bit big-endian octet lengths, including for info.
function field(value: Uint8Array) {
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, value.length);
  return concatBytes(length, value);
}

function combine(ec: Uint8Array, pq: Uint8Array, ma: Uint8Array, mb: Uint8Array, use: Use) {
  const secret = concatBytes(ec, pq);
  try {
    const info = new TextEncoder().encode('uuli/4/' + use + '/' + suite);
    const context = sha256(concatBytes(field(info), field(ma), field(mb)));
    // Sections 7.4.2 and 8.2.3. No PSK, absent label, 32-byte output.
    return hkdf(sha256, secret, new Uint8Array(32), context, 32);
  } finally {
    secret.fill(0);
  }
}

function expand(seed: Uint8Array) {
  sized(seed, seedSize);
  const ec = seed.subarray(0, 32);
  const pq = ml_kem768.keygen(seed.subarray(32));
  return { ec, pq: pq.secretKey, publicKey: concatBytes(x25519.getPublicKey(ec), pq.publicKey) };
}

export function getPublicKey(seed: Uint8Array) {
  const pair = expand(seed);
  pair.pq.fill(0);
  return pair.publicKey;
}
export function keygen() {
  const secretKey = randomBytes(seedSize);
  return { secretKey, publicKey: getPublicKey(secretKey) };
}
export function encapsulate(ma: Uint8Array, use: Use) {
  sized(ma, 1216);
  const pair = x25519.keygen();
  let ec, pq;
  try {
    ec = x25519.getSharedSecret(pair.secretKey, ma.subarray(0, 32));
    pq = ml_kem768.encapsulate(ma.subarray(32));
    const cipherText = concatBytes(pair.publicKey, pq.cipherText);
    return { cipherText, sharedSecret: combine(ec, pq.sharedSecret, ma, cipherText, use) };
  } finally {
    pair.secretKey.fill(0);
    ec?.fill(0);
    pq?.sharedSecret.fill(0);
  }
}
export function decapsulate(mb: Uint8Array, seed: Uint8Array, use: Use) {
  sized(mb, 1120);
  const pair = expand(seed);
  let ec, pq;
  try {
    ec = x25519.getSharedSecret(pair.ec, mb.subarray(0, 32));
    pq = ml_kem768.decapsulate(mb.subarray(32), pair.pq);
    return combine(ec, pq, pair.publicKey, mb, use);
  } finally {
    pair.pq.fill(0);
    ec?.fill(0);
    pq?.fill(0);
  }
}
