// Runs one program in a process group of its own, so a time limit or a stop ends everything it
// started, not only the program itself. Keeps only the tail of what it prints. Never throws.
// Used by a chat's work session to run a check or a command in the box (apps/core live/box.ts).
import { spawn } from 'node:child_process';

export interface GroupedResult {
  /** False when the program could not start. */
  started: boolean;
  code: number | null;
  signal: string | null;
  timedOut: boolean;
  ms: number;
  /** The last `keep` characters it printed, both streams together. */
  out: string;
  /** How many characters it printed in all. */
  printed: number;
}

export interface GroupedOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Ends the whole group after this long. */
  ms: number;
  signal?: AbortSignal;
  /** Receive the new process group for a managed preview only. */
  onGroup?: (pid: number) => void;
  /** How much of the output to keep, from the end. */
  keep?: number;
}

/** Runs `file` with `args` in its own process group; ends the group at `ms` or on `signal`. */
export function runGrouped(
  file: string,
  args: string[],
  opts: GroupedOptions
): Promise<GroupedResult> {
  const t0 = performance.now();
  const keep = opts.keep ?? 256 * 1024;
  return new Promise((done) => {
    let held = '';
    let printed = 0;
    let timedOut = false;
    let finished = false;
    const child = spawn(file, args, {
      cwd: opts.cwd,
      env: opts.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const hear = (b: Buffer) => {
      const s = b.toString('utf8');
      printed += s.length;
      held += s;
      if (held.length > keep * 2) held = held.slice(-keep);
    };
    child.stdout?.on('data', hear);
    child.stderr?.on('data', hear);
    const end = (sig: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, sig);
      } catch {
        // The group is gone already.
      }
    };
    const shutdown = () => end('SIGKILL');
    if (opts.onGroup && child.pid) {
      process.once('exit', shutdown);
      opts.onGroup(child.pid);
    }
    let kill: NodeJS.Timeout | undefined;
    const stop = () => {
      end('SIGTERM');
      kill = setTimeout(() => end('SIGKILL'), 2_000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, opts.ms);
    opts.signal?.addEventListener('abort', stop, { once: true });
    if (opts.signal?.aborted) stop();
    const finish = (started: boolean, code: number | null, signal: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(kill);
      if (opts.onGroup) process.off('exit', shutdown);
      opts.signal?.removeEventListener('abort', stop);
      // Whatever it left running in its group ends with it.
      end('SIGKILL');
      done({
        started,
        code,
        signal,
        timedOut,
        ms: Math.round(performance.now() - t0),
        out: held.slice(-keep),
        printed
      });
    };
    child.on('error', () => finish(false, null, null));
    child.on('close', (code, signal) => finish(true, code, signal));
  });
}
