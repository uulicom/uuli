import { fork, type ChildProcess } from 'node:child_process';
import { totalmem } from 'node:os';
import { join } from 'node:path';
import type { SpeechModel } from './whisper.ts';

export type Pressure = 'normal' | 'warning' | 'critical';
export type SpeechRequest = {
  id: number;
  model: SpeechModel;
  samples?: Float32Array;
  hintUuli?: boolean;
};

function start() {
  // A separate process returns ONNX's native allocations to macOS on exit.
  const file = import.meta.url.endsWith('.ts') ? 'speech-worker.ts' : 'speech-worker.js';
  return fork(join(import.meta.dirname, file), [], {
    // Return large temporary model buffers to macOS between requests.
    env: process.platform === 'darwin' ? { MallocLargeCache: '0' } : {},
    execArgv: [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
}

export function idleModelMs(ram = totalmem()) {
  return (ram <= 8 * 2 ** 30 ? 1 : 2) * 60_000;
}

export function speechService({
  spawn = start,
  ram = totalmem(),
  makeRoom
}: {
  spawn?: () => ChildProcess;
  ram?: number;
  makeRoom?: () => void;
} = {}) {
  const idleMs = idleModelMs(ram);
  let pressure: Pressure = 'normal';
  let active: ReturnType<typeof connect> | undefined;
  let next = 0;

  function connect() {
    const child = spawn();
    const pending = new Map<
      number,
      { resolve: (text: string) => void; reject: (error: Error) => void }
    >();
    let timer: NodeJS.Timeout | undefined;
    let recording = false;
    function stop() {
      clearTimeout(timer);
      if (active?.child === child) active = undefined;
      for (const request of pending.values()) request.reject(new Error('Speech process stopped'));
      pending.clear();
      if (child.pid && child.exitCode === null && !child.killed) child.kill();
    }
    function idle() {
      if (pending.size) return;
      child.unref();
      child.channel?.unref();
      clearTimeout(timer);
      // Long shortcut holds renew this lease. Abandoned recordings still release memory.
      const delay = recording
        ? 125_000
        : pressure === 'normal'
          ? idleMs
          : pressure === 'warning'
            ? 15_000
            : 1000;
      timer = setTimeout(stop, delay);
      timer.unref();
    }
    child.on('error', stop);
    child.once('exit', stop);
    child.on('message', ({ id, text }: { id: number; text?: string }) => {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (typeof text === 'string') request.resolve(text);
      else request.reject(new Error('Speech recognition failed'));
      idle();
    });
    return {
      child,
      busy: () => recording || pending.size > 0,
      pressureChanged() {
        if (pending.size) return;
        if (pressure !== 'normal' && !recording) stop();
        else idle();
      },
      request(payload: Omit<SpeechRequest, 'id'>, preview: boolean) {
        clearTimeout(timer);
        child.ref();
        child.channel?.ref();
        // A partial transcript neither ends a hold nor reopens one after the final audio.
        if (!preview) recording = !payload.samples;
        const id = ++next;
        return new Promise<string>((resolve, reject) => {
          pending.set(id, { resolve, reject });
          try {
            child.send({ id, ...payload }, (error) => {
              if (error) stop();
            });
          } catch {
            stop();
          }
        });
      }
    };
  }
  return {
    deferIndexing: () => !!active?.busy(),
    pressure(level: Pressure) {
      if (level === pressure) return;
      pressure = level;
      active?.pressureChanged();
    },
    async run(
      model: SpeechModel,
      samples?: Float32Array,
      { hintUuli = false, preview = false } = {}
    ) {
      if (ram <= 16 * 2 ** 30 || pressure !== 'normal') makeRoom?.();
      active ??= connect();
      return active.request({ model, samples, hintUuli }, preview);
    }
  };
}
