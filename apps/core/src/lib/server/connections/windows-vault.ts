// Windows allows 2,560 bytes per generic credential. OAuth can return a
// longer token plus refresh and client details. All parts stay in Credential
// Manager, under this account only. The hub serializes changes per account.
import type { SecretId } from '@uuli/platform';
import { randomUUID } from 'node:crypto';
import { CredentialStoreUnavailable, readSecret, saveSecret, deleteSecret } from '../secrets.ts';

const LIMIT = 2560;
const CHUNK = 1800; // 2,400 base64 characters, plus the revision and separator
const MAX_PARTS = 32;
const PREFIX = 'uuli:v1:';
type Key = SecretId & { label: string };
type Slot = 'a' | 'b';

export class CredentialTooLarge extends Error {}

function part(key: Key, slot: Slot, i: number): Key {
  return { ...key, account: key.account + '.' + slot + '.' + i };
}

function unavailable(): never {
  throw new CredentialStoreUnavailable('Credential Manager unavailable');
}

async function get(key: Key) {
  const raw = await readSecret(key, { strict: true }).catch(unavailable);
  if (raw !== null && typeof raw !== 'string') unavailable();
  return raw;
}

async function put(key: Key, value: string) {
  if ((await saveSecret(key, value).catch(unavailable)) !== true)
    throw new CredentialStoreUnavailable('Could not store the sign-in');
}

async function drop(key: Key) {
  if ((await get(key)) !== null && (await deleteSecret(key).catch(unavailable)) !== true)
    throw new CredentialStoreUnavailable('Could not remove the sign-in');
}

function header(value: string | null) {
  if (!value?.startsWith(PREFIX)) return null;
  const [slot, revision, n, ...extra] = value.slice(PREFIX.length).split(':');
  const size = Number(n);
  if (
    (slot !== 'a' && slot !== 'b') ||
    !/^[a-f0-9-]{36}$/.test(revision) ||
    !Number.isInteger(size) ||
    size <= LIMIT ||
    size > CHUNK * MAX_PARTS ||
    extra.length
  )
    throw Error('Incomplete sign-in');
  return { slot: slot as Slot, revision, size, count: Math.ceil(size / CHUNK) };
}

export async function readWindowsVault(key: Key) {
  const raw = await get(key);
  const parts = header(raw);
  if (!parts) return raw;
  const buffers: Buffer[] = [];
  for (let i = 0; i < parts.count; i++) {
    const chunk = await get(part(key, parts.slot, i));
    const prefix = parts.revision + ':';
    if (!chunk?.startsWith(prefix)) throw Error('Incomplete sign-in');
    const bytes = Buffer.from(chunk.slice(prefix.length), 'base64');
    if (bytes.length !== Math.min(CHUNK, parts.size - i * CHUNK)) throw Error('Incomplete sign-in');
    buffers.push(bytes);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(buffers));
}

async function clear(key: Key, slot: Slot, count: number) {
  for (let i = 0; i < count; i++) await drop(part(key, slot, i));
}

export async function saveWindowsVault(key: Key, json: string) {
  const bytes = Buffer.from(json, 'utf8');
  if (bytes.length > CHUNK * MAX_PARTS) throw new CredentialTooLarge();
  const old = header(await get(key));
  // Small accounts keep the ordinary, single-entry JSON format.
  if (bytes.length <= LIMIT) await put(key, json);
  else {
    // Write a complete new set before changing the pointer. A refused
    // refresh leaves the previous login usable. Never mix revisions.
    const slot = old?.slot === 'a' ? 'b' : 'a';
    const revision = randomUUID();
    const pointer = PREFIX + [slot, revision, bytes.length].join(':');
    let n = 0;
    let switching = false;
    try {
      for (let start = 0; start < bytes.length; start += CHUNK) {
        const payload = bytes.subarray(start, start + CHUNK).toString('base64');
        await put(part(key, slot, n++), revision + ':' + payload);
      }
      switching = true;
      await put(key, pointer);
    } catch (cause) {
      // A timeout can follow a successful write. Never erase the active set.
      if (!switching || (await get(key)) !== pointer) {
        await clear(key, slot, n);
        throw cause;
      }
    }
  }
  if (old) await clear(key, old.slot, old.count);
}

export async function removeWindowsVault(key: Key) {
  // A crash during a refresh could leave an unreferenced part. The fixed
  // names let us remove both sets without enumerating the user's other keys.
  for (const slot of ['a', 'b'] as const) await clear(key, slot, MAX_PARTS);
  await drop(key);
}
