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
    env: {},
    execArgv: [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
}

export function speechService(spawn: () => ChildProcess = start, ram = totalmem()) {
  const idleMs = (ram <= 8 * 2 ** 30 ? 5 : ram <= 16 * 2 ** 30 ? 10 : 15) * 60_000;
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
      // A press can precede the final audio by the full two-minute shortcut hold.
      const delay =
        pressure === 'normal'
          ? idleMs
          : recording
            ? 125_000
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
      pressureChanged() {
        if (pending.size) return;
        if (pressure !== 'normal' && !recording) stop();
        else idle();
      },
      request(payload: Omit<SpeechRequest, 'id'>) {
        clearTimeout(timer);
        child.ref();
        child.channel?.ref();
        recording = !payload.samples;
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
    pressure(level: Pressure) {
      if (level === pressure) return;
      pressure = level;
      active?.pressureChanged();
    },
    async run(model: SpeechModel, samples?: Float32Array, hintUuli = false) {
      active ??= connect();
      return active.request({ model, samples, hintUuli });
    }
  };
}

const speech = speechService();
export const speechPressure = speech.pressure;
export async function prepareSpeech(model: SpeechModel) {
  await speech.run(model);
}

export function transcribe(
  samples: Float32Array,
  { model, hintUuli }: { model: SpeechModel; hintUuli?: boolean }
) {
  return speech.run(model, samples, hintUuli);
}
