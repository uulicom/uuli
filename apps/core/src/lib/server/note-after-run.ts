// Start only after a successful scan and a separate opt-in.
import type { RunEvent, AccessChoice } from '@uuli/contract';
import { os } from '@uuli/platform';
import { mayNote } from '../flow/day-choice.ts';

async function startIfAllowed() {
  const { memory } = await import('@uuli/memory');
  const saved = await (await memory()).getSetting<AccessChoice>('access');
  if (mayNote(saved, true, os)) await (await import('./watch/sweep.ts')).setWatch('on');
}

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
export function noteAfterRun(run: Run, turnOn: () => Promise<unknown> = startIfAllowed): void {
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
