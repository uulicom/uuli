import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test(
  'the Mac cache compiles an empty project once and never receives real shell outputs',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'mac-dependencies-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const script = fileURLToPath(new URL('../scripts/mac-dependencies.sh', import.meta.url));
    const env = { RUNNER_TEMP: root, PATH: root + ':/usr/bin:/bin' };
    writeFileSync(
      join(root, 'cargo'),
      `#!/bin/bash
set -eu
test "$1" = clean
mv target/uuli ../discarded
`,
      { mode: 0o755 }
    );
    for (const name of ['first', 'second']) {
      const cwd = join(root, name);
      const shell = join(cwd, 'apps/desktop/src-tauri');
      mkdirSync(join(shell, 'src'), { recursive: true });
      writeFileSync(join(shell, 'src/main.rs'), 'real code');
      for (const file of ['Cargo.toml', 'Cargo.lock', 'tauri.conf.json'])
        writeFileSync(join(shell, file), 'placeholder');
      if (name === 'first') {
        mkdirSync(join(cwd, 'node_modules/.bin'), { recursive: true });
        writeFileSync(
          join(cwd, 'node_modules/.bin/tauri'),
          `#!/bin/bash
set -eu
cd src-tauri
test "$(cat src/main.rs)" = "fn main() {}"
test "$(cat build.rs)" = "fn main() {}"
mkdir target
touch target/uuli
echo dependency > target/lib
`,
          { mode: 0o755 }
        );
      }
      assert.throws(
        () =>
          execFileSync('bash', [script], {
            cwd,
            env: { ...env, SCOPED_TOKEN: 'forbidden' },
            stdio: 'pipe'
          }),
        /credentials/
      );
      execFileSync('bash', [script], { cwd, env });
      assert.equal(existsSync(join(shell, 'target/uuli')), false);
      assert.equal(readFileSync(join(shell, 'target/lib'), 'utf8').trim(), 'dependency');
      writeFileSync(join(shell, 'target/lib'), 'private build output');
      writeFileSync(join(shell, 'target/uuli'), 'real shell');
    }
  }
);
