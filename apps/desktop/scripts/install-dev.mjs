// Install the actual debug shell with its own Mac identity. The checkout stays live.
// Only replace a launcher that this script made, and keep it safe until signing succeeds.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { uuliVoiceFiles } from '../../../packages/models/src/voice.ts';
import { buildOnly, devIdentity, requireDevClosed } from './dev-signing.mjs';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') throw new Error('Uuli Dev requires macOS.');
if (!uuliVoiceFiles())
  console.warn(
    'This checkout is missing the local voice. For spoken replies, run npm run fetch-voice -w @uuli/models.'
  );
const desktop = fileURLToPath(new URL('..', import.meta.url));
const tauri = join(desktop, 'src-tauri');
const verifyOnly = buildOnly(process.argv.slice(2));
const apps = verifyOnly ? join(desktop, 'stage') : join(homedir(), 'Applications');
const name = 'Uuli Dev';
const id = 'ai.uuli.desktop.dev';
const app = join(apps, name + '.app');
const run = (file, args, opts = {}) =>
  execFileSync(file, args, { cwd: tauri, stdio: 'inherit', ...opts });
// A running process loses its executable path when its signed bundle is replaced.
// Check again after building in case a Daily or Fresh Start window opened.
const checkClosed = () =>
  requireDevClosed(spawnSync('/usr/bin/pgrep', ['-x', '-u', String(process.getuid()), name]));
if (!verifyOnly && existsSync(app)) {
  checkClosed();
  const current = execFileSync(
    '/usr/bin/plutil',
    ['-extract', 'CFBundleIdentifier', 'raw', join(app, 'Contents/Info.plist')],
    { encoding: 'utf8' }
  ).trim();
  if (current !== id) throw new Error('Another app occupies ' + app);
}
const identity = devIdentity(
  process.env.UULI_DEV_SIGNING_IDENTITY,
  join(homedir(), '.config', 'uuli', 'dev-signing-identity'),
  () =>
    execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], {
      encoding: 'utf8'
    })
);
run('cargo', ['build', '--locked'], {
  env: { ...process.env, TAURI_CONFIG: JSON.stringify({ identifier: id, productName: name }) }
});
const metadata = JSON.parse(
  execFileSync('cargo', ['metadata', '--format-version', '1', '--no-deps'], {
    cwd: tauri,
    encoding: 'utf8'
  })
);
mkdirSync(apps, { recursive: true });
const stage = mkdtempSync(join(apps, '.uuli-dev-'));
if (verifyOnly) process.once('exit', () => rmSync(stage, { recursive: true, force: true }));
const bundle = join(stage, name + '.app');
const contents = join(bundle, 'Contents');
const executable = join(contents, 'MacOS');
const resources = join(contents, 'Resources');
mkdirSync(executable, { recursive: true });
mkdirSync(resources);
copyFileSync(resolve(metadata.target_directory, 'debug/uuli'), join(executable, name));
copyFileSync(process.execPath, join(executable, 'node'));
copyFileSync(join(tauri, 'icons/icon.icns'), join(resources, 'icon.icns'));
const plist = join(contents, 'Info.plist');
copyFileSync(join(tauri, 'Info.plist'), plist);
for (const [key, value] of Object.entries({
  CFBundleIdentifier: id,
  CFBundleExecutable: name,
  CFBundleDisplayName: name,
  CFBundleName: name,
  CFBundleIconFile: 'icon.icns',
  CFBundlePackageType: 'APPL',
  CFBundleVersion: '1',
  CFBundleShortVersionString: '0.0.1',
  LSMinimumSystemVersion: '13.0'
}))
  run('/usr/bin/plutil', ['-insert', key, '-string', value, plist]);
// Keep the Accessibility helper inside the signed Dev app. Its identifier stays
// fixed while the source hash lets a live checkout detect later Swift edits.
if (identity !== '-') {
  const source = join(desktop, 'helpers', 'screen.swift');
  const hash = createHash('sha256').update(readFileSync(source)).digest('hex').slice(0, 12);
  const helper = join(executable, 'uuli-screen-' + hash);
  run('/usr/bin/swiftc', ['-O', '-target', 'arm64-apple-macos13.0', '-o', helper, source]);
  run('/usr/bin/codesign', ['--force', '--identifier', id + '.screen', '--sign', identity, helper]);
}
run('/usr/bin/codesign', ['--force', '--sign', identity, bundle]);
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
if (verifyOnly) {
  console.log('Built and verified Uuli Dev. Your installed app is unchanged.');
  process.exit(0);
}
const previous = join(stage, 'previous.app');
if (existsSync(app)) {
  try {
    checkClosed();
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
  renameSync(app, previous);
}
try {
  renameSync(bundle, app);
} catch (error) {
  if (existsSync(previous)) renameSync(previous, app);
  throw error;
}
rmSync(stage, { recursive: true });
console.log('Installed ' + app + '. Open it from Spotlight or Finder.');
