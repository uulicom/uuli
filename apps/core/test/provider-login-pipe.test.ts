import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { useThrowawayHome } from './home.ts';
const home = join(useThrowawayHome('login-pipe'), 'login');
const started = Promise.withResolvers<PassThrough>();
const aborted = Promise.withResolvers<void>();
function spawnTool(_cli: string, args: string[], options: { signal?: AbortSignal }) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough()
  });
  if (args.includes('login')) {
    options.signal!.addEventListener('abort', () => {
      child.emit('close', null, 'SIGKILL');
      aborted.resolve();
    });
    started.resolve(child.stdin);
  } else
    queueMicrotask(() => {
      child.stdout.write('{"loggedIn":false}');
      child.emit('close', 0);
    });
  return child;
}
mock.module('@uuli/platform', {
  exports: { ...(await import('@uuli/platform')), spawnTool, isSandboxed: () => false }
});

mock.module('#lib/server/homes.ts', {
  exports: {
    ...(await import('#lib/server/homes.ts')),
    interactiveSignIn: () => true,
    readHome: () => home
  }
});
const { POST } = await import('../src/routes/api/connect/+server.ts');
const { loginProgress } = await import('#lib/server/provider-login.ts');
test('interactive login keeps its pipe open until cancellation', async () => {
  const url = new URL('http://127.0.0.1:4611/api/connect');
  const request = new Request(url, {
    method: 'POST',
    headers: { origin: url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ cli: 'claude', profileDir: join(home, '.claude'), interactive: true })
  });
  const { pending } = await (await POST({ url, request } as never)).json();
  assert.ok(pending);
  const pipe = await started.promise;
  try {
    assert.equal(pipe.writableEnded, false);
  } finally {
    loginProgress(pending, true);
    await aborted.promise;
  }
  assert.equal(pipe.writableEnded, true);
});
