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
  { skip: !enabled, timeout: process.env.UULI_TEST_REGISTRIES === '1' ? 600000 : 150000 },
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
    // Opt in only on a disposable Dev guest. Use public fixture packages
    // and check the installed files again in a separate, offline invocation.
    if (process.env.UULI_TEST_REGISTRIES === '1') {
      const registry = async (cwd: string, command: string, hosts: string[]) => {
        const argv = ['/bin/bash', '-c', command];
        const result = await runDesktopBox({
          folder,
          cwd,
          argv,
          autoWorktree: true,
          delegated: true,
          ms: 90000,
          net: { kind: 'packages', hosts, argv }
        });
        assert.equal(result.code, 0, command + ' ' + JSON.stringify(result));
        return result.out;
      };
      for (const name of ['npm', 'yarn', 'bun', 'pnpm']) {
        const cwd = join(folder, name);
        mkdirSync(cwd);
        writeFileSync(
          join(cwd, 'package.json'),
          JSON.stringify({
            name: 'sample',
            private: true,
            version: '1.0.0',
            dependencies: { 'is-number': '^7.0.0' },
            scripts: { postinstall: "node -e \"require('fs').writeFileSync('installed','ok')\"" }
          })
        );
        await registry(cwd, name + ' install', [
          'registry.npmjs.org:443',
          ...(name === 'yarn' ? ['registry.yarnpkg.com:443'] : [])
        ]);
        assert.equal(readFileSync(join(cwd, 'installed'), 'utf8'), 'ok');
        assert.ok(existsSync(join(cwd, 'node_modules', 'is-number', 'package.json')));
      }
      const pypi = ['pypi.org:443', 'files.pythonhosted.org:443'];
      await registry(folder, 'pip install colorama==0.4.6', pypi);
      await registry(folder, 'uv pip install idna==3.10', pypi);
      const check = await run(
        'python3 -c "import colorama,idna;print(colorama.__version__,idna.__version__)"'
      );
      assert.equal(check.code, 0, JSON.stringify(check));
      assert.match(check.out, /0\.4\.6 3\.10/);
      writeFileSync(
        join(folder, 'Cargo.toml'),
        '[package]\nname="guest_test"\nversion="0.1.0"\nedition="2021"\n[dependencies]\nitoa="1"\n'
      );
      mkdirSync(join(folder, 'src'));
      writeFileSync(
        join(folder, 'src/main.rs'),
        'fn main(){println!("{}",itoa::Buffer::new().format(100));}\n#[test] fn number(){assert_eq!(itoa::Buffer::new().format(1),"1");}'
      );
      const output = await registry(folder, 'cargo run', [
        'index.crates.io:443',
        'static.crates.io:443',
        'crates.io:443'
      ]);
      assert.match(output, /100/);
      const offline = await run('cargo test');
      assert.equal(offline.code, 0, JSON.stringify(offline));
      assert.match(offline.out, /1 passed/);
    }
    writeFileSync(join(reg, 'HEAD'), 'ref: refs/heads/main\n');
    assert.equal((await run('node build.cjs')).started, false);
  }
);
