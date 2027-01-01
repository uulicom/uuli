// What the Usage page remembers in this window's storage. The period is shared with the sidebar's
// Usage popover. The tab is the page's own, so a choice in the popover never moves it.
import { PERIODS, type Period } from './report.ts';

export const PERIOD_KEY = 'uuli.usage.period';
export const TAB_KEY = 'uuli.usage.dashboard.tab';
export const TABS = ['tokens', 'limits'] as const;
export type Tab = (typeof TABS)[number];

function read<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const saved = localStorage.getItem(key);
    return allowed.find((v) => v === saved) ?? fallback;
  } catch {
    return fallback;
  }
}
// Storage can be blocked or full. The choice still holds while the page is open.
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

export const savedPeriod = () => read(PERIOD_KEY, PERIODS, '24h');
export const savePeriod = (value: Period) => write(PERIOD_KEY, value);
/**
 * Follow a period picked outside the page: in the sidebar's popover, which sends this window a
 * storage event, or in another window. Returns the way to stop.
 */
export function followPeriod(
  follow: (period: Period) => void,
  from: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window
) {
  function sync(event: Event) {
    const { key } = event as StorageEvent;
    // A null key means all of storage was cleared.
    if (key === PERIOD_KEY || key === null) follow(savedPeriod());
  }
  from.addEventListener('storage', sync);
  return () => from.removeEventListener('storage', sync);
}
export const savedTab = () => read(TAB_KEY, TABS, 'tokens');
export const saveTab = (value: Tab) => write(TAB_KEY, value);
/** A link's own tab, when it names a real one. */
export const linkedTab = (value: string | null) => TABS.find((t) => t === value);
