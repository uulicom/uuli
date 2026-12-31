import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('preview-login');
const { previewIssuer, disposableLogin } = await import('#lib/server/preview-login.ts');
const { lock, startSignIn } = await import('#lib/server/sign-in.ts');
const port = 4905;
const issuer = previewIssuer(port)!;
const tmp = '/tmp/uuli-box/run-Abc123/';
const env = {
  TMPDIR: tmp,
  HOME: tmp + 'home',
  UULI_HOME: tmp + 'preview-data',
  PORT: String(port),
  UULI_PREVIEW_VERIFIER: issuer.verifier
};
const url = 'http://127.0.0.1:4905/people';
function page(proof: string, cookie?: string, method = 'GET', target = url) {
  return {
    url: new URL(target),
    request: new Request(target, {
      method,
      headers: { host: '127.0.0.1:4905', 'x-uuli-preview': proof }
    }),
    cookies: { get: () => cookie }
  };
}
test('inspection and the pane need distinct grants to the same disposable launch', async () => {
  await startSignIn({ env, port });
  const head = issuer.issue('HEAD', url)!;
  assert.equal(lock(page(head))?.status, 401);
  assert.equal(lock(page(head, undefined, 'HEAD'))?.status, 204);
  for (let i = 0; i < 2; i++) {
    const proof = issuer.issue('GET', url)!;
    assert.equal(lock(page(proof, undefined, 'GET', url + '/other'))?.status, 401);
    const redirect = lock(page(proof))!;
    assert.equal(redirect.status, 303);
    assert.equal(redirect.headers.get('location'), '/people');
    assert.equal(lock(page(proof))?.status, 401);
    const cookie = redirect.headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    assert.equal(lock(page('', cookie.split(';')[0].split('=')[1])), null);
  }
  assert.equal(lock(page(previewIssuer(port)!.issue('GET', url)!))?.status, 401);
});
test('a shell, shared profile or reserved port cannot receive disposable grants', () => {
  for (const change of [
    { UULI_APP: '1' },
    { UULI_HOME: '/other' },
    { VITE_UULI_DESKTOP_DEV: 'daily' },
    { HOME: '/other' }
  ])
    assert.equal(disposableLogin(port, { ...env, ...change }), undefined);
  for (const n of [4600, 4610, 4611]) assert.equal(previewIssuer(n), undefined);
  assert.equal(issuer.issue('GET', 'http://127.0.0.1:4610/people'), undefined);
});
