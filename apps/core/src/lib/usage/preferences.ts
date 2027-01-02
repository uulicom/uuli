// What the Usage page remembers in this window's storage. The period is shared with the sidebar's
// Usage popover. The tab is the page's own, so a choice in the popover never moves it.
import { dayOf } from '@uuli/contract';
import { PERIODS, rangeProblem, shared, type Period, type Span } from './span.ts';

export const PERIOD_KEY = 'uuli.usage.period';
/** 90 days or chosen days. The popover has neither, so they stay out of the shared period. */
export const SPAN_KEY = 'uuli.usage.dashboard.span';
export const TAB_KEY = 'uuli.usage.dashboard.tab';
export const TABS = ['tokens', 'cost', 'limits'] as const;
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
 * The page's span: its own choice, or the shared period without one. Every pick in the popover
 * clears the page's own (`savePreference`), so the newest pick wins even while the page is closed.
 * Days too old to report are dropped.
 */
export function savedSpan(today = dayOf(new Date())): Span {
  try {
    const own = JSON.parse(localStorage.getItem(SPAN_KEY) ?? 'null');
    if (own === '90d') return own;
    const { from, to } = own;
    if (!rangeProblem(from, to, today)) return { from, to };
  } catch {}
  return savedPeriod();
}
export function saveSpan(span: Span) {
  const period = shared(span);
  if (period) savePeriod(period);
  write(SPAN_KEY, JSON.stringify(period ? null : span));
}
/**
 * Follow a period picked outside the page: in the sidebar's popover, which sends this window a
 * storage event, or in another window. Another window's pick of the period already saved changes
 * only the page's own span, so a cleared span counts too. The picker has saved everything: a
 * follower only shows it. Returns the way to stop.
 */
export function followPeriod(
  follow: (period: Period) => void,
  from: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window
) {
  function sync(event: Event) {
    const { key, newValue } = event as StorageEvent;
    // A null key means all of storage was cleared.
    if (key === PERIOD_KEY || key === null || (key === SPAN_KEY && newValue === 'null'))
      follow(savedPeriod());
  }
  from.addEventListener('storage', sync);
  return () => from.removeEventListener('storage', sync);
}
export const savedTab = () => read(TAB_KEY, TABS, 'tokens');
export const saveTab = (value: Tab) => write(TAB_KEY, value);
/** A link's own tab, when it names a real one. */
export const linkedTab = (value: string | null) => TABS.find((t) => t === value);
