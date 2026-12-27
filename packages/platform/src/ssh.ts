// Never search PATH, launch a shell or import command-bearing SSH configuration.
import { spawn } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { isSandboxed } from './sandbox.ts';

export function sshPath(program: 'ssh' | 'ssh-keyscan') {
  return process.platform === 'win32'
    ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', program + '.exe')
    : '/usr/bin/' + program;
}
// Windows OpenSSH 9.5's scanner can reject a negotiation its SSH client supports.
// Retry only that scanner failure, never a partial result or a rejected key.
export function needsGitKeyscan(
  result: { code: number; stdout: string; stderr: string },
  os = process.platform
) {
  return (
    os === 'win32' &&
    result.code === 1 &&
    !result.stdout.trim() &&
    /^choose_kex: unsupported KEX method [\w@.+-]+\r?$/m.test(result.stderr)
  );
}

export function gitKeyscanUnder(programs: string) {
  const file = join(programs, 'Git', 'usr', 'bin', 'ssh-keyscan.exe');
  try {
    if (lstatSync(file).isFile() && realpathSync.native(file).toLowerCase() === file.toLowerCase())
      return file;
  } catch {
    // Git for Windows is optional.
  }
  return null;
}
function gitKeyscan() {
  const drive = win32.parse(process.env.SystemRoot || 'C:\\Windows').root;
  if (process.platform === 'win32' && /^[A-Za-z]:\\$/.test(drive)) {
    const file = gitKeyscanUnder(join(drive, 'Program Files'));
    if (file) return file;
  }
  throw Error('Remote hosts unavailable.');
}

export function sshEnvironment(source: NodeJS.ProcessEnv, os = process.platform) {
  const env: NodeJS.ProcessEnv = { SSH_ASKPASS_REQUIRE: 'never' };
  for (const k of [
    'HOME',
    'USER',
    'USERPROFILE',
    'SystemRoot',
    'PATH',
    'SSH_AUTH_SOCK',
    'TMPDIR',
    'TEMP',
    'TMP'
  ])
    if (source[k]) env[k] = source[k];
  // Windows OpenSSH exits before probing the host if it can't locate its system folder.
  if (os === 'win32' && source.ProgramData) env.ProgramData = source.ProgramData;
  return env;
}

export function openSSH(program: 'ssh' | 'ssh-keyscan' | 'git-ssh-keyscan', args: string[]) {
  if (isSandboxed()) throw Error('Remote hosts unavailable.');
  const env = sshEnvironment(process.env);
  const file = program === 'git-ssh-keyscan' ? gitKeyscan() : sshPath(program);
  return spawn(file, args, { windowsHide: true, env, stdio: 'pipe' });
}
