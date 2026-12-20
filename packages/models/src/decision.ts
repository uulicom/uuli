import { assetsDir, usesPacks } from './runtime.ts';
import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, extname } from 'node:path';

const ext = extname(import.meta.filename);
function decisionDir() {
  return usesPacks()
    ? join(assetsDir(), 'uuli', 'decima')
    : join(import.meta.dirname, '../dev-assets/decima');
}
let active: ReturnType<typeof start> | undefined;
let pressured = false;
function start(dir: string) {
  // ONNX can retain native allocations after a thread exits. Give this optional
  // model a process of its own so idle and pressure both return all its memory.
  const worker = fork(join(import.meta.dirname, 'decision-worker' + ext), [dir], {
    cwd: dir,
    env: {},
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
  const waiting = new Map<number, (score: number | null) => void>();
  let next = 0;
  let timer: NodeJS.Timeout;
  function expire(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(stop, ms);
    timer.unref();
  }
  function stop() {
    clearTimeout(timer);
    if (active?.worker === worker) active = undefined;
    for (const resolve of waiting.values()) resolve(null);
    waiting.clear();
    if (worker.pid && worker.exitCode === null && !worker.killed) worker.kill();
  }
  worker.on('error', stop);
  worker.once('exit', () => {
    if (active?.worker === worker) stop();
  });
  worker.on('message', ({ id, score }: { id?: number; score?: number }) => {
    if (active?.worker !== worker) return;
    if (id !== undefined) {
      waiting.get(id)?.(score ?? null);
      waiting.delete(id);
    }
    if (!waiting.size) {
      worker.unref();
      expire(30000);
    }
  });
  worker.unref();
  expire(30000);
  return {
    worker,
    stop,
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

export function decisionPressure(high: boolean) {
  pressured = high;
  if (high) active?.stop();
}

export function prepareDecision() {
  const dir = decisionDir();
  if (pressured || !existsSync(join(dir, 'pairs.bin'))) return false;
  active ??= start(dir);
  active.warm();
  return true;
}

export async function decideLaunch(words: string) {
  if (!prepareDecision()) return null;
  return active!.ask(words);
}
