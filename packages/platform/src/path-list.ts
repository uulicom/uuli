// The folders a user's own command-line tools live in. The app is not started
// from a terminal, so its PATH lacks what the user's login shell adds (Homebrew,
// npm's global folder, Claude Code's installer). Uuli runs `claude`, `codex`,
// `git` and `npm` from this list.
//
// On macOS and Linux two readers came before this file and built the list from
// the shell differently: the funnel's, to find a tool, and the core's, to hand a
// child its PATH. Each caller keeps its own: `pathDirs` is the funnel's rule and
// `pathList` the core's, so no Mac behaviour changed with the move.
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { run } from './exec.ts';
import { os, type Os } from './os.ts';

/** The PATH separator on `o`. */
export function delimiterOf(o: Os): string {
  return o === 'win32' ? win32.delimiter : posix.delimiter;
}

/** Where installers put tools on macOS and Linux, often missing from a login shell's PATH. */
function installDirs(home: string): string[] {
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    posix.join(home, '.local', 'bin'),
    posix.join(home, '.claude', 'local')
  ];
}

/**
 * The folders to search, from a base PATH (the login shell's on macOS and Linux, the process's
 * on Windows) plus the usual install folders, each once.
 */
export function combinePath(
  o: Os,
  base: string,
  home: string,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  if (o === 'win32') {
    const profile = env.USERPROFILE || home;
    const extra = [
      win32.join(profile, '.local', 'bin'),
      win32.join(env.APPDATA || win32.join(profile, 'AppData', 'Roaming'), 'npm'),
      win32.join(profile, '.claude', 'local')
    ];
    // Windows paths ignore case, so C:\Tools and c:\tools are one folder.
    const seen = new Set<string>();
    return [...base.split(win32.delimiter), ...extra].filter((d) => {
      const key = d.trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return [
    ...new Set(
      [...base.split(posix.delimiter), ...installDirs(home)].filter((d) => d.startsWith('/'))
    )
  ];
}

/** What the login shell answered to `echo $PATH`: whether it ran cleanly, and what it printed. */
export interface ShellAnswer {
  ok: boolean;
  stdout: string;
}

/**
 * The base PATH `pathDirs` starts from, as the funnel read it: the last line the shell printed
 * (a noisy profile may print before the PATH), or the process's PATH when the shell failed. A
 * shell that ran but printed nothing gives an empty base, so only the install folders remain.
 */
export function lastLineBase(shell: ShellAnswer, env: NodeJS.ProcessEnv = process.env): string {
  if (!shell.ok) return env.PATH ?? '';
  const lines = shell.stdout.trim().split('\n');
  return lines[lines.length - 1] ?? '';
}

/**
 * `pathList` on macOS and Linux, as the core built it: everything the shell printed, or the
 * process's PATH when the shell failed or printed nothing. Only empty entries are dropped;
 * relative and repeated folders stay as the user's shell set them, and each install folder is
 * added only when it is not there already.
 */
export function shellPathList(
  shell: ShellAnswer,
  home: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const base = (shell.ok && shell.stdout.trim()) || env.PATH || '';
  const parts = base.split(posix.delimiter).filter(Boolean);
  for (const dir of installDirs(home)) if (!parts.includes(dir)) parts.push(dir);
  return parts.join(posix.delimiter);
}

let shellOnce: Promise<ShellAnswer> | undefined;

/** The login shell's answer, asked once per process; both readers share it. */
function loginShell(): Promise<ShellAnswer> {
  shellOnce ??= run(process.env.SHELL || '/bin/zsh', ['-l', '-c', 'echo $PATH'], {
    timeoutMs: 5_000
  });
  return shellOnce;
}

const cache = new Map<string, Promise<string[]>>();

/** The folders to look in for the user's tools, read once per home folder. */
export function pathDirs(home: string = homedir()): Promise<string[]> {
  let dirs = cache.get(home);
  if (!dirs) {
    dirs =
      os === 'win32'
        ? Promise.resolve(combinePath(os, process.env.PATH ?? '', home))
        : loginShell().then((shell) => combinePath(os, lastLineBase(shell), home));
    cache.set(home, dirs);
  }
  return dirs;
}

let listOnce: Promise<string> | undefined;

/**
 * The PATH to hand a child the user's tools run in, for this user's own home, read once. On
 * Windows it is `pathDirs` joined.
 */
export function pathList(): Promise<string> {
  listOnce ??=
    os === 'win32'
      ? pathDirs().then((dirs) => dirs.join(win32.delimiter))
      : loginShell().then((shell) => shellPathList(shell, homedir()));
  return listOnce;
}
