import { clock, daysBetween, type Day } from '@uuli/contract';
import { notingOf, type Noting } from '#lib/keepers/filled.ts';
import type { WatchView } from '#lib/shell/watch.svelte.ts';
import { plural } from '#lib/settings/words.ts';

/** App time is sampled. A short visit is neither zero nor a whole minute. */
export function linuxAppTime(minutes: number, compact = false): string {
  const unit = compact ? 'm' : ' min';
  if (minutes > 0 && minutes < 1) return `<1${unit}`;
  const whole = Math.round(minutes);
  if (whole < 60) return `${whole}${unit}`;
  const rest = whole % 60;
  return `${Math.floor(whole / 60)}h${rest ? ` ${rest}m` : ''}`;
}

/** Only changes to the running day should cause another read of the fact sheet. */
export function dayRevision(
  v: Pick<WatchView, 'moments' | 'lastSweep' | 'open' | 'check' | 'collecting'> | null
): string {
  return v ? [v.moments, v.lastSweep, v.open, v.check, v.collecting].join('|') : '';
}

/** The day reader notes a Claude Code project once per hour, even with several session logs. */
export function linuxProjectCount(n: number): string {
  return plural(n, 'Claude Code entry', 'Claude Code entries');
}

/** Only name activity the desktop actually reported. File changes can fill a day on their own. */
export function linuxDayLine(moments: readonly { kind: string; minutes: number | null }[]): string {
  const count = (kind: string) => moments.filter((m) => m.kind === kind).length;
  const minutes = moments
    .filter((m) => m.kind === 'focus')
    .reduce((s, m) => s + (m.minutes ?? 0), 0);
  const parts: string[] = [];
  if (minutes > 0) {
    const time = minutes < 1 ? 'Less than a minute' : linuxAppTime(minutes);
    parts.push(`${time} in apps`);
  }
  for (const [kind, label] of [
    ['visit', 'page visit'],
    ['file', 'file change']
  ] as const) {
    const n = count(kind);
    if (n) parts.push(plural(n, label));
  }
  const projects = count('agent');
  if (projects) parts.push(linuxProjectCount(projects));
  return parts.length ? parts.join(' · ') : 'Activity Uuli noted on this computer.';
}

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
