// Giving the server's thread back. PGlite runs on the server's own thread, and a long run of
// queries, each answered at once, never lets a timer or a request in. `breathe` hands the thread
// back for a moment when it has been held this long, so a loop that calls it stays out of the way.
const SLICE_MS = 15;
let held = performance.now();

/** Yields to timers and requests when the thread has been held `SLICE_MS` or longer. */
export async function breathe(): Promise<void> {
  if (performance.now() - held < SLICE_MS) return;
  await new Promise<void>((resolve) => setImmediate(resolve));
  held = performance.now();
}
