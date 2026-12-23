// What a chat knows about time in apps for a period (a typical day over the past two weeks when
// it names none). The period comes as typed days from the AI's `app_time` call or the MCP server,
// never from words (docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md). App names
// pass the caller's gate. The reveal reads the same totals (`revealAppTime`): one number.
import { addDays, dayOf, HOUR_MS, monthWords, startOfDay } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { Gate } from '../gate/index.ts';
import { watchState } from '../watch/state.ts';
import { appSpans, importAppHistory, type AppSpan, type ScreenTime } from './history.ts';
import { appKind } from './kinds.ts';
import { EVERYTHING, sayDay, type Period } from './period.ts';

const MIN = 60_000;
const AWAY_MS = 15 * MIN;

export function dur(ms: number): string {
  if (ms < MIN) return 'under a minute';
  const m = Math.round(ms / MIN);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

const clock = (t: number) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** Back-to-back stretches of one app (under two minutes apart) as one. */
export function merge(spans: AppSpan[]): AppSpan[] {
  const out: AppSpan[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && last.app === s.app && s.start - last.end < 2 * MIN)
      last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

function totals(spans: AppSpan[]): [string, number][] {
  const by = new Map<string, number>();
  for (const s of spans) by.set(s.app, (by.get(s.app) ?? 0) + s.end - s.start);
  return [...by].sort((a, b) => b[1] - a[1]);
}

/** Moves from one app to the next, not across time away. */
export function moves(merged: AppSpan[]): { switches: number; top: [string, number][] } {
  const by = new Map<string, number>();
  let switches = 0;
  for (let i = 1; i < merged.length; i++) {
    const a = merged[i - 1];
    const b = merged[i];
    if (a.app === b.app || b.start - a.end >= AWAY_MS) continue;
    switches++;
    const k = `${a.app} → ${b.app}`;
    by.set(k, (by.get(k) ?? 0) + 1);
  }
  return { switches, top: [...by].sort((a, b) => b[1] - a[1]).slice(0, 8) };
}

function awayGaps(merged: AppSpan[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 1; i < merged.length; i++)
    if (merged[i].start - merged[i - 1].end >= AWAY_MS)
      out.push([merged[i - 1].end, merged[i].start]);
  return out;
}

/**
 * The day in order, one line per hour: "09:02 Warp 9m → Edge 2m → Warp 6m". Runs of stretches
 * shorter than `short` fold into "3 quick hops" so a busy hour stays readable.
 */
export function timeline(merged: AppSpan[], short = MIN): string[] {
  const byHour = new Map<number, AppSpan[]>();
  for (const s of merged) {
    const h = new Date(s.start);
    h.setMinutes(0, 0, 0);
    byHour.set(h.getTime(), [...(byHour.get(h.getTime()) ?? []), s]);
  }
  const lines: string[] = [];
  for (const [, list] of [...byHour].sort((a, b) => a[0] - b[0])) {
    const parts: string[] = [];
    let hops: AppSpan[] = [];
    const flush = () => {
      if (hops.length === 1) parts.push(`${hops[0].app} ${dur(hops[0].end - hops[0].start)}`);
      else if (hops.length > 1)
        parts.push(
          `${hops.length} quick hops (${[...new Set(hops.map((h) => h.app))].join(', ')})`
        );
      hops = [];
    };
    for (const s of list) {
      if (s.end - s.start < short) hops.push(s);
      else {
        flush();
        parts.push(`${s.app} ${dur(s.end - s.start)}`);
      }
    }
    flush();
    lines.push(`  ${clock(list[0].start)} ${parts.join(' → ')}`);
  }
  return lines;
}

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

const listTotals = (rows: [string, number][], kind: (app: string) => string, n = 12) => {
  const shown = rows
    .slice(0, n)
    .map(([app, ms]) => `${app} (${kind(app)}) ${dur(ms)}`)
    .join(', ');
  const rest = rows.slice(n);
  return rest.length
    ? `${shown}, and ${rest.length} others ${dur(rest.reduce((s, [, ms]) => s + ms, 0))}`
    : shown;
};

const byKind = (rows: [string, number][], kind: (app: string) => string) => {
  const by = new Map<string, number>();
  for (const [app, ms] of rows) by.set(kind(app), (by.get(kind(app)) ?? 0) + ms);
  return [...by]
    .sort((a, b) => b[1] - a[1])
    .map(([k, ms]) => `${k} ${dur(ms)}`)
    .join(', ');
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const sayClock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(Math.round(minutes % 60)).padStart(2, '0')}`;

/**
 * When one day's use started and ended, in minutes after midnight: after its longest break
 * (usually sleep), which may wrap past midnight. Not the contract's `dayBounds`.
 */
export function wakingBounds(spans: AppSpan[]): { first: number; last: number } {
  const m = merge([...spans].sort((a, b) => a.start - b.start));
  const day = startOfDay(new Date(m[0].start)).getTime();
  // From the last use, round past midnight to the first: the break that wraps.
  let gap = { from: m.at(-1)!.end, to: m[0].start + 86_400_000, len: 0 };
  gap.len = gap.to - gap.from;
  for (let i = 1; i < m.length; i++)
    if (m[i].start - m[i - 1].end > gap.len)
      gap = { from: m[i - 1].end, to: m[i].start, len: m[i].start - m[i - 1].end };
  const minute = (t: number) => Math.round(((t - day) / MIN) % 1440);
  return { first: minute(gap.to), last: minute(gap.from) };
}

/** Stretches cut at each local midnight, so a late night counts on the day it happened. */
export function splitAtMidnight(spans: AppSpan[]): AppSpan[] {
  const out: AppSpan[] = [];
  for (const s of spans) {
    let start = s.start;
    while (start < s.end) {
      const midnight = startOfDay(addDays(dayOf(start), 1)).getTime();
      const end = Math.min(s.end, midnight);
      out.push({ app: s.app, start, end });
      start = end;
    }
  }
  return out;
}

/** What app time counts, said after the totals, so an answer never claims what it cannot see. */
export const APP_TIME_LIMITS =
  "App time counts only the app in front: an app open on another screen counts only while it is the one in use. On screen, Uuli shows one day's app time on the Your day page; longer periods are only in chats and to the AI the user connected.";

/** A period's stretches by the local day they fall on, cut at midnight, on its weekdays only. */
function byDay(period: Period, spans: AppSpan[]): Map<number, AppSpan[]> {
  const days = new Map<number, AppSpan[]>();
  for (const s of splitAtMidnight(spans)) {
    const d = startOfDay(new Date(s.start));
    if (period.weekdays && !period.weekdays.includes(d.getDay())) continue;
    days.set(d.getTime(), [...(days.get(d.getTime()) ?? []), s]);
  }
  return days;
}

/** Time in front in each hour of the day, 0 to 23, summed over every stretch. */
function byHour(spans: AppSpan[]): number[] {
  const hours = new Array<number>(24).fill(0);
  for (const s of spans) {
    let t = s.start;
    while (t < s.end) {
      const next = new Date(t);
      next.setMinutes(60, 0, 0);
      const until = Math.min(s.end, next.getTime());
      hours[new Date(t).getHours()] += until - t;
      t = until;
    }
  }
  return hours;
}

/**
 * A period's app time in two parts. `summary` lets a follow-up check a number (heading, coverage,
 * totals, `APP_TIME_LIMITS`, each app). `detail` is the rest, for a question about apps itself.
 */
export interface AppTimeBlock {
  summary: string[];
  detail: string[];
}

/** The block's lines in the order they are sent: the summary, then the detail. */
export const appTimeLinesOf = (b: AppTimeBlock): string[] => [...b.summary, ...b.detail];

/**
 * The lines a chat gets for one period, from guarded stretches. Recall drops from the end when
 * the budget is full, so the order is the priority: heading, coverage, totals, limits, each app.
 */
export function describeAppTime(
  period: Period,
  spans: AppSpan[],
  kind: (app: string) => string,
  coverage: string,
  now: Date,
  /** False leaves out the hour-by-hour order: a past day's story has its own hours. */
  { order: inOrder = true }: { order?: boolean } = {}
): AppTimeBlock {
  const days = byDay(period, spans);
  const kept = [...days.values()].flat();
  const head = `App time, ${period.label} (${sayDay(period.from, now)} to ${sayDay(new Date(period.to.getTime() - 1), now)}):`;
  const limits = `- ${APP_TIME_LIMITS}`;
  if (!kept.length) return { summary: [head, `- None. ${coverage}`, limits], detail: [] };
  const oneDay =
    startOfDay(period.from).getTime() === startOfDay(new Date(period.to.getTime() - 1)).getTime();
  const all = totals(kept);
  const inFront = kept.reduce((s, x) => s + x.end - x.start, 0);
  // The totals line: the one-day sentence or the many-day average.
  let front: string;
  let byApp: string;
  const lines: string[] = [];

  if (oneDay) {
    const merged = merge(kept);
    const m = moves(merged);
    front = `- In front ${dur(inFront)} in all, first at ${clock(merged[0].start)}, last until ${clock(merged.at(-1)!.end)}; ${m.switches} switches between apps.`;
    byApp = `- By app: ${listTotals(all, kind)}.`;
    lines.push(`- By kind: ${byKind(all, kind)}.`);
    if (m.top.length)
      lines.push(`- Moves made most: ${m.top.map(([k, n]) => `${k} ${times(n)}`).join('; ')}.`);
    const gaps = awayGaps(merged);
    if (gaps.length)
      lines.push(
        `- Away (nothing in front for 15 minutes or more): ${gaps.map(([a, b]) => `${clock(a)} to ${clock(b)}`).join(', ')}.`
      );
    if (inOrder) {
      const order = timeline(merged);
      const busy = order.join('').length > 6_000;
      lines.push(
        `- In order, one line per hour (stretches under ${busy ? '3 minutes' : 'a minute'} folded into quick hops):`,
        ...(busy ? timeline(merged, 3 * MIN) : order)
      );
    }
  } else {
    const active = [...days].sort((a, b) => a[0] - b[0]);
    const perDay = active.map(([day, list]) => {
      const merged = merge(list);
      return {
        day,
        ms: list.reduce((s, x) => s + x.end - x.start, 0),
        switches: moves(merged).switches,
        ...wakingBounds(list),
        top: totals(list).slice(0, 2)
      };
    });
    const n = perDay.length;
    const allMoves = moves(merge(kept));
    const full = perDay.filter((d) => d.ms >= 30 * MIN);
    front = `- ${n} day${n === 1 ? '' : 's'} with app time. In front ${dur(inFront / n)} a day on average (${dur(inFront)} in all), about ${Math.round(perDay.reduce((s, d) => s + d.switches, 0) / n)} switches a day.`;
    if (full.length)
      lines.push(
        `- The day usually starts around ${sayClock(median(full.map((d) => d.first)))} and ends around ${sayClock(median(full.map((d) => d.last)))}.`
      );
    byApp = `- By app (in all, then a day on average): ${all
      .slice(0, 12)
      .map(([app, ms]) => `${app} (${kind(app)}) ${dur(ms)}, ${dur(ms / n)} a day`)
      .join('; ')}${all.length > 12 ? `; and ${all.length - 12} others` : ''}.`;
    if (period.byMonth) lines.push('- By month:', ...monthLines(period, active, now));
    lines.push(`- By kind: ${byKind(all, kind)}.`);
    if (allMoves.top.length)
      lines.push(
        `- Moves made most: ${allMoves.top.map(([k, c]) => `${k} ${times(c)}`).join('; ')}.`
      );
    const top = byHour(kept)
      .map((ms, h) => [h, ms] as const)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .filter(([, ms]) => ms > 0);
    if (top.length)
      lines.push(
        `- Hours most in front (average a day): ${top.map(([h, ms]) => `${sayClock(h * 60)} ${dur(ms / n)}`).join(', ')}.`
      );
    if (n <= 31)
      lines.push(
        '- Each day:',
        ...perDay.map(
          (d) =>
            `  ${sayDay(new Date(d.day), now)}: ${dur(d.ms)}, ${d.switches} switches, ${sayClock(d.first)} to ${sayClock(d.last)}, most in ${d.top.map(([a, ms]) => `${a} ${dur(ms)}`).join(' and ')}`
        )
      );
    const [lastDay, lastList] = active.at(-1)!;
    if (inOrder)
      lines.push(
        `- ${sayDay(new Date(lastDay), now)}, the latest of these days, in order (stretches under 3 minutes folded into quick hops):`,
        ...timeline(merge(lastList), 3 * MIN)
      );
  }
  return { summary: [head, `- ${coverage}`, front, limits, byApp], detail: lines };
}

/**
 * One line per month a period touches, clipped to it.
 * `active`: days with app time, oldest first.
 */
function monthLines(period: Period, active: [number, AppSpan[]][], now: Date): string[] {
  const lines: string[] = [];
  const last = new Date(period.to.getTime() - 1);
  let from = startOfDay(period.from);
  while (from <= last) {
    const next = new Date(from.getFullYear(), from.getMonth() + 1, 1);
    const end = next <= last ? new Date(next.getTime() - 1) : last;
    const days = active.filter(([d]) => d >= from.getTime() && d < next.getTime());
    const head = `  ${monthWords(from)} (${sayDay(from, now)} to ${sayDay(end, now)})`;
    if (!days.length) lines.push(`${head}: no app time`);
    else {
      const list = days.flatMap(([, l]) => l);
      const ms = list.reduce((s, x) => s + x.end - x.start, 0);
      const most = totals(list)
        .slice(0, 3)
        .map(([app, t]) => `${app} ${dur(t)}`)
        .join(', ');
      lines.push(
        `${head}: ${days.length} day${days.length === 1 ? '' : 's'} with app time, ${dur(ms / days.length)} a day on average, most in ${most}`
      );
    }
    from = next;
  }
  return lines;
}

/** What app time says when macOS Screen Time is off. */
const SCREEN_TIME_OFF = 'Screen Time is off on this Mac';

/** What app time adds about macOS Screen Time, in each state; on, the record line says it. */
export const SCREEN_TIME_SAYS: Record<ScreenTime, string> = {
  unavailable: '',
  on: '',
  unsupported:
    'App time covers only the day Uuli noted while running. Time away, on a breather or with Uuli closed is missing.',
  off: `${SCREEN_TIME_OFF}, so Uuli copies nothing from it.`,
  'no-access': 'Uuli cannot read macOS Screen Time without Full Disk Access.',
  unreadable: 'Uuli could not read macOS Screen Time just now, so app time from it may be missing.'
};

/**
 * App time for a period, or a typical day. Each app name passes
 * `gate`, the caller's exit (`sayableSpans`): an app the rules hold is left out and counted.
 */
export async function appTimeContext(
  gate: Gate,
  period: Period | null,
  now = new Date()
): Promise<AppTimeBlock> {
  return appTimeLines(period ?? typicalDay(now), gate, now);
}

/** No period named: a typical day over the 14 days before today (today so far would skew it). */
export const typicalDay = (now: Date): Period => ({
  from: startOfDay(addDays(dayOf(now), -14)),
  to: startOfDay(now),
  label: 'a typical day over the 14 days before today'
});

/**
 * App time for one period as text, names through the caller's gate: the MCP server's `app_time`,
 * the chat's `app_time` tool, and a past day's story with `order` false. `app` keeps one app,
 * matched by its whole name as Uuli shows it, any case.
 */
export const appTimeFor = async (
  asked: Period,
  gate: Gate,
  now = new Date(),
  opts: AppTimeOpts = {}
): Promise<string> => appTimeLinesOf(await appTimeLines(asked, gate, now, opts)).join('\n');

/** How one period's app time is read: with the order hour by hour, and for one app only. */
export interface AppTimeOpts {
  order?: boolean;
  app?: string;
}

/** One app's time over a period: in all, the hour it is most in front, and on how many days. */
export interface AppTotal {
  app: string;
  ms: number;
  /** The hour of the day, 0 to 23, the app was most in front over the period. */
  peakHour: number;
  days: number;
}

/** Each app's total over the days given, most time first. */
function totalsByApp(days: Map<number, AppSpan[]>): AppTotal[] {
  const each = [...days.values()];
  return totals(each.flat()).map(([app, ms]) => {
    const hours = byHour(each.flat().filter((s) => s.app === app));
    return {
      app,
      ms,
      peakHour: hours.indexOf(Math.max(...hours)),
      days: each.filter((list) => list.some((s) => s.app === app)).length
    };
  });
}

/**
 * One period's apps, most time first, from the same gated read as `appTimeFor`, so a person model
 * and a chat give one number. Null when no day of the period has app time.
 */
export async function appTotals(
  period: Period,
  gate: Gate,
  now = new Date()
): Promise<{ totals: AppTotal[]; days: number; coverage: string } | null> {
  const read = await gatedAppTime(period, gate, now);
  const days = byDay(read.period, read.spans);
  if (!days.size) return null;
  return { totals: totalsByApp(days), days: days.size, coverage: read.coverage };
}

/** The reveal's app time: each app over the last 30 days, and whether Screen Time was there. */
export interface RevealAppTime {
  totals: AppTotal[];
  screenTime: ScreenTime;
}

/** App time for the reveal: a fresh Screen Time copy, counted as a chat about 30 days counts it. */
export async function revealAppTime(
  gate: Gate,
  now = new Date(),
  onPermittedTime?: (spans: readonly AppSpan[]) => void
): Promise<RevealAppTime> {
  await importAppHistory(now, { force: true });
  const last30: Period = {
    from: new Date(now.getTime() - 30 * 86_400_000),
    to: now,
    label: 'the last 30 days'
  };
  const read = await gatedAppTime(last30, gate, now);
  // Local onboarding can rank apps without a second read or adding spans to the reveal.
  onPermittedTime?.(read.spans);
  return { totals: totalsByApp(byDay(read.period, read.spans)), screenTime: read.screenTime };
}

/** App time for one period, gated: the lines a chat gets. */
async function appTimeLines(
  asked: Period,
  gate: Gate,
  now: Date,
  opts: AppTimeOpts = {}
): Promise<AppTimeBlock> {
  const read = await gatedAppTime(asked, gate, now);
  const one = opts.app?.trim().toLowerCase();
  if (!one) return describeAppTime(read.period, read.spans, read.kind, read.coverage, now, opts);
  const spans = read.spans.filter((s) => s.app.toLowerCase() === one);
  const period = {
    ...read.period,
    label: `${read.period.label}, ${spans[0]?.app ?? 'the app asked for'}`
  };
  return describeAppTime(period, spans, read.kind, read.coverage, now, opts);
}

/** The stretches whose app the gate lets out; each name judged and counted once. */
async function sayableSpans(spans: AppSpan[], gate: Gate): Promise<AppSpan[]> {
  const names = [...new Set(spans.map((s) => s.app))];
  const kept = new Set((await gate.keep(names.map((text) => ({ text })))).map((l) => l.text));
  return spans.filter((s) => kept.has(s.app));
}

/**
 * One period's gated stretches, with each app's kind and where the record comes from. Everything
 * starts on the first day with app time (or today), so the heading never predates the record.
 */
async function gatedAppTime(
  asked: Period,
  gate: Gate,
  now: Date
): Promise<{
  period: Period;
  spans: AppSpan[];
  kind: (app: string) => string;
  screenTime: ScreenTime;
  coverage: string;
}> {
  const { spans, since, screenTime } = await appSpans(asked.from, asked.to, now);
  const period =
    asked.label === EVERYTHING
      ? { ...asked, from: since ? startOfDay(since) : startOfDay(now) }
      : asked;
  const categories = await (
    await memory()
  ).db.query<{ label: string; category: string | null }>(
    `select label, facts->>'category' as category from nodes where type = 'item' and kind = 'app'`
  );
  const category = new Map(categories.rows.map((r) => [r.label, r.category]));
  const watch = await watchState();
  const started = watch.started ? new Date(watch.started) : null;
  const record =
    screenTime === 'unavailable'
      ? [
          since
            ? `Uuli has app time from ${sayDay(since, now)}. Nothing is recorded before then.`
            : 'Uuli has no app time yet.',
          'On Linux Uuli samples the app in front while day notes are on. Apps that do not report focus, pauses and time with Uuli closed can leave gaps.'
        ].join(' ')
      : screenTime === 'unsupported'
        ? since
          ? `Uuli has app time from ${sayDay(since, now)}.`
          : 'Uuli has no app time yet.'
        : !since
          ? 'Uuli has no app time yet: it comes from macOS Screen Time and the day noted while Uuli runs.'
          : `Uuli has app time from ${sayDay(since, now)}${
              started && started > since
                ? `: before ${sayDay(started, now)} from macOS Screen Time, since then what Uuli noted while running, so time Uuli was closed or on a breather is missing`
                : started
                  ? ': what Uuli noted while running, so time Uuli was closed or on a breather is missing'
                  : ', from macOS Screen Time'
            }.${period.from < startOfDay(since) ? ` Nothing before ${sayDay(since, now)}: say so plainly if the question reaches further back.` : ''}`;
  const said = SCREEN_TIME_SAYS[screenTime];
  return {
    period,
    spans: await sayableSpans(spans, gate),
    kind: (app) => appKind(app, category.get(app)),
    screenTime,
    coverage: said ? `${record} ${said}` : record
  };
}
