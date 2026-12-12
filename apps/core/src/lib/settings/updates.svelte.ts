import { get, send } from '#lib/api.ts';
import type { UpdateView } from '#lib/server/updates.ts';

// One poll for the whole app, including the Settings panel. A late read cannot undo a click.
const path = '/api/updates';
export const updates = $state<{ view?: UpdateView; saving: boolean; problem: string }>({
  saving: false,
  problem: ''
});
let generation = 0;
export function watchUpdates() {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  async function read() {
    const request = generation;
    try {
      const view = await get<UpdateView>(path);
      if (!stopped && request === generation && !updates.saving) updates.view = view;
    } catch {
      // The core can temporarily refuse requests while a command runs.
    }
    if (!stopped && updates.view?.current !== '') timer = setTimeout(read, 5000);
  }
  void read();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export async function choose(
  action: 'now' | 'later' | 'tonight' | 'check' | 'preferences',
  auto = updates.view?.auto,
  hour = updates.view?.hour
) {
  if (updates.saving) return;
  updates.saving = true;
  generation++;
  updates.problem = '';
  try {
    updates.view = await send<UpdateView>(path, 'POST', {
      action,
      version: updates.view?.version,
      auto,
      hour
    });
  } catch {
    updates.problem = 'Uuli couldn’t save that choice. Try again.';
  } finally {
    generation++;
    updates.saving = false;
  }
}
