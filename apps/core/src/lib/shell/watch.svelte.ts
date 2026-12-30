// The watcher's state for every screen: whether Uuli is noting your day, any
// breather, and how much is on your list. Polled while the app is open.
import { api, type WatchChange } from '#lib/api.ts';
import type { linuxDaySource } from '#lib/flow/day-choice.ts';
import { toast } from '#lib/ui/toast.svelte.ts';
import { runSave } from '#lib/ui/undo.ts';

export interface WatchView {
  chatSetup?: 'private-mode' | 'connect';
  taskLimit?: import('#lib/no-ai.ts').TextLimit;
  provider?: {
    id: string;
    cli: 'claude' | 'codex' | 'agy' | 'grok' | 'acp';
    issue: 'sign-in' | 'limit' | 'unavailable';
    accessFailed?: boolean;
    failures: number;
    retryAt: number;
    since?: number;
    stalled?: boolean;
  };
  on: boolean;
  daySource?: ReturnType<typeof linuxDaySource>;
  collecting: boolean;
  paused: boolean;
  pausedUntil: string | null;
  pausedIndefinitely: boolean;
  aiSort: boolean;
  messages: boolean;
  calendar: boolean;
  /** "Mail": Apple Mail read with its own yes. */
  mail?: boolean;
  lastSweep: string | null;
  started: string | null;
  moments: number;
  open: number;
  check: number;
}

export const watch = $state<{ view: WatchView | null; inlineSignIn?: string }>({ view: null });

export async function refreshWatch() {
  try {
    const r = await fetch('/api/watch');
    if (r.ok) watch.view = (await r.json()) as WatchView;
  } catch {
    // The core is restarting; the next poll catches up.
  }
}

/**
 * Changes noting the day. A change the core refuses says so in a toast and answers false, so no
 * success line shows; the view is read again either way.
 */
export async function setWatch(change: WatchChange): Promise<boolean> {
  const saved = await runSave(() => api.setWatch(change), toast);
  await refreshWatch();
  return saved !== null;
}

let timer: ReturnType<typeof setInterval> | undefined;
/** Starts polling once; returns a stop function for the layout that started it. */
export function pollWatch(): () => void {
  void refreshWatch();
  window.addEventListener('focus', refreshWatch);
  timer ??= setInterval(() => void refreshWatch(), 20_000);
  return () => {
    window.removeEventListener('focus', refreshWatch);
    clearInterval(timer);
    timer = undefined;
  };
}
