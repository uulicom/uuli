// ferrule: retry an async job with exponential backoff. The core loop stays small:
// anything beyond the backoff is a plugin, added with use(), that can stop the loop or change the wait.

export interface RetryOptions {
  baseMs?: number; // the first wait, in ms. Default 100.
  maxDelayMs?: number; // the longest any one wait may be. Default 30 seconds.
  factor?: number; // how much each wait grows after a failure. Default 2.
  shouldRetry?: (error: unknown) => boolean; // false gives up at once, for example on a 400
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void; // after each failure, before the wait
}

export interface Failure {
  error: unknown;
  attempt: number;
  options: RetryOptions;
}

export interface Plugin {
  /** Throw to stop before an attempt starts. */
  beforeAttempt?(attempt: number, options: RetryOptions): void;
  /** Return true to give up and rethrow the error. */
  giveUp?(failure: Failure): boolean;
  /** Change the wait. Plugins apply in the order they were added. */
  delay?(ms: number, failure: Failure): number;
  /** Wait in its own way. The first plugin to return a promise is used. */
  wait?(ms: number, options: RetryOptions): Promise<void> | undefined;
}

const plugins: Plugin[] = [];

/** Add a plugin to every retry. ferrule's own options use this too. */
export function use(plugin: Plugin): void {
  plugins.push(plugin);
}

/** The wait after failed attempt number `attempt`, before plugins change it. */
export function backoffDelay(attempt: number, options: RetryOptions = {}): number {
  const base = options.baseMs ?? 100;
  const factor = options.factor ?? 2;
  const cap = options.maxDelayMs ?? 30_000;
  return Math.min(cap, base * factor ** (attempt - 1));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run `job` until it succeeds, waiting longer after each failure. */
export async function retry<T>(job: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    for (const p of plugins) p.beforeAttempt?.(attempt, options);
    try {
      return await job(attempt);
    } catch (error) {
      const failure: Failure = { error, attempt, options };
      if (options.shouldRetry?.(error) === false) throw error;
      if (plugins.some((p) => p.giveUp?.(failure))) throw error;
      let ms = backoffDelay(attempt, options);
      for (const p of plugins) if (p.delay) ms = p.delay(ms, failure);
      options.onRetry?.(error, attempt, ms);
      await (plugins.map((p) => p.wait?.(ms, options)).find(Boolean) ?? sleep(ms));
    }
  }
}

// Max attempts: give up after a set number of tries, and rethrow the last error.

export interface RetryOptions {
  /** Give up after this many attempts in all, the first one included. Default 5. */
  maxAttempts?: number;
}

export const DEFAULT_MAX_ATTEMPTS = 5;

/** The limit for these options. A limit below 1 is a mistake, so it throws. */
export function maxAttemptsOf(options: RetryOptions): number {
  const max = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (!(max >= 1)) throw new RangeError(`maxAttempts must be 1 or more, got ${max}`);
  return max;
}

use({ giveUp: ({ attempt, options }) => attempt >= maxAttemptsOf(options) });

// Stop a retry with an AbortSignal. An abort ends the current wait at once,
// and no new attempt starts. retry() then rejects with the signal's reason.

export interface RetryOptions {
  /** Abort this to stop retrying. */
  signal?: AbortSignal;
}

/** Like sleep(), but rejects as soon as `signal` aborts. */
export function sleepUnless(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

use({
  beforeAttempt: (_attempt, { signal }) => signal?.throwIfAborted(),
  wait: (ms, { signal }) => (signal ? sleepUnless(ms, signal) : undefined),
});
