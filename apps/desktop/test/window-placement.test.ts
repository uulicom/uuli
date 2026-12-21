import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
test(
  'voice controls share layout and honor focus, window buttons and cancellation',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-window-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // The Rust app links this object without Clang's availability runtime.
    const object = join(dir, 'window.o');
    execFileSync('/usr/bin/clang', [
      '-fobjc-arc',
      '-fblocks',
      '-mmacosx-version-min=13.0',
      '-c',
      fileURLToPath(new URL('../src-tauri/src/pill/window.m', import.meta.url)),
      '-o',
      object
    ]);
    assert.doesNotMatch(
      execFileSync('/usr/bin/nm', ['-u', object], { encoding: 'utf8' }),
      /___isPlatformVersionAtLeast/
    );
    const binary = join(dir, 'placement');
    execFileSync('/usr/bin/clang', [
      '-fobjc-arc',
      '-fblocks',
      '-mmacosx-version-min=13.0',
      fileURLToPath(new URL('./window-placement.m', import.meta.url)),
      '-framework',
      'AppKit',
      '-framework',
      'ApplicationServices',
      '-framework',
      'Carbon',
      '-o',
      binary
    ]);
    execFileSync(binary, { timeout: 5000 });
  }
);
