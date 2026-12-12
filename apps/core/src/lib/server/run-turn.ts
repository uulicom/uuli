// The run's turn: a run and a Forget never overlap, or a Forget mid-run would be written back by
// the rest of the run. Each holds the turn for all of its work.
//
// The Mirror's turn: short, so a look never waits for a scan. A look takes it to read its inputs
// with the count of Forgets, and again to write only if the count has not moved. Forget deletes
// what a look reads and moves the count in it.

// The turns and the count live on globalThis, so a development reload of this module keeps them.
const g = globalThis as unknown as {
  uuliRunTurn?: Promise<unknown>;
  uuliMirrorTurn?: Promise<unknown>;
  uuliForgets?: number;
};

/**
 * Runs `job` after every run and Forget queued before it, however that one ended. The outermost
 * turn: inside it a job may take the Mirror's, writing and log turns, in that order, never the
 * other way round. Nothing inside a run calls Forget or starts a run, so no job waits on itself.
 */
export function inRunTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = (g.uuliRunTurn ?? Promise.resolve()).then(job, job);
  // The turn only orders jobs; each caller gets its own job's failure.
  g.uuliRunTurn = next.catch(() => {});
  return next;
}

/**
 * Runs `job` after every Mirror read, Mirror write and Forget delete queued before it. The
 * innermost turn: a job here takes no other turn and never calls the AI.
 */
export function inMirrorTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = (g.uuliMirrorTurn ?? Promise.resolve()).then(job, job);
  // The turn only orders jobs; each caller gets its own job's failure.
  g.uuliMirrorTurn = next.catch(() => {});
  return next;
}

/** How many Forgets have deleted what a Mirror look reads, in this process. */
export function forgetsSoFar(): number {
  return g.uuliForgets ?? 0;
}

/** Counts one more Forget; called by Forget in the Mirror's turn, after its deletes there. */
export function countForget(): void {
  g.uuliForgets = forgetsSoFar() + 1;
}
