// Production timing goes through the same closed schema as every other event.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { step, type Fields } from './diagnostic-events.ts';
import { record, framesOf } from './diagnostics.ts';
import { isScratchCopy } from './homes.ts';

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

/**
 * Identify slow phases of a request or a background read, even outside a run. The same
 * threshold as database.operation. Elapsed time includes waits, unlike a stall's CPU time.
 * Never pass the request, result or error to diagnostics.
 */
export async function timeRead<T>(
  phase: Fields<'read.slow'>['phase'],
  read: () => Promise<T>
): Promise<T> {
  const start = performance.now();
  try {
    return await read();
  } finally {
    const ms = Math.round(performance.now() - start);
    if (ms >= 250) record('read.slow', { phase, ms }, 'warn');
  }
}

const g = globalThis as unknown as {
  uuliStallWatch?: ReturnType<typeof setInterval>;
  uuliBusy?: Map<string, number>;
};
g.uuliBusy ??= new Map();

/**
 * Watches the server's thread for as long as the process lives, in a run or not: each stall is
 * written with how long the app could not answer and how many routes were busy. Started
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
          busyRoutes: g.uuliBusy!.size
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
function write(line: Record<string, unknown>, always = false, error?: unknown): void {
  if (!current && !always) return;
  const name = typeof line.step === 'string' ? line.step : 'other';
  const label = step.safeParse(name);
  // The synthetic evaluation harness reads a separate file. Never use it in an installed app.
  const file = process.env.UULI_TIMING_FILE;
  if (file && isScratchCopy() && !process.env.NODE_TEST_CONTEXT) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const stepName =
        name === 'ai.send' || name === 'ai.done' ? name : label.success ? label.data : 'other';
      const row = {
        at: new Date().toISOString(),
        step: stepName,
        ms: typeof line.ms === 'number' ? line.ms : null,
        ok: typeof line.ok === 'boolean' ? line.ok : undefined
      };
      appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 });
    } catch {
      /* Measurement is optional. */
    }
  }
  if (name === 'ai.send' || name === 'ai.done') return;
  const group = name.startsWith('processor.')
    ? 'processor'
    : name.startsWith('door.')
      ? 'door'
      : name.startsWith('scan.source.')
        ? 'scan.source'
        : 'other';
  const counts: Record<string, number> = {};
  for (const key of [
    'ms',
    'items',
    'scanned',
    'chapters',
    'observations',
    'beats',
    'topics',
    'cpu',
    'chars',
    'kept',
    'busyRoutes',
    'embedded',
    'events'
  ]) {
    const value = line[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0)
      counts[key] = Math.round(value);
  }
  const by = line.by;
  record(
    'run.step',
    {
      step: label.success ? label.data : group,
      ...counts,
      failed: line.failed === true,
      by:
        by === 'claude' ||
        by === 'codex' ||
        by === 'grok' ||
        by === 'agy' ||
        by === 'ollama' ||
        by === 'lmstudio' ||
        by === 'local'
          ? by
          : undefined
    },
    line.failed ? 'error' : name === 'stall' ? 'warn' : 'info',
    error ? framesOf(error) : undefined
  );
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
    write({ step, ms: performance.now() - s, failed: true }, false, e);
    throw e;
  }
}
