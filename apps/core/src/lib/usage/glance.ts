// What the sidebar's Usage popup shows and remembers. No Svelte here, so the tests read it directly.
import type { AgentCli } from '@uuli/contract';
import type { PlanUsage } from '../chats/models.ts';
import { SPAN_KEY } from './preferences.ts';

export const PERIODS = ['24h', '7d', '30d'] as const;
export type UsagePeriod = (typeof PERIODS)[number];
export type UsageTab = 'limits' | 'tokens';

/** Shared with the Usage page: a period picked in one place is the period in the other. */
export const PERIOD_KEY = 'uuli.usage.period';
/** The popup's own tab. The page chooses its tab from the address. */
export const TAB_KEY = 'uuli.usage.popup-tab';

type Store = Pick<Storage, 'getItem' | 'setItem'>;
function saved(key: string, store?: Store) {
  try {
    return (store ?? localStorage).getItem(key);
  } catch {
    return null;
  }
}
export function savedPeriod(store?: Store): UsagePeriod {
  const value = saved(PERIOD_KEY, store);
  return PERIODS.find((p) => p === value) ?? '24h';
}
export function savedTab(store?: Store): UsageTab {
  return saved(TAB_KEY, store) === 'tokens' ? 'tokens' : 'limits';
}
/** Without storage the choice lasts until the window closes. */
export function savePreference(key: string, value: string, store?: Store) {
  try {
    const disk = store ?? localStorage;
    disk.setItem(key, value);
    // A period picked here replaces 90 days or chosen days on the page, open or closed. The period
    // goes first, so a page in another window that hears this reads the new one.
    if (key === PERIOD_KEY) disk.setItem(SPAN_KEY, 'null');
  } catch {
    return;
  }
  // A browser only tells other windows. Tell this one too, so an open Usage page follows.
  if (typeof window !== 'undefined')
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
}

/** One sign-in, from `plans` in `/api/usage/summary`. A null `usage` means it reported no limits. */
export interface ProviderLimits {
  id: string;
  cli: AgentCli;
  provider: string;
  label: string;
  usage: PlanUsage | null;
  /** New work would wait now. It can rest on a window that is never shown, such as Codex's 5h. */
  limited?: boolean;
}
export interface LimitWindow {
  label: '5h' | 'Weekly';
  /** Null once the reading has expired. */
  left: number | null;
  resetsAt?: number;
}
export interface LimitRow {
  id: string;
  cli: AgentCli;
  name: string;
  /** Which sign-in, when one AI has several. */
  signIn?: string;
  /** At a limit now, whatever the windows shown have left. */
  limited: boolean;
  /** The tightest current window. Null when every reading has expired. */
  room: number | null;
  windows: LimitWindow[];
}

/** The same threshold as the meters under the chat box. */
export const LOW = 15;

/**
 * The server drops a reading once it expires. Keep the one already shown, so an idle AI is said to
 * be waiting instead of vanishing. One that left early (a sign-out) may no longer be true.
 */
export function keepExpired(
  before: readonly ProviderLimits[] | undefined,
  next: readonly ProviderLimits[],
  now: number
): ProviderLimits[] {
  return next.map((plan) => {
    const old = before?.find((p) => p.id === plan.id)?.usage;
    const over = (w: PlanUsage['week']) => (w && w.expires <= now ? w : undefined);
    const week = plan.usage?.week ?? over(old?.week);
    const fiveHours = plan.usage?.fiveHours ?? over(old?.fiveHours);
    if (!old || (!week && !fiveHours)) return plan;
    return { ...plan, usage: { week, fiveHours, asOf: plan.usage?.asOf ?? old.asOf } };
  });
}

/**
 * Only windows an AI reported, most room first, in the same order as the Usage page. An AI can only
 * take work while every window has room, so its tightest window decides its place. An AI with an
 * expired window comes after those fully known, since the missing one may be the tight one. A
 * limited AI comes last whatever its windows say, and stays listed when they have expired or it
 * gave none. `waiting` holds the others with nothing current. Any other AI that never reported is
 * in neither.
 */
export function limitRows(
  limits: readonly ProviderLimits[],
  now: number
): { rows: LimitRow[]; waiting: LimitRow[] } {
  const unsure = (row: LimitRow) => row.windows.some((w) => w.left === null);
  const several = (cli: AgentCli) => limits.filter((l) => l.cli === cli).length > 1;
  const reported = limits
    .map(({ id, cli, provider, label, usage, limited }) => {
      const windows: LimitWindow[] = [];
      const add = (name: LimitWindow['label'], w: PlanUsage['week']) => {
        if (!w) return;
        const stands = w.expires > now && (w.resetsAt === undefined || w.resetsAt > now);
        windows.push({ label: name, left: stands ? w.left : null, resetsAt: w.resetsAt });
      };
      // Codex plans are weekly.
      if (cli !== 'codex') add('5h', usage?.fiveHours);
      add('Weekly', usage?.week);
      const current = windows.flatMap((w) => (w.left === null ? [] : [w.left]));
      const row: LimitRow = {
        id,
        cli,
        name: provider,
        signIn: several(cli) ? label : undefined,
        limited: !!limited,
        room: current.length ? Math.min(...current) : null,
        windows
      };
      return { row, label };
    })
    .filter(({ row }) => row.windows.length || row.limited)
    .sort(
      ({ row: a, label: x }, { row: b, label: y }) =>
        Number(a.limited) - Number(b.limited) ||
        Number(a.room === null) - Number(b.room === null) ||
        Number(!a.windows.length) - Number(!b.windows.length) ||
        Number(unsure(a)) - Number(unsure(b)) ||
        (b.room ?? 0) - (a.room ?? 0) ||
        x.localeCompare(y)
    )
    .map(({ row }) => row);
  const waits = (row: LimitRow) => row.room === null && !row.limited;
  return { rows: reported.filter((row) => !waits(row)), waiting: reported.filter(waits) };
}

/** The next moment a reading expires, so the popup can redraw then. */
export function nextExpiry(limits: readonly ProviderLimits[], now: number) {
  const times = limits
    .flatMap((l) => [l.usage?.week?.expires, l.usage?.fiveHours?.expires])
    .filter((t): t is number => t !== undefined && t > now);
  return times.length ? Math.min(...times) : undefined;
}

/** "3d 4h", "2h 14m" or "9m". Never "0m" before the reset has come. */
export function countdown(resetsAt: number, now: number) {
  const minutes = Math.max(1, Math.ceil((resetsAt - now) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days) return days + 'd' + (hours ? ' ' + hours + 'h' : '');
  if (hours) return hours + 'h' + (minutes % 60 ? ' ' + (minutes % 60) + 'm' : '');
  return minutes + 'm';
}

/** The counts the popup reads from a view in `/api/usage`. Input already includes cached tokens. */
export interface UsageCounts {
  requests: number;
  reported: number;
  tokens: number;
  input: number;
  output: number;
  inputReports: number;
  outputReports: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheReadReports?: number;
  cacheWriteReports?: number;
}
export interface UsageReport {
  period: UsagePeriod;
  views: { name: string; totals: UsageCounts }[];
}
export interface TokenCount {
  /** Null is a count nobody reported. Zero is a count someone did. */
  sum: number | null;
  /** How many requests the sum covers. */
  from: number;
}
export interface TokenRow {
  name: string;
  requests: number;
  total: TokenCount;
  input: TokenCount;
  output: TokenCount;
  cacheRead: TokenCount;
  cacheWrite: TokenCount;
}

function tokenRow(name: string, c: UsageCounts): TokenRow {
  const known = (n: number | undefined, reports: number | undefined): TokenCount =>
    reports && n !== undefined ? { sum: n, from: reports } : { sum: null, from: 0 };
  return {
    name,
    requests: c.requests,
    total: known(c.tokens, c.reported),
    input: known(c.input, c.inputReports),
    output: known(c.output, c.outputReports),
    cacheRead: known(c.cacheRead, c.cacheReadReports),
    cacheWrite: known(c.cacheWrite, c.cacheWriteReports)
  };
}

/** A sum that leaves out some requests, because they reported no count. */
export const partial = (count: TokenCount, requests: number) =>
  count.sum !== null && count.from < requests;

/** Each AI with requests in the period, most tokens first, and the All row. */
export function tokenRows<T extends Pick<UsageReport, 'views'>>(
  report: T
): {
  rows: TokenRow[];
  all?: TokenRow;
} {
  const [all, ...providers] = report.views;
  const rows = providers
    .filter((v) => v.totals.requests)
    .map((v) => tokenRow(v.name, v.totals))
    .sort((a, b) => (b.total.sum ?? -1) - (a.total.sum ?? -1) || a.name.localeCompare(b.name));
  return { rows, all: all && rows.length ? tokenRow('All', all.totals) : undefined };
}
