// Run on a Dev guest with UULI_PROJECT_HELPER set to its matching native
// desktop executable. No real project, provider or registry is needed.
import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { useThrowawayHome } from './home.ts';

const windows = process.platform === 'win32';
const enabled = !!process.env.UULI_PROJECT_HELPER && (windows || process.platform === 'linux');
const home = realpathSync(useThrowawayHome('guest-auto', { closeMemory: false }));
test(
  'native Auto helper confines a live checkout and its npm lifecycle',
  { skip: !enabled, timeout: 150000 },
  async () => {
    const homes = await import('../src/lib/server/homes.ts');
    mock.module('../src/lib/server/homes.ts', {
      exports: { ...homes, worktreeDesktop: () => true }
    });
    const { runDesktopBox } = await import('../src/lib/server/live/desktop-box.ts');
    const slug = 'guest-0123456789ab';
    const folder = join(home, 'Uuli Worktrees', (windows ? '' : '.') + slug);
    const source = join(home, 'main');
    const reg = join(source, '.git', 'worktrees', (windows ? '' : '-') + slug);
    mkdirSync(folder, { recursive: true });
    mkdirSync(reg, { recursive: true });
    const marker = join(folder, '.git');
    writeFileSync(join(reg, 'gitdir'), marker + '\n');
    writeFileSync(join(reg, 'commondir'), '../..\n');
    writeFileSync(join(reg, 'HEAD'), 'ref: refs/heads/uuli/team/builder\n');
    writeFileSync(marker, 'gitdir: ' + reg + '\n');
    writeFileSync(join(source, 'private'), 'forbidden');
    writeFileSync(
      join(folder, 'package.json'),
      JSON.stringify({
        name: 'guest-auto',
        version: '1.0.0',
        scripts: { postinstall: 'node build.cjs' }
      })
    );
    writeFileSync(
      join(folder, 'build.cjs'),
      [
        "const fs=require('fs');",
        "const deny=f=>{try{f()}catch{return}throw Error('outside checkout')};",
        'deny(()=>fs.writeFileSync(' + JSON.stringify(join(source, 'outside')) + ",'x'));",
        'deny(()=>fs.readFileSync(' + JSON.stringify(join(source, 'private')) + '));',
        'deny(()=>fs.readFileSync(' + JSON.stringify(join(reg, 'HEAD')) + '));',
        "fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/built','yes');"
      ].join('\n')
    );
    const run = (command: string) =>
      runDesktopBox({
        folder,
        argv: ['/bin/bash', '-c', command],
        autoWorktree: true,
        delegated: true,
        ms: 30000,
        signal: new AbortController().signal
      });
    for (const cmd of ['node build.cjs', 'npm install && npx --version']) {
      if (cmd.startsWith('npm')) writeFileSync(join(folder, 'dist/built'), 'pending');
      const result = await run(cmd);
      assert.equal(result.code, 0, JSON.stringify(result));
      assert.equal(readFileSync(join(folder, 'dist/built'), 'utf8'), 'yes');
      assert.ok(!existsSync(join(source, 'outside')));
    }
    assert.ok(existsSync(join(folder, 'package-lock.json')));
    const { reservePreviewPort, claimPreviewPort } =
      await import('../src/lib/server/live/preview-ports.ts');
    const stop = new AbortController();
    const { signal } = stop;
    const port = await reservePreviewPort('proof', signal, () => false);
    assert.ok(port);
    const url = 'http://127.0.0.1:' + port;
    const ready = Promise.withResolvers<void>();
    writeFileSync(
      join(folder, 'serve.cjs'),
      "require('node:http').createServer((_,r)=>r.end(require('node:fs').readFileSync('dist/built'))).listen(+process.env.PORT,'127.0.0.1')"
    );
    const server = runDesktopBox({
      folder,
      argv: ['/bin/bash', '-c', 'node serve.cjs'],
      autoWorktree: true,
      signal,
      preview: {
        workerPreview: true,
        port,
        portClaim: claimPreviewPort('proof', signal, port),
        remaining: () => (signal.aborted ? 0 : 30000),
        onGroup: () => ready.resolve()
      }
    });
    try {
      await Promise.race([
        ready.promise,
        server.then((r) => {
          throw Error(JSON.stringify(r));
        }),
        pause(30000, undefined, { ref: false }).then(() => {
          throw Error('No preview');
        })
      ]);
      assert.equal(await (await fetch(url)).text(), 'yes');
      writeFileSync(join(folder, 'dist/built'), 'fresh');
      assert.equal(await (await fetch(url)).text(), 'fresh');
    } finally {
      stop.abort();
      await server;
    }
    await assert.rejects(fetch(url));
    writeFileSync(join(reg, 'HEAD'), 'ref: refs/heads/main\n');
    assert.equal((await run('node build.cjs')).started, false);
  }
);
