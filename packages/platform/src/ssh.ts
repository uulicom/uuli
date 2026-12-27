// Never search PATH, launch a shell or import command-bearing SSH configuration.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { isSandboxed } from './sandbox.ts';

export function sshPath(program: 'ssh' | 'ssh-keyscan') {
  return process.platform === 'win32'
    ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', program + '.exe')
    : '/usr/bin/' + program;
}
export function openSSH(program: 'ssh' | 'ssh-keyscan', args: string[]) {
  if (isSandboxed()) throw Error('Remote hosts unavailable.');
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
    if (process.env[k]) env[k] = process.env[k];
  return spawn(sshPath(program), args, { windowsHide: true, env, stdio: 'pipe' });
}
