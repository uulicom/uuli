// The first run's yes to messages and the calendar also turns on noting the day. Noting starts
// once the run is done, as the persona eval does it, so its first sweep never races the scan.
import type { RunEvent } from '@uuli/contract';

/** The part of a run this needs: whether it ended, what it said, and a way to listen. */
interface Run {
  done: boolean;
  events: RunEvent[];
  listeners: Set<(e: RunEvent) => void>;
}

const finished = (e: RunEvent) => e.type === 'stage' && e.stage === 'done';

/**
 * Turns noting the day on when `run` finishes well; a failed run leaves it off. The watcher loads
 * only then, and `turnOn` is replaced in tests.
 */
export function noteAfterRun(
  run: Run,
  turnOn: () => Promise<unknown> = () => import('./watch/sweep.ts').then((m) => m.setWatch('on'))
): void {
  const start = () =>
    void turnOn().catch((e) => console.error('uuli: noting the day after the run failed', e));
  if (run.events.some(finished)) return start();
  if (run.done) return;
  const listen = (e: RunEvent) => {
    if (e.type === 'error') run.listeners.delete(listen);
    if (!finished(e)) return;
    run.listeners.delete(listen);
    start();
  };
  run.listeners.add(listen);
}
