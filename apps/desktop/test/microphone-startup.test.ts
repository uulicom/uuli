import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test(
  'the Mac recorder recovers a stopped startup only during the same held shortcut',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-mic-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const binary = join(dir, 'startup');
    execFileSync('/usr/bin/clang', [
      '-fobjc-arc',
      '-fblocks',
      '-mmacosx-version-min=13.0',
      fileURLToPath(new URL('./microphone-startup.m', import.meta.url)),
      '-framework',
      'Foundation',
      '-framework',
      'AVFoundation',
      '-framework',
      'CoreAudio',
      '-framework',
      'AudioToolbox',
      '-o',
      binary
    ]);
    execFileSync(binary, { timeout: 5000 });
  }
);
