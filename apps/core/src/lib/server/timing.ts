// How long each step of a run takes (what fills the minutes a person waits on
// the reveal). One JSON line per step, substep and AI call in `timing.jsonl` in Uuli's log folder,
// and a short line in the server log. Counts, characters and times only, never the words.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { logsDir } from '@uuli/platform';

interface Trace {
  run: string;
  t0: number;
}

let current: Trace | null = null;

/**
 * A stall: the server's thread held so long that a timer was this late. The budget the app keeps
 * (docs/decisions/2026-12-08_the-server-never-holds-its-thread.md): nothing on the server's thread
 * holds it this long, so any line saying `stall` is a regression to find.
 */
export const STALL_MS = 100;
const TICK_MS = 50;

const g = globalThis as unknown as {
  uuliStallWatch?: ReturnType<typeof setInterval>;
  uuliBusy?: Map<string, number>;
};
g.uuliBusy ??= new Map();

/**
 * Watches the server's thread for as long as the process lives, in a run or not: each stall is
 * written with how long the app could not answer and the routes it was answering then. Started
 * once per process; it never keeps the process alive.
 */
export function watchStalls(): void {
  if (g.uuliStallWatch) return;
  // `cpu` is how much of it this thread spent working: much less than `ms` means the Mac was busy
  // with other work and the thread waited its turn.
  const cpu = () => {
    const u = process.threadCpuUsage();
    return (u.user + u.system) / 1000;
  };
  let last = performance.now();
  let lastCpu = cpu();
  g.uuliStallWatch = setInterval(() => {
    const now = performance.now();
    const used = cpu();
    const late = now - last - TICK_MS;
    if (late >= STALL_MS)
      mark(
        'stall',
        {
          ms: late,
          cpu: Math.round(used - lastCpu),
          ...(g.uuliBusy!.size ? { during: [...g.uuliBusy!.keys()] } : {})
        },
        true
      );
    last = now;
    lastCpu = used;
  }, TICK_MS);
  g.uuliStallWatch.unref();
}

/**
 * Notes a request being answered, by its route ("/api/search"), never its address or words, so a
 * stall says what it held up. Returns the call that notes it answered.
 */
export function answering(route: string): () => void {
  const busy = g.uuliBusy!;
  busy.set(route, (busy.get(route) ?? 0) + 1);
  return () => {
    const n = (busy.get(route) ?? 1) - 1;
    if (n > 0) busy.set(route, n);
    else busy.delete(route);
  };
}

/** Starts timing a run; every line after carries its id and the time since it started. */
export function startTrace(run: string): void {
  current = { run, t0: Date.now() };
  mark('run.start');
  watchStalls();
}

export function endTrace(): void {
  mark('run.end');
  current = null;
}

/**
 * Outside a run only an AI call, a stall and the after-run work are written (`always`), so the
 * watcher's sweeps add nothing to the log while the person waits on nothing.
 */
function write(line: Record<string, unknown>, always = false): void {
  if (!current && !always) return;
  // A test's runs and stand-in AIs stay out of the person's log folder.
  if (process.env.NODE_TEST_CONTEXT) return;
  const row = {
    at: new Date().toISOString(),
    run: current?.run ?? null,
    t: current ? Date.now() - current.t0 : null,
    ...line
  };
  try {
    // UULI_TIMING_FILE: a second server (a scratch copy, a measurement) keeps its own log.
    const file = process.env.UULI_TIMING_FILE ?? join(logsDir(), 'timing.jsonl');
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify(row) + '\n');
  } catch {
    // Timing never stops a run.
  }
  const ms = typeof line.ms === 'number' ? ` ${Math.round(line.ms).toLocaleString()} ms` : '';
  const at = row.t !== null ? ` @${(row.t / 1000).toFixed(1)}s` : '';
  console.log(`uuli: timing ${String(line.step)}${ms}${at}`);
}

/** A moment in the run, with what is worth knowing about it. */
export function mark(step: string, data: Record<string, unknown> = {}, always = false): void {
  write({ step, ...data }, always);
}

/** Times `fn`; `data` may be a function of its result, for counts known only after. */
export async function timed<T>(
  step: string,
  fn: () => Promise<T>,
  data?: Record<string, unknown> | ((r: T) => Record<string, unknown>)
): Promise<T> {
  const s = performance.now();
  try {
    const r = await fn();
    write({ step, ms: performance.now() - s, ...(typeof data === 'function' ? data(r) : data) });
    return r;
  } catch (e) {
    write({ step, ms: performance.now() - s, failed: String(e).slice(0, 200) });
    throw e;
  }
}
