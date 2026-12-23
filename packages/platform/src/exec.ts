// Runs a child process with an argument array and a timeout, and never throws.
// Everything Uuli spawns goes through here so no path or user text ever passes
// through a shell.
import { execFile } from 'node:child_process';
import { os, type Os } from './os.ts';

/**
 * True when `file` starts at the root of a drive without naming the drive: on Windows, a path
 * that starts with `/` (a Mac or Linux path such as `/usr/bin/mdls`) or with a single `\`.
 * Windows reads it from the current drive's root, where any signed-in account may create a
 * folder, so another account could put a program at `C:\usr\bin\mdls.exe` for Uuli to run as
 * this user. A path with a drive (`C:\...`) or a network share (`\\server\...`) is not one.
 * Never true on macOS or Linux, where `/` is the one root and only an administrator writes there.
 */
export function rootedWithoutDrive(file: string, o: Os = os): boolean {
  return o === 'win32' && /^(?:\/|\\(?!\\))/.test(file);
}

const logged = new Set<string>();

/**
 * True when `file` must not be started on this system (`rootedWithoutDrive`). The log says so
 * once per path, so a scan that asks for the same program a thousand times writes one line.
 */
function refusedHere(file: string): boolean {
  if (!rootedWithoutDrive(file)) return false;
  if (!logged.has(file)) {
    logged.add(file);
    console.warn(
      `Not starting ${file}: on Windows that path is read from the root of the drive, where any account can put a program.`
    );
  }
  return true;
}

export interface RunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
}

export interface RunOptions {
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  maxBuffer?: number;
  /** Written to the child's stdin, which is then closed. */
  input?: string;
  /** How a child that runs past its time limit is stopped: SIGKILL unless set. */
  killSignal?: NodeJS.Signals;
  /**
   * Windows only: pass `args` joined by spaces exactly as written, for a program that reads its
   * command line its own way (Explorer's `/select,"<path>"`). The caller does the quoting.
   */
  windowsVerbatimArguments?: boolean;
}

/**
 * Runs `file`. A file refused here (`refusedHere`) is never started: the answer is the one a
 * program that is not there gives.
 */
export function run(file: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  if (refusedHere(file))
    return Promise.resolve({ ok: false, stdout: '', stderr: '', code: null, timedOut: false });
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      {
        shell: false,
        timeout: opts.timeoutMs ?? 15_000,
        killSignal: opts.killSignal ?? 'SIGKILL',
        env: opts.env ?? process.env,
        cwd: opts.cwd,
        maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024,
        encoding: 'utf8',
        windowsHide: true,
        windowsVerbatimArguments: opts.windowsVerbatimArguments
      },
      (error, stdout, stderr) => {
        const err = error as (NodeJS.ErrnoException & { killed?: boolean; code?: unknown }) | null;
        const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
        resolve({
          ok: !err,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          code,
          timedOut: Boolean(err?.killed)
        });
      }
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}
