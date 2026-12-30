import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as platform from '@uuli/platform';
import { useThrowawayHome } from './home.ts';
const home = useThrowawayHome('preview-shutdown');
test('shutdown waits for a Linux preview to stop and remove its temporary project', async (t) => {
  const folder = join(home, 'garden');
  mkdirSync(folder);
  const started = Promise.withResolvers<string>();
  const child = Object.assign(new EventEmitter(), {
    pid: 123456789,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough()
  });
  const homes = await import('#lib/server/homes.ts');
  mock.module('#lib/server/homes.ts', { exports: { ...homes, worktreeDesktop: () => true } });
  mock.module('@uuli/platform', {
    exports: {
      ...platform,
      startProjectBox: (root: string) => {
        started.resolve(root);
        return child;
      }
    }
  });
  const { runDesktopBox } = await import('#lib/server/live/desktop-box.ts');
  const { shutdownPreviews } = await import('#lib/server/live/preview-process.ts');
  const saved = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  t.after(() => Object.defineProperty(process, 'platform', saved));
  process.env.UULI_PROJECT_HELPER = process.execPath;
  const kill = t.mock.method(process, 'kill', () => {
    setImmediate(() => child.emit('close', null, 'SIGKILL'));
    return true;
  });
  const exits = process.listenerCount('exit');
  const run = runDesktopBox({
    folder,
    argv: ['/bin/bash', '-c', 'node serve.cjs'],
    preview: { port: 4751, remaining: () => 30000, onGroup: () => {} }
  });
  try {
    const root = await Promise.race([
      started.promise,
      run.then((r) => assert.fail(JSON.stringify(r)))
    ]);
    await shutdownPreviews();
    assert.deepEqual(kill.mock.calls[0]?.arguments, [-child.pid, 'SIGKILL']);
    assert.equal(existsSync(root), false);
    assert.equal(process.listenerCount('exit'), exits);
  } finally {
    child.emit('close', null, 'SIGKILL');
    await run;
  }
});
