// Pages visited, read from browser history every two minutes while the watcher collects: one event
// per visit with its title (only with "Searches and pages" on), site and browser. The address never
// leaves this file: one that looks like it holds a key is not read, the rest are logged by site.
import { join } from 'node:path';
import type { AccessChoice, DeepChoice, Missed, ReadContext, UuliEvent } from '@uuli/contract';
import {
  BROWSERS,
  chromiumProfiles,
  countedSql,
  namesSecret,
  queryJson,
  runFile,
  withCopy
} from '@uuli/funnel';
import { available, os } from '@uuli/platform';
import { fileTimes } from '../watch/changed.ts';
import type { DayKind } from '../processors/moments.ts';
import { visitsFloor } from './floors.ts';
import { nowOrLater } from './jump.ts';
import type { JumpableSource } from './read.ts';

const SOURCE_ID = 'browser.visits';
const EVERY_MINUTES = 2;
/** How far a first read looks back, never past the update's floor (`visitsFloor`). */
const FIRST_LOOK_BACK_MS = 2 * 86_400_000;
/** The most rows one History file gives in a read; the rest wait for the next read. */
const PER_FILE = 500;

interface Visit {
  url: string;
  title: string;
  at: string;
  browser: string;
}

/** The switch that lets a page's title be read, here and in the window in front. */
const TITLES_SWITCH = 'searches' satisfies keyof DeepChoice;

/** Page titles follow "Searches and pages", as the scanner's do; no deep reads saved means off. */
export function pageTitlesOn(access: AccessChoice | null): boolean {
  return access?.deep?.[TITLES_SWITCH] === true;
}

/** A part left unread; `wholeTo` caps the cursor. A part the user has not allowed has none. */
type VisitsMissed = Missed & { wholeTo?: string };

/**
 * Pages visited since `since`, from every Chromium profile and Safari. Without `titles`, no title
 * column is read. A History file is copied (the browser holds it open) only when it changed since
 * `since`, as it can be hundreds of megabytes. A file capped at `PER_FILE` was read whole only to
 * its last row.
 */
export async function readVisits(
  home: string,
  since: Date,
  opts: { titles: boolean }
): Promise<{ visits: Visit[]; missed: VisitsMissed[] }> {
  const out: Visit[] = [];
  const missed: VisitsMissed[] = [];
  if (!available('watch-pages')) return { visits: out, missed };
  const chromiumCut = (Math.floor(since.getTime() / 1000) + 11_644_473_600) * 1_000_000;
  const safariCut = Math.floor(since.getTime() / 1000) - 978_307_200;
  for (const b of BROWSERS) {
    const files: string[] = [];
    if (b.chromium && os !== 'darwin') {
      for (const profile of await chromiumProfiles(join(home, b.chromium))) {
        const history = join(profile, 'History');
        if (await changedSince(history, since)) files.push(history);
      }
    } else if (b.chromium) {
      const r = await runFile(
        '/usr/bin/find',
        [join(home, b.chromium), '-maxdepth', '2', '-name', 'History', '-type', 'f'],
        {
          timeoutMs: 5_000
        }
      );
      if (r.ok) files.push(...r.stdout.split('\n').filter(Boolean));
    } else if (b.safari) files.push(join(home, b.safari));
    for (const f of files) {
      const r = await withCopy(f, async (copy) => {
        // Only the visits the scan counts: none synced from another device, no redirect hops.
        const counted = await countedSql(copy, b);
        const sql = b.chromium
          ? `select u.url as url, ${opts.titles ? 'u.title' : "''"} as title, (v.visit_time/1000000 - 11644473600) as t from visits v join urls u on u.id = v.url where v.visit_time > ${chromiumCut} and u.url like 'http%' and ${counted} order by v.visit_time limit ${PER_FILE}`
          : `select i.url as url, ${opts.titles ? 'v.title' : "''"} as title, (v.visit_time + 978307200) as t from history_visits v join history_items i on i.id = v.history_item where v.visit_time > ${safariCut} and ${counted} order by v.visit_time limit ${PER_FILE}`;
        return queryJson(copy, sql);
      });
      // No history file: this browser keeps none here, so nothing was left unread.
      if (!r.ok && r.reason === 'missing') continue;
      // Not allowed (Safari needs Full Disk Access): a gap, holding no cursor back, or every other
      // browser would stall behind it.
      if (!r.ok && r.reason === 'denied') {
        missed.push({ part: b.label, why: 'denied' });
        continue;
      }
      if (!r.ok || !r.value) {
        missed.push({ part: b.label, why: 'unreadable', wholeTo: since.toISOString() });
        continue;
      }
      const rows = r.value.map((row) => ({
        url: String(row.url),
        title: String(row.title ?? ''),
        at: new Date(Number(row.t) * 1000).toISOString(),
        browser: b.label
      }));
      out.push(...rows);
      if (rows.length === PER_FILE)
        missed.push({ part: b.label, why: 'cap', wholeTo: rows[rows.length - 1].at });
    }
  }
  return { visits: out.sort((a, b) => a.at.localeCompare(b.at)), missed };
}

/** True when a database or its WAL or journal was written at or after `since`. */
async function changedSince(db: string, since: Date): Promise<boolean> {
  const times = await fileTimes([db, `${db}-wal`, `${db}-journal`]);
  return times.some((t) => t !== null && t >= since.getTime());
}

/**
 * True when any part of the address (host, sign-in, a path segment, a query value, the fragment)
 * looks like a key. Judged part by part: a whole dated news path reads as one random run.
 */
function urlLooksSecret(url: URL): boolean {
  const parts = [
    url.hostname,
    url.username,
    url.password,
    ...url.pathname.split('/'),
    ...url.searchParams.values(),
    url.hash.slice(1)
  ];
  return parts.some((part) => part !== '' && namesSecret(decoded(part)));
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    // Not valid percent-encoding: the raw text is what there is to judge.
    return part;
  }
}

/**
 * A visit's event: its title, site and browser, never its address. Null for an unreadable address.
 */
function visitEvent(v: Visit, ctx: ReadContext): UuliEvent | null {
  let url: URL;
  try {
    url = new URL(v.url);
  } catch {
    return null;
  }
  if (urlLooksSecret(url)) return null;
  const host = url.hostname.replace(/^www\./, '');
  return {
    id: `${SOURCE_ID}:${v.at}:${host}`,
    at: v.at,
    seen: ctx.now.toISOString(),
    source: SOURCE_ID,
    kind: 'visit' satisfies DayKind,
    handles: [host],
    // `browser` is the moment's app column: the day says which browser a page was read in.
    body: { title: v.title.trim() || host, host, browser: v.browser }
  };
}

/** Where a read with no cursor starts: the later of two days back and the update's floor. */
async function firstReadFrom(now: Date): Promise<Date> {
  const back = new Date(now.getTime() - FIRST_LOOK_BACK_MS);
  const floor = await visitsFloor();
  return floor && floor > back ? floor : back;
}

export const visitsSource = {
  id: SOURCE_ID,
  reads: 'The sites you visit, and their page titles with "Searches and pages" on',
  runs: { everyMinutes: EVERY_MINUTES },
  async *read(ctx: ReadContext, since?: string): AsyncIterable<UuliEvent> {
    if (ctx.switches.browser === false) return;
    const from = since ? new Date(since) : await firstReadFrom(ctx.now);
    const now = ctx.now.toISOString();
    const read = await readVisits(ctx.home, from, {
      titles: ctx.switches[TITLES_SWITCH] === true
    });
    // History has no upper bound of its own; a read for a past moment notes nothing after it.
    const visits = read.visits.filter((v) => v.at <= now);
    for (const v of visits) {
      const event = visitEvent(v, ctx);
      if (event) yield event;
    }
    for (const m of read.missed) ctx.missed(m.part, m.why);
    // A few seconds back when nothing was read, so a visit still being written lands after it. One
    // cursor serves every browser, so it stops at the earliest `wholeTo`.
    const newest = visits.at(-1)?.at ?? new Date(ctx.now.getTime() - 5_000).toISOString();
    const held = read.missed.flatMap((m) => m.wholeTo ?? []).sort()[0];
    ctx.cursor(held !== undefined && held < newest ? held : newest);
  },
  cursorNow: nowOrLater
} satisfies JumpableSource;
