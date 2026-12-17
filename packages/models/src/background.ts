import { fork, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { idleModelMs, type Pressure } from './speech.ts';

function start() {
  const ext = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  return fork(join(import.meta.dirname, 'model-worker.' + ext), [], {
    // Return large temporary model buffers to macOS between requests.
    env: process.platform === 'darwin' ? { MallocLargeCache: '0' } : {},
    execArgv: [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
}

// Exiting a thread leaves native allocations in the server. A process returns them to macOS.
export function background<Request extends object, Result>(
  spawn: () => ChildProcess = start,
  idleMs = idleModelMs()
) {
  let active: ChildProcess | undefined;
  let pressure: Pressure = 'normal';
  let timer: NodeJS.Timeout | undefined;
  let next = 0;
  let failed = false;
  let retire = false;
  const pending = new Map<number, { resolve: (r: Result) => void; reject: (e: Error) => void }>();

  function stop() {
    clearTimeout(timer);
    const child = active;
    active = undefined;
    retire = false;
    if (child?.pid && child.exitCode === null && !child.killed) child.kill();
    for (const p of pending.values()) p.reject(new Error('Local model stopped'));
    pending.clear();
  }

  function idle() {
    if (!active || pending.size) return;
    if (retire) return stop();
    active.unref();
    active.channel?.unref();
    clearTimeout(timer);
    const delay = pressure === 'normal' ? idleMs : pressure === 'warning' ? 15_000 : 1000;
    timer = setTimeout(stop, delay);
    timer.unref();
  }

  function failedChild(child: ChildProcess) {
    if (active !== child) return;
    failed = true;
    stop();
  }

  function connect() {
    let child: ChildProcess;
    try {
      child = spawn();
    } catch (error) {
      failed = true;
      throw error;
    }
    active = child;
    const fail = () => failedChild(child);
    child.on('error', fail);
    child.once('exit', fail);
    child.once('disconnect', fail);
    child.on(
      'message',
      ({ id, result, error }: { id: number; result: Result; error?: boolean }) => {
        if (active !== child) return;
        const p = pending.get(id);
        if (!p) return;
        pending.delete(id);
        if (error) p.reject(new Error('Local model failed'));
        else p.resolve(result);
        idle();
      }
    );
    return child;
  }

  return {
    retireWhenIdle() {
      if (pending.size) retire = true;
      else stop();
    },
    pressure(level: Pressure) {
      pressure = level;
      if (level !== 'normal' && !pending.size) stop();
      else idle();
    },
    async run(request: Request, fallback: () => Promise<Result>): Promise<Result> {
      if (failed) return fallback();
      clearTimeout(timer);
      try {
        const child = active ?? connect();
        child.ref();
        child.channel?.ref();
        const id = ++next;
        return await new Promise<Result>((resolve, reject) => {
          pending.set(id, { resolve, reject });
          try {
            child.send({ id, ...request }, (err) => {
              if (err) failedChild(child);
            });
          } catch {
            failedChild(child);
          }
        });
      } catch (error) {
        if (!failed) throw error;
        return fallback();
      }
    }
  };
}
