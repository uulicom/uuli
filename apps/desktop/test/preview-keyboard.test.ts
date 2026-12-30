import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test(
  'Mac preview clicks select their pane and keys cannot replay into chat',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-preview-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const binary = join(dir, 'preview-keyboard');
    execFileSync('/usr/bin/clang', [
      '-fobjc-arc',
      '-fblocks',
      '-mmacosx-version-min=13.0',
      fileURLToPath(new URL('./preview-keyboard.m', import.meta.url)),
      '-framework',
      'Cocoa',
      '-framework',
      'WebKit',
      '-framework',
      'QuartzCore',
      '-o',
      binary
    ]);
    execFileSync(binary, { timeout: 15000 });
  }
);
