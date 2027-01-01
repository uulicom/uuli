import { get, send } from '#lib/api.ts';
import type { UpdateView } from '#lib/server/updates.ts';

import type { RestartItem } from '#lib/server/restart-review.ts';
type Status = UpdateView & { work?: RestartItem[] };

// One local status reader for both the app banner and Settings. The shell
// alone contacts GitHub. A late status read cannot undo a choice.
const path = '/api/updates';
export const updates = $state<{ view?: Status; review?: string; saving: boolean; problem: string }>(
  {
    saving: false,
    problem: ''
  }
);
let generation = 0;
export function watchUpdates(pending: boolean) {
  // A manual check switches to the faster cadence immediately, even if
  // the last idle poll just finished.
  const delay = pending ? 750 : 30000;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  async function read() {
    const request = generation;
    try {
      const view = await get<Status>(updates.review ? path + '?review' : path);
      if (!stopped && request === generation && !updates.saving) {
        updates.view = view;
        if (view.phase !== 'ready' || view.version !== updates.review) updates.review = undefined;
      }
    } catch {
      // The core can temporarily refuse requests while a command runs.
    }
    if (!stopped && updates.view?.current !== '') {
      timer = setTimeout(read, delay);
    }
  }
  void read();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export function stopWork(keys: string[], all = false) {
  return choose(all ? 'stop-all' : 'stop', undefined, undefined, keys);
}

export async function choose(
  action:
    | 'download'
    | 'now'
    | 'later'
    | 'tonight'
    | 'check'
    | 'preferences'
    | 'review'
    | 'wait'
    | 'stop'
    | 'stop-all',
  auto = updates.view?.auto,
  hour = updates.view?.hour,
  keys?: string[],
  channel?: UpdateView['channel']
) {
  if (updates.saving) return;
  updates.saving = true;
  generation++;
  updates.problem = '';
  try {
    const view = await send<Status>(path, 'POST', {
      action,
      version: updates.view?.version,
      auto,
      hour,
      channel,
      keys
    });
    updates.view = view;
    updates.review = view.work && view.phase === 'ready' ? (view.version ?? undefined) : undefined;
  } catch {
    updates.problem = keys
      ? 'Some work may have changed. Check the list and try again.'
      : 'Uuli couldn’t save that choice. Try again.';
  } finally {
    generation++;
    updates.saving = false;
  }
}
