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
