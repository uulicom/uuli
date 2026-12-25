import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, linkSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const dir = realpathSync(useThrowawayHome('desktop-box'));
const { desktopBoxAvailable, snapshotProject, packageCommand, reviewedCommand } =
  await import('../src/lib/server/live/desktop-box.ts');
const { relay, relaySource, desktopPreviewOwned } =
  await import('../src/lib/server/live/desktop-relay.ts');

test('no desktop helper means no fallback to an unrestricted shell', () => {
  const original = process.env.UULI_PROJECT_HELPER;
  try {
    delete process.env.UULI_PROJECT_HELPER;
    assert.equal(desktopBoxAvailable(), false);
    assert.equal(
      reviewedCommand(['/bin/bash', '--noprofile', '--norc', '-c', 'npm test']),
      'npm test'
    );
    assert.equal(reviewedCommand(['/bin/bash', '-c', 'npm test']), 'npm test');
    assert.equal(reviewedCommand(['npm', 'test;echo']), undefined);
  } finally {
    if (original) process.env.UULI_PROJECT_HELPER = original;
  }
});

test('only reviewed script entries and ordinary files reach the disposable copy', async () => {
  const source = join(dir, 'login', 'repo');
  const dest = join(dir, 'project');
  const bin = join(source, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(source, '.git'));
  for (const file of ['.env', 'identity.pem', 'api.pfx', '.git/config', 'node_modules/tool.js'])
    writeFileSync(join(source, file), 'x');
  writeFileSync(
    join(source, 'package.json'),
    JSON.stringify({
      scripts: {
        test: 'node test.js',
        pretest: 'echo surprise',
        build: 'node build.js',
        dev: 'tool'
      }
    })
  );
  linkSync(join(source, '.env'), join(source, 'link'));
  if (process.platform !== 'win32') {
    symlinkSync('../tool.js', join(bin, 'tool'));
    symlinkSync('../../.env', join(bin, 'bad'));
    symlinkSync(dir, join(source, 'outside'));
  }
  await snapshotProject(source, dest);
  for (const file of [
    '.env',
    'identity.pem',
    'api.pfx',
    '.git',
    'link',
    'outside',
    'node_modules/.bin/bad'
  ])
    assert.equal(existsSync(join(dest, file)), false);
  if (process.platform !== 'win32')
    assert.equal(
      realpathSync(join(dest, 'node_modules', '.bin', 'tool')),
      join(dest, 'node_modules', 'tool.js')
    );
  assert.equal(await packageCommand(dest, 'npm test'), 'node test.js');
  assert.equal(await packageCommand(dest, 'npm run build'), 'node build.js');
  assert.equal(await packageCommand(dest, 'npm run dev -- --port 5173'), 'tool --port 5173');
  await assert.rejects(packageCommand(dest, 'npm run missing'));
  await assert.rejects(snapshotProject(source, join(source, 'nested')));
});

test(
  'only the host owns the HTTP listener and releases it when the preview stops',
  { timeout: 10000 },
  async () => {
    const check = createServer().listen(0, '127.0.0.1');
    await once(check, 'listening');
    const address = check.address();
    assert.ok(address && typeof address !== 'string');
    const port = address.port;
    await new Promise<void>((resolve) => check.close(() => resolve()));
    const child = spawn(
      process.execPath,
      ['-e', relaySource + '\nhttp.createServer((req,res)=>res.end("ready")).listen(port)'],
      { env: { PORT: String(port) }, windowsHide: true, stdio: 'pipe' }
    );
    let ready!: (id: number) => void;
    const group = new Promise<number>((resolve) => {
      ready = resolve;
    });
    const disconnect = relay(
      child,
      port,
      ready,
      () => {},
      () => child.kill()
    );
    let id = 0;
    try {
      id = await Promise.race([
        group,
        once(child, 'exit').then(() => {
          throw Error('preview exited');
        })
      ]);
      assert.equal(desktopPreviewOwned(id, port), true);
      assert.equal(desktopPreviewOwned(id, port + 1), false);
      assert.equal(
        await (
          await fetch('http://127.0.0.1:' + port, { signal: AbortSignal.timeout(3000) })
        ).text(),
        'ready'
      );
    } finally {
      disconnect();
      child.kill();
    }
    assert.equal(desktopPreviewOwned(id, port), false);
  }
);
