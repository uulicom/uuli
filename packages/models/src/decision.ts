import { assetsDir, usesPacks } from './runtime.ts';
import type { Pressure } from './speech.ts';
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, extname } from 'node:path';

const ext = extname(import.meta.filename);
function decisionDir() {
  return usesPacks()
    ? join(assetsDir(), 'uuli', 'decima')
    : join(import.meta.dirname, '../dev-assets/decima');
}
function start() {
  const dir = decisionDir();
  if (!existsSync(join(dir, 'pairs.bin'))) return;
  // ONNX can retain native allocations after a thread exits. Give this optional
  // model a process of its own so idle and pressure both return all its memory.
  return fork(join(import.meta.dirname, 'decision-worker' + ext), [dir], {
    cwd: dir,
    env: {},
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
}

function manageWorker(worker: ChildProcess, onStop: () => void) {
  let stopped = false;
  let retire = false;
  const waiting = new Map<number, (score: number | null) => void>();
  let next = 0;
  let timer: NodeJS.Timeout;
  function expire(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(stop, ms);
    timer.unref();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    onStop();
    for (const resolve of waiting.values()) resolve(null);
    waiting.clear();
    if (worker.pid && worker.exitCode === null && !worker.killed) worker.kill();
  }
  worker.on('error', stop);
  worker.once('exit', stop);
  worker.on('message', ({ id, score }: { id?: number; score?: number }) => {
    if (stopped) return;
    if (id !== undefined) {
      waiting.get(id)?.(score ?? null);
      waiting.delete(id);
    }
    if (!waiting.size) {
      if (retire) return stop();
      worker.unref();
      expire(30000);
    }
  });
  worker.unref();
  expire(30000);
  return {
    pressure(level: Pressure) {
      retire = level !== 'normal';
      if (level === 'critical' || (retire && !waiting.size)) stop();
    },
    warm() {
      if (!waiting.size) expire(30000);
    },
    ask(words: string) {
      if (waiting.size >= 2) return Promise.resolve(null);
      const id = ++next;
      worker.ref();
      expire(3000);
      return new Promise<number | null>((resolve) => {
        waiting.set(id, resolve);
        worker.send({ id, words }, (error) => {
          if (error) stop();
        });
      });
    }
  };
}

export function decisionService(spawn: typeof start) {
  let active: ReturnType<typeof manageWorker> | undefined;
  let pressured = false;
  function prepare() {
    if (pressured) return;
    if (!active) {
      const worker = spawn();
      if (!worker) return;
      active = manageWorker(worker, () => {
        active = undefined;
      });
    }
    active.warm();
    return active;
  }
  return {
    pressure(level: Pressure) {
      pressured = level !== 'normal';
      active?.pressure(level);
    },
    prepare: () => !!prepare(),
    async decide(words: string) {
      return prepare()?.ask(words) ?? null;
    }
  };
}

const service = decisionService(start);
export const prepareDecision = service.prepare;
export const decideLaunch = service.decide;

export function decisionPressure(level: Pressure | boolean) {
  service.pressure(typeof level === 'boolean' ? (level ? 'critical' : 'normal') : level);
}
