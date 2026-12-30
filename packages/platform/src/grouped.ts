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
  /** A null limit requires a Stop signal. */
  ms: number | null;
  /** Also report live output while retaining the bounded result. */
  onOutput?: (chunk: string) => void;
  signal?: AbortSignal;
  /** Receive the new process group for a managed preview only. */
  onGroup?: (pid: number) => void;
  /** A managed server may have gained time since launch. Check only at its deadline. */
  renewFor?: () => number;
  /** How much of the output to keep, from the end. */
  keep?: number;
  /** Supply bounded input to a command that reads from stdin. */
  input?: string;
  /** Classify output in memory instead of keeping its contents. */
  observe?: (chunk: string) => void;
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
    if (opts.signal?.aborted || (opts.ms === null && !opts.signal)) {
      done({
        started: false,
        code: null,
        signal: null,
        timedOut: false,
        ms: 0,
        out: '',
        printed: 0
      });
      return;
    }
    const child = spawn(file, args, {
      shell: false,
      cwd: opts.cwd,
      env: opts.env,
      detached: true,
      stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
    });
    let inputFailed = false;
    if (opts.input !== undefined) {
      child.stdin?.on('error', () => {
        inputFailed = true;
      });
      child.stdin?.end(opts.input);
    }
    const hear = (s: string) => {
      opts.onOutput?.(s);
      printed += s.length;
      if (opts.observe) {
        opts.observe(s);
        return;
      }
      held += s;
      if (held.length > keep * 2) held = held.slice(-keep);
    };
    child.stdout?.setEncoding('utf8').on('data', hear);
    child.stderr?.setEncoding('utf8').on('data', hear);
    const end = (sig: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, sig);
      } catch {
        // The group is gone already.
      }
    };
    const shutdown = () => end('SIGKILL');
    if ((opts.onGroup || opts.ms === null) && child.pid) {
      process.once('exit', shutdown);
      opts.onGroup?.(child.pid);
    }
    let kill: NodeJS.Timeout | undefined;
    const stop = () => {
      end('SIGTERM');
      kill = setTimeout(() => end('SIGKILL'), 2_000).unref();
    };
    let timer = opts.ms === null ? undefined : setTimeout(deadline, opts.ms);
    function deadline() {
      if (finished) return;
      if (opts.onGroup && opts.renewFor && !opts.signal?.aborted) {
        try {
          const more = opts.renewFor();
          if (Number.isFinite(more) && more > 0) {
            timer = setTimeout(deadline, more);
            return;
          }
        } catch {
          /* Stop when the current permission cannot be checked. */
        }
      }
      timedOut = true;
      stop();
    }
    opts.signal?.addEventListener('abort', stop, { once: true });
    if (opts.signal?.aborted) stop();
    const finish = (started: boolean, code: number | null, signal: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(kill);
      if (opts.onGroup || opts.ms === null) process.off('exit', shutdown);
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
    child.on('close', (code, signal) => finish(true, inputFailed ? null : code, signal));
  });
}
