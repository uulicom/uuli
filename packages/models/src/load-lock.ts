// One model load at a time in the whole process, across every thread.
//
// ONNX Runtime is not safe to start two sessions at once on two threads of one process when a
// model's weights sit in a file beside it (`model_quantized.onnx_data`, `light.ts`
// `mappedOptions`): the path of one model's weights file leaks into the other's. Seen on 8 Dec as
// "file_size: Is a directory [.../uuli/moments/onnx]" and, reproduced with five threads loading at
// once, as a moments load reading ".../Xenova/bge-small-/model_quantized.onnx_data". Running a
// model that has loaded is safe; only the loading is held here.
//
// The lock is one shared integer: 0 when free, else the holder's thread id plus one. The server's
// thread makes it and hands it to each thread it starts (`workerData.loadLock`); a thread waits
// for it without blocking (`Atomics.waitAsync`). A thread that is stopped while it holds the lock
// is released by its starter (`releaseHeldBy`), so no load waits forever.
import { isMainThread, threadId, workerData } from 'node:worker_threads';

const given = !isMainThread ? (workerData as { loadLock?: unknown } | null)?.loadLock : undefined;

/** The process's lock. The server's thread passes it to every thread it starts. */
export const loadLock: Int32Array =
  given instanceof Int32Array ? given : new Int32Array(new SharedArrayBuffer(4));

const me = threadId + 1;

/** `Atomics.waitAsync` (Node 16 and later; the shared TypeScript lib predates its types). */
const waitAsync = (
  Atomics as unknown as {
    waitAsync: (
      a: Int32Array,
      at: number,
      value: number
    ) => { async: boolean; value: Promise<string> | string };
  }
).waitAsync;

async function acquire(): Promise<void> {
  // A pending wait alone does not keep a thread alive, so a timer does while it waits.
  let alive: ReturnType<typeof setInterval> | undefined;
  try {
    for (;;) {
      const held = Atomics.compareExchange(loadLock, 0, 0, me);
      if (held === 0) return;
      alive ??= setInterval(() => {}, 60_000);
      const wait = waitAsync(loadLock, 0, held);
      if (wait.async) await wait.value;
    }
  } finally {
    if (alive) clearInterval(alive);
  }
}

function release(): void {
  if (Atomics.compareExchange(loadLock, 0, me, 0) === me) Atomics.notify(loadLock, 0);
}

/** Runs one model load with no other load in the process at the same time. */
export async function underLoadLock<T>(load: () => Promise<T>): Promise<T> {
  await acquire();
  try {
    return await load();
  } finally {
    release();
  }
}

/** Frees the lock if a stopped thread (`threadId`) still holds it. */
export function releaseHeldBy(stopped: number): void {
  if (Atomics.compareExchange(loadLock, 0, stopped + 1, 0) === stopped + 1)
    Atomics.notify(loadLock, 0);
}
