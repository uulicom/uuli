// search_history: the pages and searches in the browsers' own history, for any day, read for the
// chat's question. Uuli keeps one line per page from its read (its latest visit) and notes the day
// only while noting is on; the history itself holds every visit, so "what did I open after that
// search on the 5th" has an answer even on a day Uuli was not noting (a blind run, 7 Dec).
//
// Each history file is copied first and the copy is read, read-only (`withCopy`): Chromium and Gecko
// browsers (every profile) and Safari (it needs Full Disk Access, and says so when refused).
// A row is kept by the scan's own rules (`historyRow`): a page with its title, site and
// address without a key or a code, a search with its words and no address, and nothing for a
// profile, a message, mail or meeting site, a login page or someone's handle. The user's
// never-store rules and forgotten pages drop a row before anything else; never-say rules hold it
// on its way out, as every tool's lines are. A row held matched all the same: it is counted by
// kind, so the answer never says nothing matched when something did. Nothing is stored; each call
// is its own row in What left this Mac. Decision: docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md.
import { here } from '../words.ts';
import { FULL_TEXT_NOTICE } from '../gate/index.ts';
import { recallSettings } from './recall-settings.ts';
import { os } from '@uuli/platform';
import { historyOn } from './turn.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { dateWords, dayOf, DAY_MS, type AccessChoice } from '@uuli/contract';
import {
  BROWSERS,
  chromiumProfiles,
  chromiumRoots,
  firefoxHistories,
  countedSql,
  decideText,
  historyRow,
  queryJson,
  rulesFor,
  withCopy
} from '@uuli/funnel';
import type { HistoryRow } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { readHome } from '../homes.ts';
import { openForgotten } from '../item-marks.ts';
import { said, type LiveLine, type LiveRead } from './lines.ts';

/** The most visits one search gives, newest first. */
export const HISTORY_MAX = 40;
/** The most rows one history file gives before they are judged. */
const PER_FILE = 400;
/** With no dates, how far back a search with words looks. */
export const HISTORY_DEFAULT_DAYS = 365;
/** With no words, the longest range one read lists. */
export const HISTORY_PLAIN_DAYS = 14;

/** Seconds between 1601 (Chromium), 1970 and 2001 (Safari). */
const CHROMIUM_OFFSET = 11_644_473_600;
const SAFARI_OFFSET = 978_307_200;

/** What Settings asks for when Safari's history is refused. */
export const SAFARI_REFUSED =
  "Safari's history needs Full Disk Access: System Settings, Privacy & Security, Full Disk Access, then turn on Uuli.";

/** One browser Uuli reads, as the scan knows it. */
type BrowserDef = (typeof BROWSERS)[number];

/** One history file: where, which browser, and the scan's own entry for it. */
interface HistoryFile {
  path: string;
  browser: string;
  def: BrowserDef;
}

interface Visit {
  url: string;
  title: string;
  at: Date;
  browser: string;
}

/** A date the AI wrote, or null. A bare date is that day's start, local time. */
function dateOf(s: string | undefined): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The end of a range: a bare date reaches the end of that day. */
function endOf(s: string | undefined): Date | null {
  const d = dateOf(s);
  if (!d) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s!.trim())) d.setHours(24, 0, 0, 0);
  return d;
}

/** SQL text for one word: a `like` pattern, lower case, its quotes and wildcards taken out. */
const likeWord = (w: string) => `'%${w.toLowerCase().replace(/['%_\\]/g, '')}%'`;

/** Every word in the title or the address. */
const wordsSql = (words: string[], title: string, url: string) =>
  words.map((w) => {
    // Older ChatGPT URLs predate the chatgpt.com domain.
    const alias = w === 'chatgpt' ? ` or lower(${url}) like '%://chat.openai.com/%'` : '';
    return `(lower(${title}) like ${likeWord(w)} or lower(${url}) like ${likeWord(w)}${alias})`;
  });

/** The visits in one history file, newest first, as its browser's own SQL reads them. */
async function readFile(
  { path, browser, def }: HistoryFile,
  from: Date,
  to: Date,
  words: string[]
): Promise<{ visits: Visit[]; refused: boolean; denied?: boolean }> {
  const r = await withCopy(path, async (copy) => {
    const s = (d: Date) => Math.floor(d.getTime() / 1000);
    if (def.firefox) {
      const where = [
        `v.visit_date >= ${s(from) * 1_000_000}`,
        `v.visit_date < ${s(to) * 1_000_000}`,
        await countedSql(copy, def),
        ...wordsSql(words, "coalesce(u.title, '')", 'u.url')
      ].join(' and ');
      return queryJson(
        copy,
        `select u.url as url, coalesce(u.title, '') as title, (v.visit_date / 1000000) as t
         from moz_historyvisits v join moz_places u on u.id = v.place_id
         where ${where} order by v.visit_date desc limit ${PER_FILE}`
      );
    }
    // Only the visits the scan counts: none synced from another device, no redirect hops.
    const counted = await countedSql(copy, def);
    if (def.chromium) {
      const cut = (d: Date) => (s(d) + CHROMIUM_OFFSET) * 1_000_000;
      const where = [
        `v.visit_time >= ${cut(from)}`,
        `v.visit_time < ${cut(to)}`,
        `u.url like 'http%'`,
        counted,
        ...wordsSql(words, "coalesce(u.title, '')", 'u.url')
      ].join(' and ');
      return queryJson(
        copy,
        `select u.url as url, coalesce(u.title, '') as title,
           (v.visit_time / 1000000 - ${CHROMIUM_OFFSET}) as t
         from visits v join urls u on u.id = v.url
         where ${where} order by v.visit_time desc limit ${PER_FILE}`
      );
    }
    const cut = (d: Date) => s(d) - SAFARI_OFFSET;
    const where = [
      `v.visit_time >= ${cut(from)}`,
      `v.visit_time < ${cut(to)}`,
      `i.url like 'http%'`,
      counted,
      ...wordsSql(words, "coalesce(v.title, '')", 'i.url')
    ].join(' and ');
    return queryJson(
      copy,
      `select i.url as url, coalesce(v.title, '') as title, (v.visit_time + ${SAFARI_OFFSET}) as t
       from history_visits v join history_items i on i.id = v.history_item
       where ${where} order by v.visit_time desc limit ${PER_FILE}`
    );
  });
  if (!r.ok) return { visits: [], refused: true, denied: r.reason === 'denied' };
  if (!r.value) return { visits: [], refused: true };
  return {
    visits: r.value.map((row) => ({
      url: String(row.url),
      title: String(row.title ?? ''),
      at: new Date(Number(row.t) * 1000),
      browser
    })),
    refused: false
  };
}

/** Every history file under `home`, with its browser. */
async function historyFiles(home: string): Promise<HistoryFile[]> {
  const out: HistoryFile[] = [];
  for (const b of BROWSERS) {
    if (b.chromium) {
      for (const root of await chromiumRoots(home, b.chromium))
        for (const profile of await chromiumProfiles(root).catch(() => []))
          out.push({ path: join(profile, 'History'), browser: b.label, def: b });
    } else if (b.firefox) {
      for (const path of await firefoxHistories(home, b.firefox))
        out.push({ path, browser: b.label, def: b });
    } else if (b.safari) out.push({ path: join(home, b.safari), browser: b.label, def: b });
  }
  return out;
}

/** A held row's kind, as the answer counts it ("2 profiles"). */
const HELD_WORDS: Record<Extract<HistoryRow, { kind: 'held' }>['why'], [string, string]> = {
  profile: ['profile', 'profiles'],
  private: ['message, mail or meeting page', 'message, mail or meeting pages'],
  untitled: ['page with no title of its own', 'pages with no title of their own']
};

/** The rows held by the scan's rules, by kind: "2 profiles, 1 sign-in or error page". */
function heldWords(held: Map<string, Set<string>>): string | null {
  const parts = [...held].map(([why, urls]) => {
    const [one, many] = HELD_WORDS[why as keyof typeof HELD_WORDS];
    return `${urls.size} ${urls.size === 1 ? one : many}`;
  });
  return parts.length ? parts.join(', ') : null;
}

/** The words a history search looks for: two letters or more, at most six. */
const wordsIn = (s: string | undefined) =>
  [...new Set((s ?? '').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 6);

/**
 * Pages and searches in the browsers' own history between `from` and `to` (dates like
 * "2026-12-05"; `to` the last day), holding every word given, newest first. With words and no
 * dates, the last year; with dates and no words, at most two weeks.
 */
export async function searchHistory(
  q: { words?: string; from?: string; to?: string; limit?: number; offset?: number },
  access: AccessChoice | null,
  now: Date
): Promise<LiveRead> {
  const off = (a: AccessChoice | null) =>
    said(
      [
        'Browser history is off.',
        ...recallSettings(a),
        ...(a?.aiReadsText !== true ? [FULL_TEXT_NOTICE] : []),
        ...(!a?.liveReads
          ? ['“Let Uuli open files when you ask” is off in Settings > Actions & permissions.']
          : [])
      ].join(' ')
    );
  if (!historyOn(access) || access?.aiReadsText !== true) return off(access);
  const home = readHome();
  if (!home) return said('Uuli reads no home folder here, so it has no browser history to read.');
  const stillOn = async () =>
    os !== 'linux' || historyOn(await (await memory()).getSetting<AccessChoice>('access'));
  if (!(await stillOn())) return off(await (await memory()).getSetting<AccessChoice>('access'));
  const words = wordsIn(q.words);
  const from = dateOf(q.from);
  const to = endOf(q.to ?? q.from) ?? now;
  if ((q.from && !from) || (q.to && !dateOf(q.to))) return said('Give the dates like 2026-12-05.');
  if (!words.length && !from) return said('Give some words or a day to search the history by.');
  const start = from ?? new Date(to.getTime() - HISTORY_DEFAULT_DAYS * DAY_MS);
  if (to <= start) return said('The last day comes before the first: give the range again.');
  if (!words.length && to.getTime() - start.getTime() > HISTORY_PLAIN_DAYS * DAY_MS)
    return said(
      `With no words, Uuli lists at most ${HISTORY_PLAIN_DAYS} days of history at a time: give a shorter range or some words.`
    );
  const limit = Math.min(HISTORY_MAX, Math.max(1, Math.floor(q.limit ?? HISTORY_MAX)));

  const offset = q.offset ?? 0;
  const files = (await historyFiles(home)).filter((f) => existsSync(f.path));
  const end = to < now ? to : now;
  if (end <= start) return said('The requested range begins in the future.');
  const read = await Promise.all(files.map((f) => readFile(f, start, end, words)));
  if (!(await stillOn())) return off(await (await memory()).getSetting<AccessChoice>('access'));
  const refused = [...new Set(files.filter((_, i) => read[i].refused).map((f) => f.browser))];

  // Dropped first: what a never-store rule names, and a page or site the user asked Uuli to forget.
  const stored = rulesFor('day', await (await memory()).guardrails());
  const forgotten = await openForgotten();
  const seen = new Set<string>();
  const lines: LiveLine[] = [];
  let held = 0;
  // Rows the scan's own rules never give, by kind, each address once: counted, never shown.
  const kept = new Map<string, Set<string>>();
  for (const v of read.flatMap((r) => r.visits).sort((a, b) => b.at.getTime() - a.at.getTime())) {
    if (lines.length > limit) break;
    const row = historyRow(v.url, v.title);
    if (row.kind === 'held') {
      kept.set(row.why, (kept.get(row.why) ?? new Set()).add(v.url));
      continue;
    }
    const text = row.kind === 'page' ? `${row.title} (${row.site})` : (row.term ?? '');
    if (!text.trim()) continue;
    const host = row.kind === 'page' ? row.site : null;
    if (
      decideText({ text, handles: host ? [host] : [] }, stored).action !== 'keep' ||
      forgotten({ host, url: row.kind === 'page' ? row.address : null, title: text })
    ) {
      held++;
      continue;
    }
    // One line a page a minute: a reload is not a second visit.
    const conversation = row.kind === 'page' && row.service ? (row.address ?? '') : '';
    const key = `${text}@${conversation}@${Math.floor(v.at.getTime() / 60_000)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (seen.size <= offset) continue;
    const when = dateWords(v.at, now);
    const at = v.at.toISOString();
    lines.push(
      row.kind === 'page'
        ? {
            cite: `history:${at}`,
            text: '',
            label: `${v.browser} history`,
            passage: {
              passage: `${text}${row.address ? ` ${row.address}` : ''}`,
              head: `A page they opened · ${when} · ${v.browser}${row.service ? ` · ${row.service}` : ''}`,
              mine: false,
              web: true
            },
            at
          }
        : {
            cite: `history:${at}`,
            text: '',
            label: `${v.browser} history`,
            passage: { passage: text, head: `A search they typed · ${when}`, mine: true },
            at,
            mine: true
          }
    );
  }
  const safariDenied = files.some((f, i) => f.browser === 'Safari' && read[i].denied);
  const notes = [
    `History window: ${dayOf(start)} through ${dayOf(new Date(end.getTime() - 1))}. To search an earlier period, pass both from and to.`,
    ...recallSettings(access),
    ...(safariDenied ? [SAFARI_REFUSED] : []),
    ...refused
      .filter((b) => b !== 'Safari' || !safariDenied)
      .map((b) => `${b}'s history could not be read.`),
    ...(!files.length
      ? [`No browser on this ${here.computer} keeps a history Uuli can read.`]
      : []),
    ...(held
      ? [`${held} left out by their own rules or because they asked Uuli to forget it.`]
      : []),
    ...(heldWords(kept)
      ? [`Also matched, held back by Uuli's own rules and never shown: ${heldWords(kept)}.`]
      : []),
    ...(!lines.length && !held && !kept.size && read.some((r) => !r.refused)
      ? [`Nothing in the history ${words.length ? 'holds those words' : 'falls'} in that range.`]
      : []),
    ...(lines.length > limit
      ? [`More matches. Repeat the same search with offset ${offset + limit}.`]
      : [])
  ];
  return { heading: 'Their browser history, read just now', lines: lines.slice(0, limit), notes };
}
