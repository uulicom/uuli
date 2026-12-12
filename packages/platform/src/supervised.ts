// A long-running helper program that never outlives Uuli (2026-12-04): the one way a package
// starts a server of its own, today only Uuli's own Postgres (@uuli/postgres).
//
// The program runs under a small watchdog: this same Node, given a script as a string, so nothing
// extra ships beside the bundle (as `sqlite.ts` does). The watchdog holds a pipe from this process
// and stops the program the moment the pipe closes, whether this process ended cleanly, crashed or
// was killed outright: first with `stopSignal` (Postgres's fast shutdown is SIGINT), and after
// `killAfterMs` with SIGQUIT. The watchdog never keeps this process alive on its own.
import { spawn } from 'node:child_process';

export interface Supervised {
  /** Stops the program, as the watchdog does when Uuli ends, and resolves when it has. */
  stop(): Promise<void>;
  /** Resolves with the program's exit code when it stops, for any reason. */
  exited: Promise<number | null>;
}

export interface SupervisedOptions {
  /** Each line the program writes, to stdout or stderr. */
  onLine?: (line: string) => void;
  /** How the program is asked to stop: SIGTERM unless set. */
  stopSignal?: NodeJS.Signals;
  /** How long it has to stop before SIGQUIT: 15 s unless set. */
  killAfterMs?: number;
}

const WATCHDOG = `
const { spawn } = require('node:child_process');
const { bin, args, stopSignal, killAfterMs } = JSON.parse(process.argv[1]);
const child = spawn(bin, args, { stdio: ['ignore', 'inherit', 'inherit'] });
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  try { child.kill(stopSignal); } catch {}
  setTimeout(() => { try { child.kill('SIGQUIT'); } catch {} }, killAfterMs).unref();
};
process.stdin.on('end', stop);
process.stdin.on('close', stop);
process.stdin.on('error', stop);
process.stdin.resume();
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, stop);
child.on('error', (e) => { console.error(String(e)); process.exit(1); });
child.on('exit', (code) => process.exit(code ?? 1));
`;

/** Starts `bin` with `args` under the watchdog. */
export function startSupervised(
  bin: string,
  args: string[],
  opts: SupervisedOptions = {}
): Supervised {
  const child = spawn(
    process.execPath,
    [
      '-e',
      WATCHDOG,
      JSON.stringify({
        bin,
        args,
        stopSignal: opts.stopSignal ?? 'SIGTERM',
        killAfterMs: opts.killAfterMs ?? 15_000
      })
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  );
  const forward = (data: Buffer) => {
    for (const line of data.toString('utf8').split('\n')) if (line.trim()) opts.onLine?.(line);
  };
  child.stdout.on('data', forward);
  child.stderr.on('data', forward);
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  child.unref();
  for (const stream of [child.stdin, child.stdout, child.stderr])
    (stream as unknown as { unref?: () => void }).unref?.();
  return {
    exited,
    async stop() {
      // Held while it stops, so the caller's process waits for a clean shutdown; then closing the
      // pipe stops it, the same way it stops when Uuli ends.
      child.ref();
      for (const stream of [child.stdout, child.stderr])
        (stream as unknown as { ref?: () => void }).ref?.();
      child.stdin.end();
      await exited;
    }
  };
}
