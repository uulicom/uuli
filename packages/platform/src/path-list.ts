// The folders a user's own command-line tools live in. The app is not started
// from a terminal, so its PATH lacks what the user's login shell adds (Homebrew,
// npm's global folder, Claude Code's installer). Uuli runs `claude`, `codex`,
// `git` and `npm` from this list.
import { isSandboxed } from './sandbox.ts';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { execFile } from 'node:child_process';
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
    posix.join(home, '.claude', 'local'),
    posix.join(home, '.grok', 'bin')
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

// Frame the answer because startup and logout scripts can print on either side.
export function markedPath(output: string): string | undefined {
  const path = /UULI_PATH_START([^\r\n]+?)UULI_PATH_END/.exec(output)?.[1];
  return path?.split(':').some((d) => d.startsWith('/')) ? path : undefined;
}

export async function shellPath(
  ask: (args: string[]) => Promise<{ ok: boolean; stdout: string }>,
  fallback: string
) {
  for (const flags of [['-l', '-i'], ['-l']]) {
    const result = await ask([...flags, '-c', 'printf "UULI_PATH_START%sUULI_PATH_END" "$PATH"']);
    const path = result.ok && markedPath(result.stdout);
    if (path) return path;
  }
  return fallback;
}

// Only shellPath supplies these arguments. Keep the login probe separate from
// the general program runner so file names never become shell instructions.
function loginPath(args: string[]): Promise<{ ok: boolean; stdout: string }> {
  const shell = process.env.SHELL || '/bin/zsh';
  if (!posix.isAbsolute(shell) || shell.includes('\0'))
    return Promise.resolve({ ok: false, stdout: '' });
  return new Promise((resolve) => {
    const child = execFile(
      shell,
      args,
      { shell: false, timeout: 5000, killSignal: 'SIGKILL', encoding: 'utf8' },
      (error, stdout) => resolve({ ok: !error, stdout })
    );
    child.stdin?.end();
  });
}

let base: Promise<string> | undefined;

function toolPath() {
  // The desktop shell already did this before starting Node. Never source real profiles in tests.
  const inherited = process.env.PATH ?? '';
  return (base ??=
    os === 'win32' || process.env.UULI_APP === '1' || isSandboxed()
      ? Promise.resolve(inherited)
      : shellPath(loginPath, inherited));
}

const cache = new Map<string, Promise<string[]>>();

export function pathDirs(home: string = homedir()): Promise<string[]> {
  let dirs = cache.get(home);
  if (!dirs) {
    dirs = toolPath().then((path) => combinePath(os, path, home));
    cache.set(home, dirs);
  }
  return dirs;
}

export async function pathList(): Promise<string> {
  return (await pathDirs()).join(delimiterOf(os));
}
