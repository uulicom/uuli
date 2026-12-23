// Run once on Windows, in the signed-in desktop. Only the Dev app should own a window.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { digest, home, operate, save } from './state.mjs';

function hidden(executable, args) {
  try {
    execFileSync(executable, args, {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 15 * 60 * 1000,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (error) {
    throw Error((error.stderr || error.message).trim().slice(-900));
  }
}

async function update({ id, sha, focus, sidebar }) {
  if (process.platform !== 'win32' || process.arch !== 'arm64' || process.version !== 'v24.22.2')
    throw Error('Expected Windows ARM64 and Node 24.22.2');
  if (!/^[a-f0-9]{8}-[a-f0-9]{10}$/.test(id)) throw Error('Invalid build');
  if (focus) {
    await operate('focus');
    return 'focused';
  }
  const src = join(home, 'incoming', id);
  mkdirSync(src, { recursive: true });
  const archive = join(import.meta.dirname, 'source.tgz');
  const share = String.raw`\\Mac\Home\Documents\UuliDevTransfer`;
  copyFileSync(join(share, basename(import.meta.dirname), 'source.tgz'), archive);
  if (digest(readFileSync(archive)) !== sha) throw Error('Archive mismatch');
  hidden(join(process.env.SystemRoot, 'System32/tar.exe'), ['-xzf', archive, '-C', src]);
  rmSync(archive);
  const [kind, reuse] = (await operate('plan', id, 'Windows')).split(' ');
  const ps = join(import.meta.dirname, 'windows.ps1');
  const helper = (action, binary = id) =>
    hidden(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-ExecutionPolicy',
      'RemoteSigned',
      '-File',
      ps,
      '-Action',
      action,
      '-Id',
      binary,
      '-Kind',
      kind,
      ...(reuse ? ['-SkipInstall'] : [])
    ]);
  if (kind !== 'hot') {
    copyFileSync(join(src, 'apps/desktop/scripts/dev-all/windows.ps1'), ps);
    helper('preflight');
    helper('prepare');
  }
  const binary = await operate('activate', id, 'Windows');
  if (binary !== 'hot') {
    if (kind === 'hot') throw Error('Dev closed during the update. Retry this snapshot.');
    helper('launch', binary);
  }
  return (await operate(sidebar ? 'sidebar' : 'verify', id, 'Windows')) + ' [' + kind + ']';
}

try {
  const request = JSON.parse(readFileSync('request.json', 'utf8'));
  save('result.json', { result: await update(request) });
} catch (e) {
  save('result.json', { error: e.message });
}
