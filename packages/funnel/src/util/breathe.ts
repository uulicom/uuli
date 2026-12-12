// Giving the thread back. A scanner's loop over thousands of rows runs on the server's thread when
// the scan runs in place (a test, or a worker that could not start), and the app's answer to a
// click waits behind it. `breathe` hands the thread back for a moment when it has been held this
// long, so a loop that calls it stays out of the way. The same as `@uuli/memory`'s, which the
// funnel does not import.
const SLICE_MS = 15;
let held = performance.now();

/** Yields to timers and requests when the thread has been held `SLICE_MS` or longer. */
export async function breathe(): Promise<void> {
  if (performance.now() - held < SLICE_MS) return;
  await new Promise<void>((resolve) => setImmediate(resolve));
  held = performance.now();
}
