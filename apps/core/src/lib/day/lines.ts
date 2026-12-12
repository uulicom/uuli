import { clock, daysBetween, type Day } from '@uuli/contract';
import { notingOf, type Noting } from '#lib/keepers/filled.ts';
import type { WatchView } from '#lib/shell/watch.svelte.ts';

/**
 * The site to print after a page line's title on the Day page, or null when there is none or it
 * would say the same thing twice. With "Searches and pages" off a visit keeps no page title, so
 * the watcher stores its site as both title and detail, and printing both reads "site · site".
 */
export function pageDetail(title: string, detail: string | null): string | null {
  if (!detail?.trim()) return null;
  if (detail.trim().toLowerCase() === title.trim().toLowerCase()) return null;
  return detail;
}

/** What the line for an empty today reads from the watcher's state (`watch.view`). */
export type NotingNow = Pick<WatchView, 'on' | 'paused' | 'pausedUntil'>;

/** What fills the day, said where nothing explains why it is empty. */
const BUILDS_UP = 'While Uuli notes your day, it builds up here hour by hour.';

/** The watcher off, as Your list and the Day page say it. */
export const NOT_NOTING = "Uuli isn't noting your day, so nothing is read.";

/**
 * The watcher off, as Home says it, where the button to turn it on sits in the sentence:
 * "Uuli is off. Turn it on to keep your list current."
 */
export const HOME_OFF = {
  before: 'Uuli is off.',
  button: 'Turn it on',
  after: 'to keep your list current.'
} as const;

/** A breather, as Home, Your list and the Day page say it. No end time means until the user is back. */
export const breatherLine = (pausedUntil: string | null): string =>
  pausedUntil
    ? `Uuli is on a breather until ${clock(new Date(pausedUntil))}, so nothing is read until then.`
    : 'Uuli is on a breather until you are back, so nothing is read.';

/** The line for each state the watcher can be in. A new state fails the type check until it has one. */
const EMPTY_TODAY: Record<Noting, (v: NotingNow) => string> = {
  on: () => BUILDS_UP,
  paused: (v) => breatherLine(v.pausedUntil),
  off: () => `${NOT_NOTING} You can start it at the foot of the sidebar.`
};

/**
 * The line under "Nothing noted yet today.", for today only. Until the watcher's state is read it
 * gives no reason, so the page never says Uuli is off before it knows.
 */
export function emptyTodayLine(v: NotingNow | null): string {
  return v === null ? BUILDS_UP : EMPTY_TODAY[notingOf(v)](v);
}

/**
 * The days to pick from, in time order: today always, the day shown, and the noted days nearest
 * today, at most `max`. Days ahead (a coming event) sit after today, never before it.
 */
export function dayTabs(noted: Day[], today: Day, shown: Day | null, max = 10): Day[] {
  const all = [...new Set([...noted, today, ...(shown ? [shown] : [])])];
  const near = all
    .sort((a, b) => Math.abs(daysBetween(today, a)) - Math.abs(daysBetween(today, b)))
    .slice(0, max);
  if (shown && !near.includes(shown)) near[near.length - 1] = shown;
  return near.sort();
}
