import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import * as homes from '#lib/server/homes.ts';

useThrowawayHome('oauth-callback');
let system: NodeJS.Platform = 'linux';
let env: NodeJS.ProcessEnv = {};
let production = false;
mock.module('#lib/server/homes.ts', {
  exports: {
    ...homes,
    macDesktop: () => false,
    installedWindows: () => homes.installedWindows(env, system, production),
    accountDesktop: () => homes.accountDesktop(env, system, production, !production)
  }
});
const { handle } = await import('../src/hooks.server.ts');
// The hooks start a workflow scan. Let it finish before these short tests close memory.
const { queueIdle } = await import('#lib/server/workflows/runner.ts');
for (let i = 0; i < 400 && !queueIdle(); i++) await delay(10);
assert.ok(queueIdle(), 'Startup workflow scan did not finish');

const url = new URL('http://127.0.0.1:4600/api/connections/callback');
async function request(host = url.host, method = 'GET') {
  return handle({
    event: {
      url,
      request: new Request(url, { method, headers: { host } }),
      cookies: { get: () => undefined }
    },
    resolve: async () => new Response('unexpected')
  } as unknown as Parameters<typeof handle>[0]);
}
for (const os of ['linux', 'win32'] as const) {
  test('OAuth callback checks state outside the window on ' + os, async () => {
    system = os;
    production = os === 'linux';
    env = {
      UULI_APP: '1',
      UULI_RESOURCES: '/app',
      UULI_HOME: '/sample',
      ...(!production ? { VITE_UULI_DESKTOP_DEV: 'daily' } : {})
    };
    assert.equal((await request('foreign.example')).status, 403);
    assert.equal((await request(url.host, 'POST')).status, 401);
    const response = await request();
    assert.equal(response.status, 400);
    assert.equal(await response.text(), 'Sign in again in Uuli.');
  });
}
test('browser development keeps the window lock', async () => {
  env = {};
  assert.equal((await request()).status, 401);
});
