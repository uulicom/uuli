import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test(
  'drawings follow live titles but stop at a different tab, window or frame',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-target-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const binary = join(dir, 'drawing-target');
    execFileSync('/usr/bin/clang', [
      '-fobjc-arc',
      '-fblocks',
      '-mmacosx-version-min=13.0',
      fileURLToPath(new URL('./drawing-target.m', import.meta.url)),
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
