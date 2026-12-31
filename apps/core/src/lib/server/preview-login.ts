import { createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { join } from 'node:path';
import { localPreviewUrl } from '../chats/development.ts';

const reserved = (port: number) => [4600, 4610, 4611].includes(port);
const message = (method: string, url: string, stamp: string) =>
  Buffer.from(['uuli-disposable-preview-v1', method, url, stamp].join('\n'));

// Only a public verification key goes to the disposable server.
export function previewIssuer(port: number) {
  if (reserved(port) || !localPreviewUrl(port)) return;
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    verifier: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    issue(method: 'HEAD' | 'GET', url: string) {
      if (localPreviewUrl(port, url) !== url) return;
      const stamp = String(Date.now() + 10000) + '.' + randomUUID();
      return (
        stamp + '.' + sign(null, message(method, url, stamp), privateKey).toString('base64url')
      );
    }
  };
}

export function disposableLogin(port: number, env: NodeJS.ProcessEnv) {
  const tmp = env.TMPDIR;
  if (
    !env.UULI_PREVIEW_VERIFIER ||
    !tmp ||
    !/\/uuli-box\/run-[A-Za-z0-9]+\/$/.test(tmp) ||
    env.HOME !== join(tmp, 'home') ||
    env.UULI_HOME !== join(tmp, 'preview-data') ||
    env.UULI_APP ||
    env.VITE_UULI_DESKTOP_DEV ||
    env.UULI_RESOURCES ||
    reserved(port) ||
    String(port) !== env.PORT ||
    !localPreviewUrl(port)
  )
    return;
  const key = createPublicKey({
    key: Buffer.from(env.UULI_PREVIEW_VERIFIER, 'base64url'),
    format: 'der',
    type: 'spki'
  });
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Unsupported preview verifier.');
  const used = new Map<string, number>();
  return (request: Request) => {
    const proof = request.headers.get('x-uuli-preview');
    if (
      !proof ||
      !/^[0-9]{13}\.[a-f0-9-]{36}\.[\w-]{86}$/.test(proof) ||
      !['HEAD', 'GET'].includes(request.method) ||
      request.headers.get('host') !== '127.0.0.1:' + port ||
      localPreviewUrl(port, request.url) !== request.url
    )
      return false;
    const [expiry, nonce, signature] = proof.split('.');
    const now = Date.now();
    if (Number(expiry) <= now || Number(expiry) > now + 10000 || used.has(nonce)) return false;
    if (
      !verify(
        null,
        message(request.method, request.url, expiry + '.' + nonce),
        key,
        Buffer.from(signature, 'base64url')
      )
    )
      return false;
    for (const [id, end] of used) if (end <= now) used.delete(id);
    used.set(nonce, Number(expiry));
    return true;
  };
}
