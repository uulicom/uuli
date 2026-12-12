// What is on your list right now, for every screen that shows it: Home, Your list and the
// sidebar's count read one copy, so acting on a card in one place is true everywhere at once.
import type { Ordered } from './order-types.ts';
import type { KeeperView } from './types.ts';
import { listView } from './views.ts';

/** What `/api/keepers/order` answers: the open items and their order, from one read. */
interface Snapshot {
  open: KeeperView[];
  ordered: Ordered;
}

export const kept = $state<{
  open: KeeperView[];
  /** The order of the open list. Null until the first read comes back. */
  ordered: Ordered | null;
  /** True once a read has come back, so a screen never says "nothing" before it knows. */
  loaded: boolean;
}>({ open: [], ordered: null, loaded: false });

// An older poll must never overwrite a more recent sort or edit.
let requested = 0,
  applied = 0;

/**
 * Reads the list and its order as one snapshot, so a card never shows where it just left. A failed
 * read keeps what was shown: a list that could not be read is not an empty one.
 */
export async function refreshKept() {
  const version = ++requested;
  try {
    const r = await fetch('/api/keepers/order');
    if (!r.ok) return;
    const { open, ordered } = (await r.json()) as Snapshot;
    if (version < applied) return;
    applied = version;
    kept.open = open;
    kept.ordered = ordered;
    kept.loaded = true;
  } catch {
    // The core is restarting; the next refresh catches up.
  }
}

/** How many things wait on a decision from you: Your list's Waiting on you, the sidebar's count. */
export const waitingCount = () =>
  kept.ordered ? listView(kept.ordered, kept.open).waitingCount : 0;
