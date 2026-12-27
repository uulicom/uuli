import { createCipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import type { AlertRoute, Peer } from '@uuli/remote-protocol';
import type { AlertTransport } from './alerts.ts';

type Store = {
  read(id: string): Promise<string | null>;
  write(id: string, value?: string): Promise<void>;
};
// Only store fingerprints alongside the token so the record fits one credential.
const fingerprint = (value: string) => createHash('sha256').update(value).digest('base64url');
const address = (peer: Peer, token: string, key?: string) =>
  JSON.stringify([
    fingerprint(peer.identityPubKey),
    fingerprint(peer.dhPubKey),
    token,
    ...(key ? [key] : [])
  ]);

function seal(key: string, route: AlertRoute, details: { title: string; body: string }) {
  const text = Buffer.from(JSON.stringify(details));
  if (text.length > 512) return;
  const padded = Buffer.alloc(512, 32);
  text.copy(padded);
  // Keep the fixed envelope size. Derive a one-use key for this route and salt.
  const salt = randomBytes(12);
  const aad = Buffer.from('uuli-preview-v3:' + route.handle + ':' + route.group);
  const material = new Uint8Array(hkdfSync('sha256', Buffer.from(key, 'hex'), salt, aad, 32));
  const nonce = Buffer.alloc(12);
  const cipher = createCipheriv('chacha20-poly1305', material, nonce, {
    authTagLength: 16
  });
  material.fill(0);
  cipher.setAAD(aad, {
    plaintextLength: 512
  });
  return Buffer.concat([salt, cipher.update(padded), cipher.final(), cipher.getAuthTag()]).toString(
    'base64'
  );
}

export function devPush(
  peers: () => Peer[],
  send: (body: Uint8Array, valid: () => boolean) => Promise<void>,
  fallback?: AlertTransport,
  store?: Store,
  trace?: AlertTransport['trace']
): AlertTransport {
  const tokens = new Map<string, string>();
  const keys = new Map<string, string>();
  const tests = new Map<string, number>();
  const status = new Map<string, string>();
  const changed = new Map<string, symbol>();
  async function restore(id: string) {
    if (!store || changed.has(id) || tokens.has(id)) return;
    const peer = peers().find((p) => p.deviceId === id);
    if (!peer) throw Error();
    const saved = await store.read(id);
    if (changed.has(id) || !saved) return;
    const [, , token, key] = JSON.parse(saved);
    if (key !== undefined && (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)))
      throw Error();
    if (
      typeof token !== 'string' ||
      !/^(?:[0-9a-f]{2}){32,512}$/.test(token) ||
      saved !== address(peer, token, key) ||
      !peers().some((p) => p.deviceId === id && address(p, token, key) === saved)
    )
      throw Error();
    if (key) keys.set(id, key);
    else keys.delete(id);
    tokens.set(id, token);
    trace?.(id, 'registration restored');
  }
  async function post(
    id: string,
    store: Map<string, string>,
    data: { kind: string; approvals?: number; preview?: string }
  ) {
    const revision = changed.get(id);
    const token = store.get(id);
    const valid = () =>
      revision === changed.get(id) &&
      !!token &&
      store.get(id) === token &&
      peers().some((p) => p.deviceId === id);
    if (!valid()) throw Error();
    trace?.(id, data.kind + ' → Worker');
    try {
      await send(Buffer.from(JSON.stringify({ ...data, token })), valid);
      trace?.(id, data.kind + ' accepted by APNs');
    } catch (error) {
      const code =
        error instanceof Error && /^Phone service unavailable [45][0-9]{2}$/.test(error.message)
          ? error.message.slice(-3)
          : undefined;
      trace?.(id, data.kind + ' delivery request failed' + (code ? ' HTTP ' + code : ''));
      if ((code === '410' || code === '422') && valid()) {
        if (store === status) status.delete(id);
        else await clear(id);
      }
      throw error;
    }
  }
  async function clear(id: string) {
    changed.set(id, Symbol());
    tokens.delete(id);
    keys.delete(id);
    status.delete(id);
    await store?.write(id);
    trace?.(id, 'registration cleared');
  }
  return {
    peers,
    trace,
    sandbox: {
      async register(id, token, key) {
        const change = Symbol();
        changed.set(id, change);
        if (token) {
          const peer = peers().find((p) => p.deviceId === id);
          if (!peer) throw Error();
          if (key && !/^[0-9a-f]{64}$/.test(key)) throw Error();
          if (store && (tokens.get(id) !== token || keys.get(id) !== key)) {
            tokens.delete(id);
            keys.delete(id);
            await store.write(id, address(peer, token, key));
            if (
              changed.get(id) !== change ||
              !peers().some(
                (p) => p.deviceId === id && address(p, token, key) === address(peer, token, key)
              )
            )
              throw Error();
          }
          if (key) keys.set(id, key);
          else keys.delete(id);
          tokens.set(id, token);
          trace?.(id, 'registered');
        } else {
          await clear(id);
        }
      },
      async test(id) {
        if (!tokens.has(id) || (tests.get(id) ?? 0) > Date.now()) throw Error();
        tests.set(id, Date.now() + 30000);
        await post(id, tokens, { kind: 'test' });
      },
      track(id, token) {
        if (!tokens.has(id)) throw Error();
        status.set(id, token);
      },
      update(id, approvals) {
        return post(id, status, {
          kind: approvals === null ? 'end' : 'update',
          approvals: approvals ?? 0
        });
      }
    },
    async send(id, kind, route, details) {
      await restore(id);
      if (tokens.has(id)) {
        const key = keys.get(id),
          revision = changed.get(id);
        let preview: string | undefined;
        if (key && details) {
          try {
            const content = await details();
            if (content) preview = seal(key, route, content);
          } catch {
            /* Generic fallback only. */
          }
        }
        if (revision !== changed.get(id)) throw Error();
        return post(id, tokens, { kind, ...route, preview });
      }
      trace?.(id, fallback ? 'relay fallback' : 'no registration');
      if (fallback) await fallback.send(id, kind, route);
      else if (store) throw Error();
    }
  };
}
