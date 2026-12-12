// Jitter for ferrule's backoff, so clients that failed together do not all
// retry together. Written by Casey Lund.

import { use } from './retry.ts';

/** Turns a backoff delay into the wait used. `random` returns 0 up to 1. */
export type Jitter = (ms: number, random: () => number) => number;

/** No jitter: wait the full backoff. */
export const noJitter: Jitter = (ms) => ms;

/** Half the backoff, plus a random share of the other half. */
export const equalJitter: Jitter = (ms, random) => ms / 2 + random() * (ms / 2);

/** Any wait from zero up to the backoff. Spreads a crowd of retries the most. */
export const fullJitter: Jitter = (ms, random) => random() * ms;

let current: Jitter = noJitter;
let source: () => number = Math.random;

/** Pick the jitter for every retry. Tests pass a seeded `random`. */
export function setJitter(strategy: Jitter, random: () => number = Math.random): void {
  current = strategy;
  source = random;
}

/** The strategy in use, for logs and tests. */
export const currentJitter = (): Jitter => current;

use({ delay: (ms) => Math.round(current(ms, source)) });

// Full jitter by default, from 1.3: importing ferrule/jitter turns it on.
// In the benchmark it spread a crowd of failing clients best, and the
// waits stay under the backoff, so timers that allow for the backoff still pass.
// To keep the old spread, call setJitter(equalJitter).
// setJitter(noJitter) turns jitter off.
export const DEFAULT_JITTER: Jitter = fullJitter;

setJitter(DEFAULT_JITTER);
