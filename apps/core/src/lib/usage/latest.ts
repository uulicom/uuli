/**
 * One request at a time. Starting another drops the one before it: its answer or failure is never
 * used, even when it arrives last or its fetch ignores the abort.
 */
export function latest() {
  let current: AbortController | undefined;
  return {
    async run<T>(
      load: (signal: AbortSignal) => Promise<T>,
      done: (answer: T) => void,
      failed: () => void
    ) {
      current?.abort();
      const { signal } = (current = new AbortController());
      let answer: T;
      try {
        answer = await load(signal);
      } catch {
        if (!signal.aborted) failed();
        return;
      }
      if (!signal.aborted) done(answer);
    },
    stop: () => current?.abort()
  };
}
