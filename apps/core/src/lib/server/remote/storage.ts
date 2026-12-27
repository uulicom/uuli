import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { desktopDev } from '../homes.ts';
import { deleteSecret, readSecret, saveSecret } from '../secrets.ts';

const manifest = z.strictObject({ version: z.uuid(), chunks: z.int().min(1).max(64) });
// The Mac Keychain helper limits each command, including escaping, to 4095 bytes.
const CHUNK = process.platform === 'win32' ? 2400 : 3000;

// Sleep and reconnect can create two client objects sharing a profile. Serialize
// both reads and replacements so no reader loses a chunk under its feet.
let queue = Promise.resolve();
function exclusive<T>(work: () => Promise<T>) {
  const done = queue.then(work);
  queue = done.then(
    () => {},
    () => {}
  );
  return done;
}

export function keychain(kind: 'state' | 'tls', profile: string) {
  const account = kind + '.' + z.uuid().parse(profile);
  const service = desktopDev() ? 'ai.uuli.remote.dev' : 'ai.uuli.remote';
  const label = 'Uuli phone connection';
  async function read(name: string) {
    const value = await readSecret({ service, account: name }, { strict: true });
    if (value !== null && typeof value !== 'string') throw Error('Keychain unavailable');
    return value;
  }
  async function write(name: string, value: string) {
    if ((await saveSecret({ service, account: name, label }, value)) !== true)
      throw Error('Could not save phone keys');
  }
  async function current() {
    const raw = await read(account);
    return raw === null ? null : manifest.parse(JSON.parse(raw));
  }
  const part = (version: string, index: number) => `${account}.${version}.${index}`;
  async function discard(version: string, chunks: number) {
    for (let i = 0; i < chunks; i++) {
      await deleteSecret({ service, account: part(version, i) }).catch(() => false);
    }
  }
  // Keep the previous generation readable until every chunk of the next has landed.
  async function replace(state: string) {
    const encoded = Buffer.from(state).toString('base64url');
    const chunks = Math.ceil(encoded.length / CHUNK);
    const version = randomUUID();
    const next = manifest.parse({ version, chunks });
    const previous = await current();
    let count = 0;
    try {
      for (; count < chunks; count++) {
        await write(part(version, count), encoded.slice(count * CHUNK, (count + 1) * CHUNK));
      }
      await write(account, JSON.stringify(next));
    } catch (e) {
      await discard(version, count);
      throw e;
    }
    if (previous) await discard(previous.version, previous.chunks);
  }
  return {
    save(state: string) {
      return exclusive(() => replace(state));
    },
    load() {
      return exclusive(async () => {
        const record = await current();
        if (!record) return null;
        let data = '';
        for (let i = 0; i < record.chunks; i++) {
          const value = await read(part(record.version, i));
          if (!value || !/^[\w-]+$/.test(value)) throw Error('Missing phone keys');
          data += value;
        }
        return Buffer.from(data, 'base64url').toString();
      });
    }
  };
}

// Dev APNs addresses belong to one pairing. Never persist Live Activity tokens.
export function pushKeychain(profile: string) {
  const prefix = 'push.' + z.uuid().parse(profile) + '.';
  const key = (id: string) => ({
    service: 'ai.uuli.remote.dev',
    account: prefix + z.uuid().parse(id)
  });
  return {
    read(id: string) {
      return exclusive(async () => {
        const value = await readSecret(key(id), { strict: true });
        if (value !== null && typeof value !== 'string') throw Error();
        return value;
      });
    },
    write(id: string, value?: string) {
      return exclusive(async () => {
        const entry = key(id);
        if (value === undefined) {
          if (
            (await deleteSecret(entry)) !== true &&
            (await readSecret(entry, { strict: true })) !== null
          )
            throw Error();
        } else if (
          (await saveSecret({ ...entry, label: 'Uuli Dev phone notifications' }, value)) !== true
        )
          throw Error();
      });
    }
  };
}
