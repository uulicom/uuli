import { realpathSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { linuxAcpLauncher } from '../claude-linux.ts';
import { isolatedWindowsProgram, type WindowsBridge } from './windows.ts';
import { unchanged, type AcpLaunch } from './registry.ts';

const profiles: Record<string, string[]> = {
  agy: ['.gemini/antigravity-cli'],
  opencode: ['.config/opencode', '.local/share/opencode/auth.json'],
  'cursor-agent': ['.cursor/cli-config.json', '.config/cursor'],
  gemini: ['.gemini/oauth_creds.json', '.gemini/google_accounts.json'],
  'kiro-cli': ['.local/share/kiro-cli'],
  pi: ['.pi/agent/auth.json', '.pi/agent/models.json']
};

// Launch from scratch, never a repository. Only session/new receives the verified
// worktree. The provider gets no Uuli key, developer env or other AI's API tokens.
export function acpLaunch(
  program: AcpLaunch,
  cwd: string,
  env: NodeJS.ProcessEnv,
  bridge?: WindowsBridge
) {
  if (!unchanged(program)) throw Error('Test this agent again.');
  const { binary, args } = program;
  if (process.platform === 'win32') {
    if (!bridge || program.pins.length !== 1) throw Error('ACP requires an isolated launcher.');
    return isolatedWindowsProgram(bridge, binary, args, program.pins[0].hash, env);
  }
  const home = realpathSync(homedir());
  const scratch = realpathSync(cwd);
  const reads = program.pins.map((p) => p.path);
  const exe = program.preset ?? '';
  if (Object.hasOwn(profiles, exe))
    for (const path of profiles[exe]) {
      const file = join(home, path);
      if (existsSync(file) && realpathSync(file) === file) reads.push(file);
    }
  let target = binary;
  const prefix = [...args];
  if (/\.[cm]?js$/.test(binary)) {
    // Use Core's own runtime, never the first executable named node on PATH.
    target = realpathSync(process.execPath);
    prefix.unshift(binary);
  }
  for (const script of program.pins) {
    const parts = script.path.split(sep);
    const i = parts.lastIndexOf('node_modules');
    if (i > 0 && parts[i + 1] && /\.[cm]?js$/.test(script.path)) {
      reads.push(parts.slice(0, i + (parts[i + 1].startsWith('@') ? 3 : 2)).join(sep));
    }
  }
  env.TMPDIR = scratch;
  env.XDG_CACHE_HOME = scratch;
  if (process.platform === 'linux') {
    return {
      file: '/usr/bin/python3',
      prefix: ['-IS', '-c', linuxAcpLauncher, target, JSON.stringify(reads), ...prefix]
    };
  }
  if (process.platform !== 'darwin') throw Error('Unsupported platform');
  const constraints = [
    '(version 1)',
    '(allow default)',
    '(deny process-exec file-write*)',
    '(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath (param "HOME")))',
    '(allow file-read-metadata (subpath (param "HOME")) (subpath "/private/var/folders") (subpath "/private/tmp"))',
    '(allow process-exec file-read* (literal (param "PROGRAM")))',
    '(allow file-write* file-read* (subpath (param "PRIVATE")) (literal "/dev/null"))'
  ];
  const params = ['-D', 'PROGRAM=' + target, '-D', 'HOME=' + home, '-D', 'PRIVATE=' + scratch];
  for (const [i, file] of reads.entries()) {
    params.push('-D', 'READ' + i + '=' + file);
    constraints.push('(allow file-read* (subpath (param "READ' + i + '")))');
  }
  return {
    file: '/usr/bin/sandbox-exec',
    prefix: [...params, '-p', constraints.join('\n'), target, ...prefix]
  };
}
