// The watcher's switches, kept in the `watch` setting. Its own file so the day's processors can
// read it without importing the sweep, which runs them.
import { memory } from '@uuli/memory';

export interface WatchState {
  on: boolean;
  /** ISO time the breather ends; null when not paused. */
  pausedUntil: string | null;
  /**
   * "Let my AI sort what Uuli flags": the user's own AI reads new lines for the list (step 1 of the
   * one path in, `path.ts`). On unless the user turned it off (`aiSortChosen`).
   */
  aiSort: boolean;
  /** The user flipped the switch themselves; until then it is on, whatever an older save holds. */
  aiSortChosen?: boolean;
  /** "Note window titles", on Windows and Linux, where no system prompt asks first. Unset until answered. */
  titles?: boolean;
  lastSweep?: string;
  /** When Uuli started noting: earlier messages live in memory, not on the list. */
  started?: string;
  /** What the last sweep did, for the status line. */
  last?: { messages: number; keepers: number; visits: number; files: number; ms: number };
}

const DEFAULT: WatchState = { on: false, pausedUntil: null, aiSort: true };

/**
 * The switches as they stand. Sorting is on until the user chooses: a save from before it was on by
 * default (docs/decisions/2026-12-08_one-path-into-your-list.md) holds `aiSort: false` they never
 * picked.
 */
export async function watchState(): Promise<WatchState> {
  const s = await (await memory()).getSetting<WatchState>('watch');
  const state = { ...DEFAULT, ...(s ?? {}) };
  return { ...state, aiSort: state.aiSortChosen ? state.aiSort : true };
}

export async function saveState(s: WatchState): Promise<void> {
  await (await memory()).setSetting('watch', s);
}

/** True while collection may read: on, and not in a breather. */
export function collecting(s: WatchState, now = new Date()): boolean {
  if (!s.on) return false;
  return !s.pausedUntil || new Date(s.pausedUntil) <= now;
}
