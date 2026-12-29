import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  symlinkSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { AcpLaunch } from './registry.ts';

// Muse enables HTTP MCP only in trusted sessions. Both the probe and each turn
// trust only an empty directory, never the project's files or settings.
export const museArgs = [
  'acp',
  '--no-session-log',
  '--disable-shell',
  '--disable-write',
  '--trust-workspace',
  '--contributor-mode',
  'off',
  '-c',
  'telemetry.enabled=false',
  '-c',
  'tools.web_search.mode="off"',
  '-c',
  'tools.web_fetch.enabled=false'
] as const;

export function checkedMuse(program: AcpLaunch) {
  if (program.preset !== 'muse') return false;
  if (
    process.platform === 'win32' ||
    program.pins.length !== 1 ||
    program.args.length !== museArgs.length ||
    museArgs.some((value, i) => program.args[i] !== value)
  )
    throw Error('Review Muse Code again.');
  return true;
}

function prefix(path: string, size: number) {
  if (!lstatSync(path).isFile()) throw Error('Expected a regular file.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw Error('Expected a regular file.');
    const data = Buffer.alloc(size);
    return data.subarray(0, readSync(fd, data));
  } finally {
    closeSync(fd);
  }
}

function native(path: string, os: NodeJS.Platform) {
  accessSync(path, constants.X_OK);
  const header = prefix(path, 4).toString('hex');
  if (os === 'win32') return header.startsWith('4d5a');
  if (os === 'linux') return header === '7f454c46';
  return ['cffaedfe', 'cafebabe', 'cafebabf'].includes(header);
}

// Meta installs a shell launcher beside the active executable. Read only its
// bounded version marker, never start the launcher or run its updater.
export function museProgram(dirs: string[], os = process.platform) {
  const windows = os === 'win32';
  const local = process.env.LOCALAPPDATA;
  const fallback = windows
    ? local && join(local, 'Programs', 'muse')
    : join(homedir(), '.local', 'bin');
  for (const dir of new Set([...dirs, fallback])) {
    if (!dir || !isAbsolute(dir)) continue;
    try {
      const direct = join(dir, windows ? 'muse.exe' : 'muse');
      if (windows && lstatSync(direct, { throwIfNoEntry: false })?.isFile() && native(direct, os))
        return direct;
      const launcher = realpathSync(windows ? join(dir, 'muse.cmd') : direct);
      if (!windows && native(launcher, os)) return launcher;
      const root = dirname(launcher);
      const marker = prefix(join(root, '.muse-version'), 80);
      if (marker.length === 80) continue;
      const version = marker.toString('utf8').trim();
      if (!/^\d+\.\d+\.\d+-R\d+(?:\.\d+)?$/.test(version)) continue;
      const path = join(root, 'muse-bin-' + version + (windows ? '.exe' : ''));
      if (realpathSync(path) === path && native(path, os)) return path;
    } catch {
      // Missing or incomplete installation. Never fall back to a script.
    }
  }
}

export function museWorkspace(scratch: string, os = process.platform) {
  if (os === 'darwin') {
    // Muse opens every parent directory. Use the system's read-only empty
    // folder so it cannot enumerate other apps' temporary folders.
    const empty = '/private/var/empty';
    const info = lstatSync(empty);
    if (
      !info.isDirectory() ||
      info.uid !== 0 ||
      (info.mode & 0o022) !== 0 ||
      realpathSync(empty) !== empty ||
      readdirSync(empty).length
    )
      throw Error('Unavailable Muse workspace.');
    return empty;
  }
  return mkdtempSync(join(realpathSync(scratch), 'workspace-'));
}

// Use only the CLI's existing sign-in. Keep settings, hooks, other providers'
// keys and chat history out of this process. Never copy credentials to disk.
export function museHome(home: string, scratch: string, env: NodeJS.ProcessEnv) {
  env.HOME = mkdtempSync(join(scratch, 'muse-'));
  const config = '.config/muse';
  const auth = join(home, config, 'auth.json');
  const file = lstatSync(auth, { throwIfNoEntry: false });
  if (!file) return;
  if (
    !file.isFile() ||
    file.uid !== process.getuid?.() ||
    file.nlink !== 1 ||
    (file.mode & 0o077) !== 0 ||
    realpathSync(auth) !== auth
  )
    throw Error('Unavailable Muse login.');
  mkdirSync(join(env.HOME, config), { recursive: true, mode: 0o700 });
  symlinkSync(auth, join(env.HOME, config, 'auth.json'));
  return auth;
}
