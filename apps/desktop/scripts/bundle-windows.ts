// The host can be Arm even when the Node sidecar and native modules are
// x64. Always target the architecture actually staged by this Node.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { TRIPLE } from './stage.ts';

if (process.platform !== 'win32' || !TRIPLE)
  throw Error('Run bundle:windows with Windows Node 24 (x64 or Arm64).');

// Staging starts from an empty tree. Take the reviewed clips from the matching
// Mac build and run the same full check as the Windows signing job.
const clips = process.env.UULI_SETUP_CLIPS;
if (!clips || !existsSync(join(clips, 'clips.json')))
  throw Error('Set UULI_SETUP_CLIPS to the setup-clips folder from the matching Mac build.');
execFileSync(process.execPath, ['scripts/stage.ts', '--smoke'], { stdio: 'inherit' });
cpSync(clips, 'stage/server/setup-clips', { recursive: true });
const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
for (const args of [
  ['scripts/check-bundle.ts', '--windows', '--server', 'stage/server'],
  [
    cli,
    'build',
    '--target',
    TRIPLE,
    '--bundles',
    'nsis',
    '--config',
    'src-tauri/tauri.bundle.conf.json',
    '--config',
    'src-tauri/tauri.nsis.conf.json'
  ]
])
  execFileSync(process.execPath, args, { stdio: 'inherit' });
