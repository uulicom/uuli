// Which app was in front over any stretch, from two records on this Mac:
// - before the watcher's first note (or its start): macOS Screen Time (Biome's AppUsage stream,
//   Full Disk Access), copied into `app_history` because macOS keeps only about four weeks;
// - from then on: the watcher's focus moments, plus the stretch in front now.
// Screen Time is the only macOS record read (the front-app streams count a Mac left on as use).
// It never adds time after the watcher started, or it would fill in a breather; it only marks as
// idle an app the watcher saw in front while Screen Time saw no use.
import { basename } from 'node:path';
import type { AccessChoice, RawItem } from '@uuli/contract';
import {
  appNamesByBundle,
  decide,
  isAway,
  nameFromBundleId,
  readBiomeUsage,
  type FocusSpan
} from '@uuli/funnel';
import { memory, type Memory } from '@uuli/memory';
import { available } from '@uuli/platform';
import { withDiskNow } from '../full-disk.ts';
import { os } from '@uuli/platform';
import { NO_HOME, readHome } from '../homes.ts';
import { currentFront } from '../sources/front.ts';
import { collecting, watchState } from '../watch/state.ts';
import { guardRules } from './rules.ts';

const scanHome = () => readHome() ?? NO_HOME;

/** One stretch an app was in front. Times are milliseconds since 1970. */
export interface AppSpan {
  app: string;
  start: number;
  end: number;
}

/** Names as people see them: the watcher's "‎WhatsApp" is "WhatsApp". */
export const cleanName = (s: string) => s.replace(/[‎‏​]/g, '').trim();

const asItem = (app: string): RawItem => ({
  source: 'apps',
  kind: 'app',
  key: app,
  label: app,
  text: app,
  weight: 1
});

/**
 * Whether Screen Time is there to copy: on; off (no or empty AppUsage stream); no access (switch
 * off or read refused); or unreadable (any other failure, never put down to Full Disk Access).
 */
export type ScreenTime = 'on' | 'off' | 'no-access' | 'unreadable' | 'unsupported' | 'unavailable';

/** What each failed read of the record means: only a refused one is Full Disk Access. */
const NOT_READ = {
  missing: 'off',
  denied: 'no-access',
  other: 'unreadable'
} as const satisfies Record<
  Extract<Awaited<ReturnType<typeof readBiomeUsage>>, { ok: false }>['reason'],
  ScreenTime
>;

const IMPORT_EVERY_MS = 10 * 60_000;
const NAMES_EVERY_MS = 6 * 3_600_000;
const USE_EVERY_MS = 60_000;
const g = globalThis as unknown as {
  uuliAppHistory?: {
    at: number;
    names?: Map<string, string>;
    namesAt: number;
    use?: { at: number; value: ActiveUse | null };
    screenTime?: ScreenTime;
  };
};

/** When Screen Time saw the Mac in use: merged stretches, oldest first, and its record's start. */
export interface ActiveUse {
  from: number;
  intervals: [number, number][];
}

/** Stretches of use from any app, time away left out, joined when under 30 seconds apart. */
export function activeIntervals(spans: FocusSpan[]): ActiveUse | null {
  const sorted = spans.filter((s) => !isAway(s.bundleId)).sort((a, b) => a.start - b.start);
  if (!sorted.length) return null;
  const out: [number, number][] = [];
  for (const s of sorted) {
    const last = out.at(-1);
    if (last && s.start <= last[1] + 30_000) last[1] = Math.max(last[1], s.end);
    else out.push([s.start, s.end]);
  }
  return { from: sorted[0].start, intervals: out };
}

/** A stretch cut to the times the Mac was in use; kept whole before Screen Time's record starts. */
export function clipToUse(span: AppSpan, use: ActiveUse | null): AppSpan[] {
  if (!use || span.start < use.from) return [span];
  const iv = use.intervals;
  let lo = 0;
  let hi = iv.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (iv[mid][1] <= span.start) lo = mid + 1;
    else hi = mid;
  }
  const out: AppSpan[] = [];
  for (let i = lo; i < iv.length && iv[i][0] < span.end; i++) {
    const start = Math.max(span.start, iv[i][0]);
    const end = Math.min(span.end, iv[i][1]);
    if (end > start) out.push({ app: span.app, start, end });
  }
  return out;
}

/** Screen Time's record of use, read at most once a minute, only with Full Disk Access on. */
async function activeUse(now: Date): Promise<ActiveUse | null> {
  if (os === 'linux') return null;
  const state = (g.uuliAppHistory ??= { at: 0, namesAt: 0 });
  if (state.use && now.getTime() - state.use.at < USE_EVERY_MS) return state.use.value;
  const access = await (await memory()).getSetting<AccessChoice>('access');
  let value: ActiveUse | null = null;
  if (access && withDiskNow(access).deep?.fullDisk) {
    const r = await readBiomeUsage(scanHome(), now);
    if (r.ok) value = activeIntervals(r.value);
  }
  state.use = { at: now.getTime(), value };
  return value;
}

/** An app's name from its bundle id; a bare program (no bundle) is its file name. */
export function appName(id: string, names: Map<string, string>): string {
  if (id.includes('/')) return basename(id);
  return names.get(id.toLowerCase()) ?? nameFromBundleId(id);
}

/** Rows to keep from Biome: named stretches before `cutoff`, not time away or never-stored. */
export function historyRows(
  spans: FocusSpan[],
  cutoff: number,
  name: (bundleId: string) => string,
  keep: (app: string) => boolean
): { id: string; start: number; end: number; bundle: string; app: string }[] {
  const out = [];
  for (const s of spans) {
    if (s.start >= cutoff || isAway(s.bundleId)) continue;
    const app = cleanName(name(s.bundleId));
    if (!app || isAway(app) || !keep(app)) continue;
    out.push({
      id: `${s.bundleId}:${s.start}`,
      start: s.start,
      end: Math.min(s.end, cutoff),
      bundle: s.bundleId,
      app
    });
  }
  return out;
}

/** The earliest focus moment the watcher wrote, in milliseconds, or null when it wrote none. */
async function firstNoted(db: Memory['db']): Promise<number | null> {
  const r = await db.query<{ first: Date | string | null }>(
    `select min(at) as first from moments where kind = 'focus'`
  );
  const first = r.rows[0]?.first;
  return first ? new Date(first).getTime() : null;
}

/**
 * Where the copied record stops and the watcher's starts: the earliest of its start, its first
 * note and now (a note can predate a restart's start; a row after it would count twice).
 */
export function historyCutoff(
  started: number | null,
  firstNote: number | null,
  now: number
): number {
  return Math.min(started ?? now, firstNote ?? now, now);
}

/**
 * Copies Screen Time's record from before the watcher into `app_history`, at most every ten
 * minutes unless `force`. `read` is for tests. Returns the Screen Time state; when it is not on,
 * nothing is copied and kept rows stay.
 */
export async function importAppHistory(
  now = new Date(),
  opts: { force?: boolean; read?: typeof readBiomeUsage } = {}
): Promise<ScreenTime> {
  if (!available('screen-time') && !opts.read && os !== 'linux') return 'unsupported';
  const state = (g.uuliAppHistory ??= { at: 0, namesAt: 0 });
  if (!opts.force && state.screenTime && now.getTime() - state.at < IMPORT_EVERY_MS)
    return state.screenTime;
  state.at = now.getTime();
  // Never look for a Mac history database or request Full Disk Access on Linux,
  // even in a restored profile. Explicit fixture readers exercise the import in tests.
  state.screenTime =
    os === 'linux' && !opts.read
      ? 'unavailable'
      : await copyScreenTime(now, opts.read ?? readBiomeUsage);
  return state.screenTime;
}

async function copyScreenTime(now: Date, readUsage: typeof readBiomeUsage): Promise<ScreenTime> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access || !withDiskNow(access).deep?.fullDisk) return 'no-access';
  const home = scanHome();
  const read = await readUsage(home, now);
  if (!read.ok) return NOT_READ[read.reason];
  if (!read.value.length) return 'off';
  const watch = await watchState();
  const cutoff = historyCutoff(
    watch.started ? new Date(watch.started).getTime() : null,
    await firstNoted(mem.db),
    now.getTime()
  );
  if (!read.value.some((s) => s.start < cutoff)) return 'on';
  const state = g.uuliAppHistory!;
  if (!state.names || now.getTime() - state.namesAt > NAMES_EVERY_MS) {
    state.names = await appNamesByBundle(home).catch(() => new Map<string, string>());
    state.namesAt = now.getTime();
  }
  const names = state.names;
  const { store } = await guardRules();
  const spans = historyRows(
    read.value,
    cutoff,
    (id) => appName(id, names),
    (app) => decide(asItem(app), store).action !== 'drop'
  );
  // From the record's start, this reading replaces what was kept, so nothing counts twice. Rows
  // from before are the archive macOS no longer has, and stay.
  const first = read.value.reduce((m, s) => Math.min(m, s.start), Infinity);
  await mem.db.transaction(async (tx) => {
    // Compare only the refreshed window. Never rewrite thousands of identical intervals.
    const incoming = new Map(spans.map((span) => [span.id, span]));
    const existing = await tx.query<{
      id: string;
      start_at: Date;
      end_at: Date;
      bundle: string;
      app: string;
    }>(`select id, start_at, end_at, bundle, app from app_history where start_at >= $1`, [
      new Date(first).toISOString()
    ]);
    const removed: string[] = [];
    for (const old of existing.rows) {
      const span = incoming.get(old.id);
      if (!span) removed.push(old.id);
      else if (
        old.start_at.getTime() === Math.trunc(span.start) &&
        old.end_at.getTime() === Math.trunc(span.end) &&
        old.bundle === span.bundle &&
        old.app === span.app
      )
        incoming.delete(old.id);
    }
    if (removed.length)
      await tx.query('delete from app_history where id = any($1::text[])', [removed]);
    const rows = [...incoming.values()];
    for (let i = 0; i < rows.length; i += 400) {
      const chunk = rows.slice(i, i + 400);
      const params: unknown[] = [];
      const values = chunk.map((r, k) => {
        params.push(
          r.id,
          new Date(r.start).toISOString(),
          new Date(r.end).toISOString(),
          r.bundle,
          r.app
        );
        const p = k * 5;
        return `($${p + 1}, $${p + 2}, $${p + 3}, $${p + 4}, $${p + 5})`;
      });
      await tx.query(
        `insert into app_history (id, start_at, end_at, bundle, app) values ${values.join(', ')}
         on conflict (id) do update set start_at = excluded.start_at, end_at = excluded.end_at, bundle = excluded.bundle, app = excluded.app`,
        params
      );
    }
  });
  return 'on';
}

/**
 * Each stretch in front overlapping [from, to), cut to it, oldest first, time away left out.
 * `since` is the earliest app time Uuli has, or null.
 */
export async function appSpans(
  from: Date,
  to: Date,
  now = new Date()
): Promise<{ spans: AppSpan[]; since: Date | null; screenTime: ScreenTime }> {
  const screenTime = await importAppHistory(now).catch((e): ScreenTime => {
    console.error('uuli: app history import failed', e);
    return 'unreadable';
  });
  const db = (await memory()).db;
  const history = await db.query<{ start_at: Date | string; end_at: Date | string; app: string }>(
    `select start_at, end_at, app from app_history where end_at > $1 and start_at < $2 order by start_at`,
    [from.toISOString(), to.toISOString()]
  );
  const focus = await db.query<{ at: Date | string; minutes: number | null; app: string | null }>(
    `select at, minutes, app from moments
     where kind = 'focus' and at < $2 and at + coalesce(minutes, 0) * interval '1 minute' > $1
     order by at`,
    [from.toISOString(), to.toISOString()]
  );
  const watched: AppSpan[] = focus.rows.map((r) => {
    const start = new Date(r.at).getTime();
    return { app: r.app ?? '', start, end: start + (r.minutes ?? 0) * 60_000 };
  });
  // The stretch in front right now is a moment only once the app changes.
  const cur = currentFront(now.getTime());
  if (cur && collecting(await watchState(), now))
    watched.push({ app: cur.app, start: cur.since, end: cur.end });
  const use = screenTime === 'unsupported' ? null : await activeUse(now).catch(() => null);
  const raw: AppSpan[] = [
    ...history.rows.map((r) => ({
      app: r.app,
      start: new Date(r.start_at).getTime(),
      end: new Date(r.end_at).getTime()
    })),
    ...watched.flatMap((s) => clipToUse(s, use))
  ];
  const spans = raw
    .map((s) => ({
      app: cleanName(s.app),
      start: Math.max(s.start, from.getTime()),
      end: Math.min(s.end, to.getTime())
    }))
    .filter((s) => s.app && !isAway(s.app) && s.end > s.start)
    .sort((a, b) => a.start - b.start);
  const copied = await db.query<{ first: Date | string | null }>(
    `select min(start_at) as first from app_history`
  );
  const firstCopied = copied.rows[0]?.first;
  const firsts = [firstCopied ? new Date(firstCopied).getTime() : null, await firstNoted(db)];
  const known = firsts.filter((t): t is number => t !== null);
  const since = known.length ? new Date(Math.min(...known)) : null;
  return { spans, since, screenTime };
}
