// The host can be Arm even when the Node sidecar and native modules are
// x64. Always target the architecture actually staged by this Node.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { TRIPLE } from './stage.ts';

if (process.platform !== 'win32' || !TRIPLE)
  throw Error('Run bundle:windows with Windows Node 24 (x64 or Arm64).');

const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
for (const args of [
  ['scripts/stage.ts', '--smoke'],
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
