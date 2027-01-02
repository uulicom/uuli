// Network failures and browser decode errors share one bounded retry budget.
export async function retryImage(
  attempt: () => Promise<boolean>,
  signal: AbortSignal,
  delays = [250, 1000, 2500]
) {
  for (let i = 0; !signal.aborted; i++) {
    try {
      if (await attempt()) return !signal.aborted;
    } catch {
      /* Retry transient failures. */
    }
    if (i >= delays.length || signal.aborted) break;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, delays[i]);
      signal.addEventListener('abort', done, { once: true });
    });
  }
  return false;
}
