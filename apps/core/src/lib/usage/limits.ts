// What the Limits tab reads from /api/usage/summary, and the rows it makes from it. Pure.
// A reading runs out on its own: after that the page shows it as expired, never as current.
import type { AgentCli } from '@uuli/contract';
import type { PlanWindow } from '../chats/models.ts';
import { AI_NAME } from '../chats/progress.ts';

type Reading = PlanWindow & { asOf?: number };
export interface LimitProfile {
  id: string;
  cli: AgentCli;
  /** The profile's own name, such as Work. */
  label: string;
  /** Null when the server has no current reading. */
  usage: { week?: Reading; fiveHours?: Reading; asOf: number } | null;
  /** A limit stops this profile now. It can be one the page does not show, such as Codex's 5-hour. */
  limited?: boolean;
}
export interface LimitsReport {
  plans: LimitProfile[];
}

/**
 * The server drops a reading once it expires. Keep the one this page already showed, so it can say
 * "expired". A reading that vanished early (a sign-out) is not kept: it may no longer be true.
 */
export function keepExpired(
  before: LimitsReport | undefined,
  next: LimitsReport,
  now: number
): LimitsReport {
  return {
    plans: next.plans.map((plan) => {
      const old = before?.plans.find((p) => p.id === plan.id)?.usage;
      const over = (w?: Reading) =>
        w && w.expires <= now ? { ...w, asOf: w.asOf ?? old?.asOf } : undefined;
      const week = plan.usage?.week ?? over(old?.week);
      const fiveHours = plan.usage?.fiveHours ?? over(old?.fiveHours);
      if (!old || (!week && !fiveHours)) return plan;
      return { ...plan, usage: { week, fiveHours, asOf: plan.usage?.asOf ?? old.asOf } };
    })
  };
}

export interface LimitLine {
  label: '5-hour' | 'Weekly';
  /** Null once the reading has expired. */
  left: number | null;
  resetsAt?: number;
}
export interface LimitRow {
  id: string;
  cli: AgentCli;
  label: string;
  state: 'reported' | 'expired' | 'unavailable';
  lines: LimitLine[];
  /** When the oldest reading shown was taken. */
  asOf?: number;
  /** The tightest current window: what stops work first. */
  room: number | null;
  /** Every window shown is current, so `room` can be trusted. */
  sure: boolean;
  limited: boolean;
}

export function limitRow(p: LimitProfile, now: number): LimitRow {
  // Codex reports one plan window people can act on: the weekly one.
  const windows = [
    { label: '5-hour' as const, w: p.cli === 'codex' ? undefined : p.usage?.fiveHours },
    { label: 'Weekly' as const, w: p.usage?.week }
  ].flatMap(({ label, w }) => (w ? [{ label, w }] : []));
  const lines = windows.map(({ label, w }) => ({
    label,
    left: w.expires > now ? w.left : null,
    resetsAt: w.resetsAt
  }));
  const current = lines.flatMap((l) => (l.left === null ? [] : [l.left]));
  return {
    id: p.id,
    cli: p.cli,
    label: p.label,
    state: current.length ? 'reported' : lines.length ? 'expired' : 'unavailable',
    lines,
    asOf: windows.length ? Math.min(...windows.map(({ w }) => w.asOf ?? p.usage!.asOf)) : undefined,
    room: current.length ? Math.min(...current) : null,
    sure: !!lines.length && current.length === lines.length,
    limited: !!p.limited
  };
}

const ORDER = { reported: 0, expired: 1, unavailable: 2 };
/**
 * The most room first. A profile with one expired window comes after the fully current ones: the
 * missing window may be the tight one. Then expired readings, then profiles that report nothing.
 * A limited profile cannot work now, so it comes last whatever its bars say.
 */
export const limitRows = (report: LimitsReport, now: number) =>
  report.plans
    .map((p) => limitRow(p, now))
    .sort(
      (a, b) =>
        Number(a.limited) - Number(b.limited) ||
        ORDER[a.state] - ORDER[b.state] ||
        Number(b.sure) - Number(a.sure) ||
        (b.room ?? 0) - (a.room ?? 0) ||
        a.label.localeCompare(b.label)
    );

/** The line under the page title. It never recommends a profile that is limited or out of room. */
export function limitsLede(rows: LimitRow[]) {
  const best = rows[0];
  if (best?.sure && !best.limited && best.room)
    return `${AI_NAME[best.cli]} (${best.label}) has the most room now, with ${best.room}% left.`;
  if (rows.length && rows.every((r) => r.limited || r.room === 0))
    return 'Every AI plan is at a limit now.';
  return 'No AI plan is sure to have room now.';
}

/** The next moment a reading expires, so the page can redraw then. */
export function nextExpiry(report: LimitsReport, now: number) {
  const times = report.plans.flatMap((p) =>
    [p.usage?.week?.expires, p.usage?.fiveHours?.expires].filter((t) => t !== undefined && t > now)
  ) as number[];
  return times.length ? Math.min(...times) : undefined;
}

/** At or below this much left, a bar turns amber. The chat's own meters use the same point. */
export const LOW = 15;

export function countdown(ms: number) {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes <= 1) return 'in 1m';
  const days = Math.floor(minutes / 1440),
    hours = Math.floor((minutes % 1440) / 60),
    rest = minutes % 60;
  const parts = days
    ? [days + 'd', hours && hours + 'h']
    : [hours && hours + 'h', rest && rest + 'm'];
  return 'in ' + parts.filter(Boolean).join(' ');
}

export function age(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? hours + 'h ago' : Math.floor(hours / 24) + 'd ago';
}
