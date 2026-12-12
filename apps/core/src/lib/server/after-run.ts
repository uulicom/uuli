// What a run starts and never waits on (reading the passages for meaning, the parts of the user's
// life) waits for the reveal to finish playing (docs/decisions/2026-12-08_the-server-never-holds-its-thread.md).
// It needs every core and the AI login, and the reveal playing needs the window to keep up: on
// 8 Dec the window froze while both ran beside the reveal.
//
// Only a run started from the screen waits (`hold`): the screen says when its reveal stopped
// playing (`POST /api/run/played`). Tests, the eval and scripts have no screen, so their work
// starts at once. Work held longer than `HOLD_MAX_MS` starts anyway, so a closed window never
// leaves it waiting for ever.
import { mark } from './timing.ts';

/** The longest after-run work waits for a reveal that never says it stopped. */
export const HOLD_MAX_MS = 10 * 60_000;

export type AfterRunState = 'waiting for the reveal' | 'running' | 'done';

interface Held {
  run: string;
  played: boolean;
  jobs: { name: string; start: () => Promise<unknown> }[];
  running: number;
  state: AfterRunState;
  timer?: ReturnType<typeof setTimeout>;
}

const g = globalThis as unknown as { uuliAfterRun?: Held | null };

/** Holds the after-run work of run `id` until its reveal has played. */
export function hold(run: string): void {
  clearTimeout(g.uuliAfterRun?.timer);
  g.uuliAfterRun = { run, played: false, jobs: [], running: 0, state: 'waiting for the reveal' };
}

/**
 * Starts `start` now, or once the reveal of the held run has played. `name` goes in the timing
 * log, so a run's line says when its after-run work began.
 */
export function afterReveal(run: string, name: string, start: () => Promise<unknown>): void {
  const held = g.uuliAfterRun;
  if (!held || held.run !== run || held.played) {
    void begin(held?.run === run ? held : null, name, start);
    return;
  }
  held.jobs.push({ name, start });
  mark('after-run.waiting', { job: name }, true);
  held.timer ??= setTimeout(() => played(run, 'cap'), HOLD_MAX_MS);
  held.timer.unref?.();
}

/**
 * The screen says the reveal stopped playing (it reached its summary, or the screen closed): the
 * held work starts. With no `run`, the run held now.
 */
export function played(run?: string, why: 'played' | 'cap' = 'played'): void {
  const held = g.uuliAfterRun;
  if (!held || (run && held.run !== run) || held.played) return;
  held.played = true;
  clearTimeout(held.timer);
  if (held.jobs.length) mark('after-run.release', { why, jobs: held.jobs.length }, true);
  const jobs = held.jobs.splice(0);
  for (const j of jobs) void begin(held, j.name, j.start);
  if (!jobs.length && !held.running) held.state = 'done';
}

async function begin(
  held: Held | null,
  name: string,
  start: () => Promise<unknown>
): Promise<void> {
  if (held) {
    held.running++;
    held.state = 'running';
  }
  try {
    await start();
  } catch (e) {
    console.error(`uuli: after-run work (${name}) failed`, e);
  } finally {
    if (held && --held.running === 0 && !held.jobs.length) held.state = 'done';
  }
}

/** Where the held run's after-run work is, or null when no run is held. */
export function afterRunState(run?: string): AfterRunState | null {
  const held = g.uuliAfterRun;
  if (!held || (run && held.run !== run)) return null;
  return held.state;
}

/** True while a reveal plays and its run's after-run work waits for it. */
export function revealPlaying(): boolean {
  const held = g.uuliAfterRun;
  return !!held && !held.played;
}
