import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test(
  'Messages finds the verified editor and checks for one caption after the picture',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-message-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const binary = join(dir, 'message-entry');
    execFileSync('/usr/bin/clang', [
      '-fobjc-arc',
      '-fblocks',
      '-mmacosx-version-min=13.0',
      fileURLToPath(new URL('./message-entry.m', import.meta.url)),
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
