// Every scanner starts a process through the platform's `run`: an argument
// array, a time limit, never a shell, never a throw, and on Windows never a
// path from the root of a drive (`/usr/bin/mdls`), which any account may plant.
export { run } from '@uuli/platform';

/** Runs `fn` over `items` with at most `limit` in flight, keeping order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
