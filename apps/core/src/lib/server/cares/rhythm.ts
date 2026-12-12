// A care's rhythm (docs/decisions/2026-11-26_uuli-keeps-what-you-tell-it.md): a care done again
// and again, such as checking in on someone, has days between nudges and a last done (Done on a
// nudge, or a chat line Uuli noted), and recall says when it was last done and whether it is due.
// Pure, so each rule is tested alone.
import type { Care } from './store.ts';

const DAY = 86_400_000;

/** The rhythms the person can pick, in days. 0 is never. */
export const RHYTHMS = [3, 7, 14, 30, 0] as const;

/** How long Not now rests a nudge. */
export const REST_MS = DAY;

type Timed = Pick<
  Care,
  | 'status'
  | 'your_words'
  | 'every_days'
  | 'last_done'
  | 'last_seen'
  | 'rest_until'
  | 'answered'
  | 'found'
>;

const time = (s: string | null) => (s ? Date.parse(s) : Number.NaN);

/**
 * When they last did it: Done or a noted chat line, and for staying in touch, the last message
 * too. A care in their own words names what they want to do ("call her on Sundays"), which a
 * message does not show, so then only Done and their own word count.
 */
export function lastDone(c: Timed): Date | null {
  const t = Math.max(
    ...[time(c.last_done), c.your_words ? Number.NaN : time(c.last_seen)].filter(
      (x) => !Number.isNaN(x)
    )
  );
  return Number.isFinite(t) ? new Date(t) : null;
}

/** When a nudge is due next, or null with no rhythm or nudges off. */
export function dueAt(c: Timed): Date | null {
  if (!c.every_days) return null;
  const from = lastDone(c)?.getTime() ?? time(c.answered ?? c.found);
  return Number.isNaN(from) ? null : new Date(from + c.every_days * DAY);
}

/** Whether to nudge now: a care the person said yes to, with a rhythm, due, and not resting. */
export function isDue(c: Timed, now: Date): boolean {
  if (c.status !== 'confirmed' && c.status !== 'adjusted') return false;
  const at = dueAt(c);
  if (!at || at.getTime() > now.getTime()) return false;
  return !(time(c.rest_until) > now.getTime());
}

/** Whole days between two times, by the calendar where `now` is. */
function daysBetween(a: Date, b: Date): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(b) - day(a)) / DAY);
}

/** "today", "yesterday", "3 days ago", "2 weeks ago". */
export function ago(d: Date, now: Date): string {
  const n = Math.max(0, daysBetween(d, now));
  if (n === 0) return 'today';
  if (n === 1) return 'yesterday';
  if (n < 14) return `${n} days ago`;
  if (n < 60) return `${Math.round(n / 7)} weeks ago`;
  return `${Math.round(n / 30)} months ago`;
}

/** "tomorrow", "in 3 days", "in 2 weeks". */
export function within(d: Date, now: Date): string {
  const n = Math.max(0, daysBetween(now, d));
  if (n <= 1) return 'tomorrow';
  if (n < 14) return `in ${n} days`;
  return `in about ${Math.round(n / 7)} weeks`;
}

/**
 * What recall adds after a care: when it was last done and whether it is due, so the AI raises
 * it only when it is. Empty for a care with neither.
 */
export function timing(c: Timed, now: Date): string {
  const parts: string[] = [];
  const last = lastDone(c);
  if (last) parts.push(`last done ${ago(last, now)}`);
  const at = dueAt(c);
  if (at)
    parts.push(
      isDue(c, now)
        ? 'due now'
        : `due again ${within(at, now)}, so leave it unless they bring it up`
    );
  return parts.length ? ` (${parts.join('; ')})` : '';
}

/** The line under a nudge: "Last time: 9 days ago." */
export function nudgeLine(c: Timed, now: Date): string {
  const last = lastDone(c);
  return last ? `Last time: ${ago(last, now)}.` : 'Not done since you set it.';
}

/**
 * When, for What matters: "Last done yesterday. Next nudge in 6 days." Empty for a care with no
 * rhythm and no last done.
 */
export function whenLine(c: Timed, now: Date): string {
  const parts: string[] = [];
  const last = lastDone(c);
  if (last) parts.push(`Last done ${ago(last, now)}.`);
  const at = dueAt(c);
  if (at && (c.status === 'confirmed' || c.status === 'adjusted'))
    parts.push(isDue(c, now) ? 'Due now.' : `Next nudge ${within(at, now)}.`);
  return parts.join(' ');
}
