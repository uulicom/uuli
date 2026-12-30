// Finding the user's own command-line tools (claude, codex, git, npm) in a
// list of folders, and starting them without a shell.
//
// On Windows a tool is a `.exe`, or a `.cmd` or `.bat` file. Node refuses to
// start a batch file without a shell, and a shell would read the user's words
// in our arguments as commands. So a batch file is run only when it is npm's
// launcher for a Node script: Uuli runs that script with Node directly. Any
// other batch file is treated as not installed.
import { ChildProcess, spawn, type SpawnOptions } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { getSystemErrorMap } from 'node:util';
import { isSandboxed } from './sandbox.ts';
import { windowsDesktopClaude } from './claude-desktop.ts';
import { rootedWithoutDrive } from './exec.ts';
import { os, type Os } from './os.ts';
import { delimiterOf } from './path-list.ts';

/** A program to start: run `file` with `args` first, then the tool's own arguments. */
export interface Tool {
  file: string;
  args: string[];
}

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/**
 * The Node script an npm launcher (`claude.cmd`) starts, or null when the batch file is
 * anything else. npm writes the script's path relative to the launcher's own folder.
 */
export function npmShimScript(cmdFile: string, text: string): string | null {
  const m = /"%~?dp0%?\\([^"%]+?\.[cm]?js)"/i.exec(text);
  if (!m) return null;
  const script = win32.join(win32.dirname(cmdFile), m[1]);
  return isFile(script) ? script : null;
}

/** The tool `name` in folder `dir`, ready to start without a shell; null when it is not there. */
export function toolIn(dir: string, name: string, o: Os = os): Tool | null {
  if (o !== 'win32') {
    const file = posix.join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      return { file, args: [] };
    } catch {
      return null;
    }
  }
  const exe = win32.join(dir, `${name}.exe`);
  if (isFile(exe)) return { file: exe, args: [] };
  for (const ext of ['.cmd', '.bat']) {
    const batch = win32.join(dir, `${name}${ext}`);
    if (!isFile(batch)) continue;
    let text: string;
    try {
      text = readFileSync(batch, 'utf8');
    } catch {
      continue;
    }
    const script = npmShimScript(batch, text);
    if (!script) continue;
    // The launcher prefers a node.exe beside itself, as npm's own does; else this Node.
    const local = win32.join(dir, 'node.exe');
    return { file: existsSync(local) ? local : process.execPath, args: [script] };
  }
  return null;
}

// A running desktop may have inherited PATH before the Windows CLI was installed.
// Resolve just the official launcher each time, including after an installer update.
export function windowsStandaloneCodex(
  dirs: readonly string[],
  env: NodeJS.ProcessEnv = process.env
) {
  const home = env.USERPROFILE;
  if (isSandboxed(env) || !home || !/^[a-z]:\\/i.test(home)) return null;
  const standard = win32.join(home, '.local', 'bin').toLowerCase();
  if (!dirs.some((dir) => dir.toLowerCase() === standard)) return null;
  const local = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local');
  if (!/^[a-z]:\\/i.test(local)) return null;
  const file = win32.join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
  return isFile(file) ? file : null;
}

/**
 * The first folder in `dirs` holding `name`. On Windows a folder from the drive's root with no
 * drive named (`/usr/bin`, `\tools`) is skipped: any account may create it (`rootedWithoutDrive`).
 */
export function findTool(name: string, dirs: readonly string[], o: Os = os): Tool | null {
  for (const dir of dirs) {
    if (!dir || rootedWithoutDrive(dir, o)) continue;
    const tool = toolIn(dir, name, o);
    if (tool) return tool;
  }
  if (o === 'win32' && name === 'codex') {
    const file = windowsStandaloneCodex(dirs);
    if (file) return { file, args: [] };
  }
  // Re-resolve on every launch. Desktop replaces its version and build folders
  // during updates. Never put those directories on PATH for other programs.
  if (o === 'win32' && name === 'claude') {
    const file = windowsDesktopClaude(dirs);
    if (file) return { file, args: [] };
  }
  return null;
}

/** The PATH value in an environment, whatever its case (Windows writes it `Path`). */
export function envPath(env: NodeJS.ProcessEnv): string {
  // When a caller overrides inherited Path with PATH, Node passes PATH first on Windows.
  if (env.PATH !== undefined) return env.PATH;
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  return (key && env[key]) || '';
}

// libuv's number for "no such file" (-4058 on Windows), the code a missing program closes with.
const ENOENT = [...getSystemErrorMap()].find(([, [name]]) => name === 'ENOENT')?.[0] ?? null;

/**
 * A child that was never started and answers as a missing program does: `error` with ENOENT,
 * then `close`. It has no stdin, stdout or stderr, which callers already reach with `?.`.
 */
function notStarted(file: string, args: string[]): ChildProcess {
  const child = new ChildProcess();
  const err = Object.assign(new Error(`spawn ${file} ENOENT`), {
    code: 'ENOENT',
    errno: ENOENT,
    syscall: `spawn ${file}`,
    path: file,
    spawnargs: args
  });
  process.nextTick(() => {
    child.emit('error', err);
    child.emit('close', ENOENT, null);
  });
  return child;
}

/**
 * `spawn(name, args, opts)` for a user's tool. macOS and Linux start it by name, looked up on
 * `opts.env`'s PATH as before. Windows finds the `.exe` or npm launcher in a PATH folder that
 * names its drive and starts nothing else, so a path from the drive's root never starts: a tool
 * that is not found gets the `error` and `close` a missing program gives. Starting it by name
 * would let Windows look where `findTool` does not, such as the working folder.
 */
export function spawnTool(name: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  if (os !== 'win32') return spawn(name, args, opts);
  // Only the desktop shell may launch an isolated Claude spare or ACP AppContainer.
  if (
    name === process.env.UULI_PROJECT_HELPER &&
    win32.isAbsolute(name) &&
    args[0] === '--uuli-project-box' &&
    (args[1] === '--claude' ||
      (args[1] === '--acp' &&
        opts.env?.UULI_ACP_OWNER === String(process.pid) &&
        /^[a-f0-9]{64}$/.test(opts.env.UULI_ACP_TOKEN ?? '') &&
        /^[a-f0-9]{64}$/.test(opts.env.UULI_ACP_SHA256 ?? '')))
  )
    return spawn(name, args, { ...opts, windowsHide: true });
  // Uuli's own stdio bridge is launched by this exact Node binary. Do not
  // resolve another node.exe on PATH or accept any other absolute command.
  if (name === process.execPath)
    return spawn(process.execPath, args, { ...opts, windowsHide: true });
  const dirs = envPath(opts.env ?? process.env).split(delimiterOf(os));
  const tool = findTool(name, dirs);
  if (!tool) return notStarted(name, args);
  return spawn(tool.file, [...tool.args, ...args], { ...opts, windowsHide: true });
}
