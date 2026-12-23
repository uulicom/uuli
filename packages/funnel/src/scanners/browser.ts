// Browser: what you read and look for on the web, from each browser's history
// database and bookmarks. Each database is copied to a temp folder, queried
// read-only, and the copy is deleted in a finally. Chromium browsers are read
// on every system, Safari on the Mac and Firefox Places on the Mac and Linux.
//
// Every amount is active minutes, never raw visits (2026-12-08): the distinct minutes in which
// a site, page or hour had at least one visit. A chess game that loads 46 URLs in 3 minutes
// weighs 3, not 46, so a site that changes its URL often no longer looks like where the time goes.
//
// It emits:
// - 'browser': one per browser, active minutes in 30 days.
// - 'domain': the top sites in 30 days, with active minutes per month over 180 days (m2026-06).
// - 'page': one per distinct page title in 180 days, whole as the browser showed it (a social
//   post's words only, from the platform's own title format), with the address of its latest
//   visit, only with the Searches and pages switch on; plus bookmarks, read with every switch off.
// - 'search': one per distinct search term, only with the same switch on.
// - 'platform': one per consumer platform (Instagram, YouTube, Netflix, news...),
//   with minutes per month and per hour, and minutes on profiles as a count.
// - 'rhythm': active minutes per hour of day across the whole history.
//
// A page keeps its full address (`pageAddress` in ../web.ts): host, path and query, without a
// login, a fragment or a query part that looks like a key, a code or a sign-in. Never kept: the
// address of a search, a profile, or a message, mail or meeting site, or the name or handle of a
// person whose profile was visited.
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { addDays, dayOf, monthOf, weekdayOf, type Day, type RawItem } from '@uuli/contract';
import { os, queryText, type Os } from '@uuli/platform';
import { breathe } from '../util/breathe.ts';
import { exists, fmt, isDenied, list, missedWhy, statOrNull, type ListResult } from '../util/fs.ts';
import { normalizeHost, registrableDomain, registrableName, tokensFromName } from '../tokens.ts';
import { pageAddress } from '../web.ts';
import type { ScanContext, Scanner, ScanWindow } from '../types.ts';

const TOP = 40;
/** How far back page titles, searches and monthly counts reach. */
export const DEEP_DAYS = 180;
/** Safety caps, so one enormous history cannot swamp the pipeline. Heaviest kept. */
export const PAGE_CAP = 30_000;
const SEARCH_CAP = 10_000;
/** Longest piece of a URL read out of the database: enough for the host, path and a query. */
const URL_CHARS = 600;
const BOOKMARKS_MAX_BYTES = 20 * 1024 * 1024;

interface BrowserDef {
  id: string;
  /** The word scan items show. */
  label: string;
  /** The app's bundle id, so an app in front is known as this browser (`isBrowserBundle`). */
  bundle: string;
  /** Chromium user-data folder, relative to home. */
  chromium?: string;
  /** Safari's History.db, relative to home. */
  safari?: string;
  /** Gecko profile root, relative to home. */
  firefox?: string;
}

/** Each browser's history, relative to home, on each system it keeps one on. */
const KNOWN: {
  id: string;
  label: string;
  /** The Mac app's bundle id, so an app in front is known as this browser (`isBrowserBundle`). */
  bundle: string;
  engine: 'chromium' | 'safari' | 'firefox';
  at: Partial<Record<Os, string>>;
}[] = [
  {
    id: 'edge',
    label: 'Microsoft Edge',
    bundle: 'com.microsoft.edgemac',
    engine: 'chromium',
    at: {
      darwin: 'Library/Application Support/Microsoft Edge',
      win32: 'AppData/Local/Microsoft/Edge/User Data',
      linux: '.config/microsoft-edge'
    }
  },
  {
    id: 'chrome',
    label: 'Google Chrome',
    bundle: 'com.google.Chrome',
    engine: 'chromium',
    at: {
      darwin: 'Library/Application Support/Google/Chrome',
      win32: 'AppData/Local/Google/Chrome/User Data',
      linux: '.config/google-chrome'
    }
  },
  {
    id: 'brave',
    label: 'Brave',
    bundle: 'com.brave.Browser',
    engine: 'chromium',
    at: {
      darwin: 'Library/Application Support/BraveSoftware/Brave-Browser',
      win32: 'AppData/Local/BraveSoftware/Brave-Browser/User Data',
      linux: '.config/BraveSoftware/Brave-Browser'
    }
  },
  {
    id: 'chromium',
    label: 'Chromium',
    bundle: 'org.chromium.Chromium',
    engine: 'chromium',
    at: { linux: '.config/chromium' }
  },
  {
    id: 'firefox',
    label: 'Firefox',
    bundle: 'org.mozilla.firefox',
    engine: 'firefox',
    at: { darwin: 'Library/Application Support/Firefox/Profiles', linux: '.mozilla/firefox' }
  },
  {
    id: 'zen',
    label: 'Zen',
    bundle: 'app.zen-browser.zen',
    engine: 'firefox',
    at: { darwin: 'Library/Application Support/zen/Profiles' }
  },
  {
    id: 'vivaldi',
    label: 'Vivaldi',
    bundle: 'com.vivaldi.Vivaldi',
    engine: 'chromium',
    at: { darwin: 'Library/Application Support/Vivaldi' }
  },
  {
    id: 'dia',
    label: 'Dia',
    bundle: 'company.thebrowser.dia',
    engine: 'chromium',
    at: { darwin: 'Library/Application Support/Dia/User Data' }
  },
  {
    id: 'comet',
    label: 'Comet',
    bundle: 'ai.perplexity.comet',
    engine: 'chromium',
    at: { darwin: 'Library/Application Support/Comet' }
  },
  {
    id: 'atlas',
    label: 'Atlas',
    bundle: 'com.openai.atlas',
    engine: 'chromium',
    at: { darwin: 'Library/Application Support/com.openai.atlas' }
  },
  // Arc on Windows installs as a store package whose folder name is not a known fixed path.
  {
    id: 'arc',
    label: 'Arc',
    bundle: 'company.thebrowser.Browser',
    engine: 'chromium',
    at: { darwin: 'Library/Application Support/Arc/User Data' }
  },
  {
    id: 'safari',
    label: 'Safari',
    bundle: 'com.apple.Safari',
    engine: 'safari',
    at: { darwin: 'Library/Safari/History.db' }
  }
];

/**
 * The browsers read on system `o`, in a fixed order. Windows folders sit under %LOCALAPPDATA%,
 * which is AppData\Local in the home folder unless the user moved it.
 */
export function browsersOn(o: Os): BrowserDef[] {
  return KNOWN.flatMap(({ id, label, bundle, engine, at }): BrowserDef[] => {
    const dir = at[o];
    if (!dir) return [];
    return [{ id, label, bundle, [engine]: dir }];
  });
}

/** The browsers whose history Uuli reads on this system. */
export const BROWSERS: BrowserDef[] = browsersOn(os);

/**
 * Every browser family Uuli knows, by its base bundle id: the ones whose history it reads (on any
 * system), then the rest. A browser's window title is the page it shows, so with "Searches and
 * pages" off none of theirs is kept. A browser missing here is not recognised. Safari's and
 * Chrome's ids were measured with lsappinfo; the rest are each vendor's. On Windows the panel's
 * "bundle" is the program's file name, so the browsers' program names are families too.
 */
const BROWSER_FAMILIES: readonly string[] = [
  ...KNOWN.map((b) => b.bundle),
  'com.apple.SafariTechnologyPreview',
  'org.gnome.Epiphany',
  'org.kde.falkon',
  'org.mozilla.nightly',
  'org.mozilla.firefoxdeveloperedition',
  'com.operasoftware.Opera',
  'com.operasoftware.OperaGX',
  'com.kagi.kagimacOS',
  'com.duckduckgo.macos.browser',
  'org.torproject.torbrowser',
  'net.waterfox.waterfox',
  'io.gitlab.librewolf-community',
  'msedge.exe',
  'chrome.exe',
  'brave.exe',
  'arc.exe',
  'firefox.exe',
  'opera.exe',
  'vivaldi.exe',
  'chromium.exe',
  'waterfox.exe',
  'librewolf.exe',
  'zen.exe'
].map((id) => id.toLowerCase());

/**
 * True for an app of a declared browser family: its base id, or the base id, a dot and more, which
 * covers release channels (`com.google.Chrome.beta`, `com.google.chrome.for.testing`) and web apps
 * (`com.google.Chrome.app.<id>`; a running Safari web app is `com.apple.Safari.WebApp.<id>`,
 * measured with lsappinfo). Compared without case, since vendors vary it. Every id under a family
 * counts, helper processes too: this gates reading a window title that may be a page, so an id
 * that is wrongly counted only loses a title, while one wrongly left out would leak a page.
 */
export function isBrowserBundle(bundle: string): boolean {
  const id = bundle.toLowerCase();
  return BROWSER_FAMILIES.some((base) => id === base || id.startsWith(`${base}.`));
}

/** Seconds between 1601-01-01 (Chromium's epoch) and 1970-01-01. */
export const CHROMIUM_EPOCH_OFFSET = 11_644_473_600;
/** Seconds between 1970-01-01 and 2001-01-01 (Safari's epoch). */
const SAFARI_EPOCH_OFFSET = 978_307_200;

// ---------------------------------------------------------------------------
// SQL. Every text column is stripped of tabs and line breaks so a row is one line.

const HOST_SQL = (col: string) =>
  `substr(replace(replace(${col},'https://',''),'http://',''),1,instr(replace(replace(${col},'https://',''),'http://','')||'/','/')-1)`;
const CLEAN = (col: string) =>
  `replace(replace(replace(${col},char(9),' '),char(10),' '),char(13),' ')`;

interface Dialect {
  /** The visit time column as Unix seconds. */
  unix: string;
  /** A date in the database's own time unit. */
  cutoff: (date: Date) => number;
  /** Visits joined to their URL rows, as `v` and `u`. */
  from: string;
  /** The page title column. */
  title: string;
  /** Seconds spent on a page's visits in a page row, or '0' where the browser keeps none. */
  duration: string;
  /** The visits table, whose columns `counted` is checked against. */
  visits: string;
  /**
   * A visit of the user's own: made on this device, and the end of any redirect chain. Each check
   * runs only where the database has the column or table it `needs`.
   */
  counted: { needs: string; sql: string }[];
  /** The address bar's searches table, or null; read only where the database has it. */
  searches: string | null;
}

/** Chrome's page transition qualifier for the visit a redirect chain ends at. */
const CHAIN_END = 0x20000000;

const CHROMIUM: Dialect = {
  unix: `(v.visit_time/1000000 - ${CHROMIUM_EPOCH_OFFSET})`,
  cutoff: (date) => (Math.floor(date.getTime() / 1000) + CHROMIUM_EPOCH_OFFSET) * 1_000_000,
  from: 'visits v join urls u on u.id=v.url',
  title: 'u.title',
  // visit_duration is in microseconds.
  duration: 'coalesce(sum(v.visit_duration),0)/1000000.0',
  visits: 'visits',
  searches: 'keyword_search_terms',
  counted: [
    // Only a chain's end counts, so a shortener's hop does not; Chrome's history shows the same.
    { needs: 'transition', sql: `(v.transition & ${CHAIN_END}) != 0` },
    // Source 0 is a visit synced from another device.
    {
      needs: 'visit_source',
      sql: 'not exists (select 1 from visit_source s where s.id = v.id and s.source = 0)'
    }
  ]
};

// Firefox desktop stores microseconds since 1970. Its "source" is where a
// navigation started (e.g. search), not which computer it came from. Sync's
// history engine passes incoming timestamps through JS Date (whole ms).
// Without an explicit local flag omit every ambiguous whole-ms visit, even
// though that also loses some local visits. See history.sys.mjs _recordToPlaceInfo.
const FIREFOX: Dialect = {
  unix: '(v.visit_time/1000000)',
  cutoff: (date) => date.getTime() * 1000,
  from: '(select *, visit_date as visit_time from moz_historyvisits) v join moz_places u on u.id=v.place_id',
  title: 'u.title',
  duration: '0',
  visits: 'moz_historyvisits',
  searches: null,
  counted: []
};

const SAFARI: Dialect = {
  unix: `(v.visit_time + ${SAFARI_EPOCH_OFFSET})`,
  cutoff: (date) => Math.floor(date.getTime() / 1000) - SAFARI_EPOCH_OFFSET,
  from: 'history_visits v join history_items u on u.id=v.history_item',
  // Safari keeps the title per visit; beside max(visit_time) SQLite returns the latest one.
  title: 'v.title',
  duration: '0',
  visits: 'history_visits',
  searches: null,
  counted: [
    // Origin 1 is a visit synced through iCloud.
    { needs: 'origin', sql: 'v.origin = 0' },
    // A visit that redirected on is a hop; the visit it led to counts.
    { needs: 'redirect_destination', sql: 'v.redirect_destination is null' }
  ]
};

/**
 * One copied history: its dialect, the condition its own visits meet, and whether it has the
 * dialect's searches table.
 */
interface History {
  d: Dialect;
  counted: string;
  searches: boolean;
}

/**
 * The condition every query shares: a visit of the user's own, and none after the scan's `now`.
 */
const visitsIn = ({ d, counted }: History, w: ScanWindow) =>
  `v.visit_time > ${d.cutoff(w.since)} and v.visit_time <= ${d.cutoff(w.until)} and ${counted}`;

/** The minute a visit fell in, as a whole number: visits in the same minute count once. */
const minuteOf = (d: Dialect) => `cast(${d.unix}/60 as integer)`;

/** Every site's active minutes: they add up across browsers before the top sites are cut. */
function domainSql(h: History, w: ScanWindow): string {
  return `select ${HOST_SQL('u.url')} d, count(distinct ${minuteOf(h.d)}) c from ${h.d.from} where ${visitsIn(h, w)} and u.url like 'http%' group by d;`;
}

/** Active minutes on all sites in the window, each minute once however many sites it held. */
function totalSql(h: History, w: ScanWindow): string {
  return `select count(distinct ${minuteOf(h.d)}) from ${h.d.from} where ${visitsIn(h, w)} and u.url like 'http%';`;
}

/** Active minutes per host and month ('YYYY-MM', local time) in the window. */
function monthSql(h: History, w: ScanWindow): string {
  return `select ${HOST_SQL('u.url')}, strftime('%Y-%m', ${h.d.unix}, 'unixepoch', 'localtime'), count(distinct ${minuteOf(h.d)}) from ${h.d.from} where ${visitsIn(h, w)} and u.url like 'http%' group by 1, 2;`;
}

/** Active minutes per host and hour of day ('00'..'23', local time) in the window. */
function hostHourSql(h: History, w: ScanWindow): string {
  return `select ${HOST_SQL('u.url')}, strftime('%H', ${h.d.unix}, 'unixepoch', 'localtime'), count(distinct ${minuteOf(h.d)}) from ${h.d.from} where ${visitsIn(h, w)} and u.url like 'http%' group by 1, 2;`;
}

/** Active minutes per hour of day across the whole history up to `until`. */
function hourSql({ d, counted }: History, until: Date): string {
  return `select strftime('%H', ${d.unix}, 'unixepoch', 'localtime'), count(distinct ${minuteOf(d)}) from ${d.from} where v.visit_time > 0 and v.visit_time <= ${d.cutoff(until)} and ${counted} group by 1;`;
}

/**
 * One row per URL visited in the window: id, URL (cut short), latest title, active minutes, latest
 * visit, seconds on the page, and every visit's time, comma separated.
 */
function pageSql(h: History, w: ScanWindow): string {
  const { d } = h;
  return `select u.id, substr(${CLEAN('u.url')},1,${URL_CHARS}), ${CLEAN(`coalesce(${d.title},'')`)}, count(distinct ${minuteOf(d)}), max(v.visit_time), ${d.duration}, group_concat(v.visit_time) from ${d.from} where ${visitsIn(h, w)} and u.url like 'http%' group by u.id;`;
}

/**
 * Chromium's own record of searches typed into the address bar (`d.searches`): the URL's id, the
 * term, its active minutes, the latest, and every visit's time, comma separated.
 */
function keywordSql(h: History, w: ScanWindow): string {
  return `select k.url_id, ${CLEAN('k.term')}, count(distinct ${minuteOf(h.d)}), max(v.visit_time), group_concat(v.visit_time) from ${h.d.searches} k join visits v on v.url=k.url_id where ${visitsIn(h, w)} group by k.url_id;`;
}

/** The checks of `d.counted` and the searches table this copied database has the names for. */
async function historyOf(db: string, d: Dialect): Promise<History> {
  const names = await query(
    db,
    `select name from pragma_table_info('${d.visits}') union select name from sqlite_master where type = 'table';`
  );
  const has = new Set((names ?? '').split('\n'));
  if (d === FIREFOX) {
    // Followed links, typed URLs, bookmarks, redirects and reloads. Exclude
    // subframes, downloads, and destinations that immediately redirect again.
    const local = has.has('is_local') ? 'v.is_local = 1' : 'v.visit_date % 1000 <> 0';
    const counted = `${local} and v.visit_type in (1,2,3,5,6,9)
      and (u.url like 'https://%' or u.url like 'http://%')
      and not exists (select 1 from moz_historyvisits hop
        where hop.from_visit = v.id and hop.visit_type in (5,6))`;
    return { d, counted, searches: false };
  }
  const checks = d.counted.filter((c) => has.has(c.needs)).map((c) => c.sql);
  return {
    d,
    counted: checks.length ? checks.join(' and ') : '1',
    searches: d.searches !== null && has.has(d.searches)
  };
}

/**
 * SQL over visits aliased `v` for a visit of the user's own in browser `b`'s copied history. The
 * watcher's pages reader uses it too, so the day and the scan count the same visits.
 */
export async function countedSql(copy: string, b: BrowserDef): Promise<string> {
  return (await historyOf(copy, b.chromium ? CHROMIUM : b.firefox ? FIREFOX : SAFARI)).counted;
}

/** "host<TAB>count" lines into a host to minutes map, merging www and ports. */
export function parseHostCounts(text: string, into = new Map<string, number>()) {
  for (const line of text.split('\n')) {
    const [rawHost, rawCount] = line.split('\t');
    const count = Number(rawCount);
    if (!rawHost || !Number.isFinite(count)) continue;
    const host = cleanHost(rawHost);
    if (!host) continue;
    into.set(host, (into.get(host) ?? 0) + count);
  }
  return into;
}

/** "host<TAB>bucket<TAB>count" lines into host, then bucket, then count. */
function parseHostBuckets(text: string, into: Map<string, Map<string, number>>) {
  for (const line of text.split('\n')) {
    const [rawHost, bucket, rawCount] = line.split('\t');
    const count = Number(rawCount);
    if (!rawHost || !bucket || !Number.isFinite(count)) continue;
    const host = cleanHost(rawHost);
    if (!host) continue;
    const m = into.get(host) ?? new Map<string, number>();
    m.set(bucket, (m.get(bucket) ?? 0) + count);
    into.set(host, m);
  }
}

function cleanHost(raw: string): string {
  return normalizeHost(raw.replace(/^[^@]*@/, ''));
}

// ---------------------------------------------------------------------------
// Platforms: consumer sites where everyday interests live.

export interface PlatformDef {
  id: string;
  label: string;
  /** Registrable domains: 'x.com'. */
  domains?: string[];
  /** Registrable names that count under any country ending: 'amazon' for amazon.de. */
  names?: string[];
  /** Exact hosts, checked before anything else: 'cooking.nytimes.com'. */
  hosts?: string[];
  /** Whether visits to people's profiles are counted. */
  profiles?: boolean;
}

const WEB_AI = [
  { id: 'chatgpt', label: 'ChatGPT', hosts: ['chatgpt.com', 'chat.openai.com'] },
  { id: 'claude', label: 'Claude', hosts: ['claude.ai'] },
  { id: 'gemini', label: 'Gemini', hosts: ['gemini.google.com'] },
  { id: 'perplexity', label: 'Perplexity', hosts: ['perplexity.ai'] },
  { id: 'grok', label: 'Grok', hosts: ['grok.com'] }
];

const AI_BY_ID = new Map(WEB_AI.map((p) => [p.id, p.label]));

export const PLATFORMS: PlatformDef[] = [
  ...WEB_AI,
  { id: 'instagram', label: 'Instagram', domains: ['instagram.com'], profiles: true },
  { id: 'facebook', label: 'Facebook', domains: ['facebook.com', 'fb.com'], profiles: true },
  { id: 'x', label: 'X', domains: ['x.com', 'twitter.com'], profiles: true },
  { id: 'threads', label: 'Threads', domains: ['threads.net', 'threads.com'], profiles: true },
  { id: 'tiktok', label: 'TikTok', domains: ['tiktok.com'], profiles: true },
  { id: 'youtube', label: 'YouTube', domains: ['youtube.com', 'youtu.be'] },
  { id: 'reddit', label: 'Reddit', domains: ['reddit.com', 'redd.it'], profiles: true },
  { id: 'linkedin', label: 'LinkedIn', domains: ['linkedin.com'], profiles: true },
  { id: 'pinterest', label: 'Pinterest', names: ['pinterest'] },
  { id: 'netflix', label: 'Netflix', domains: ['netflix.com'] },
  { id: 'hulu', label: 'Hulu', domains: ['hulu.com'] },
  { id: 'disney', label: 'Disney+', domains: ['disneyplus.com'] },
  { id: 'max', label: 'Max', domains: ['max.com', 'hbomax.com'] },
  { id: 'primevideo', label: 'Prime Video', domains: ['primevideo.com'] },
  { id: 'spotify', label: 'Spotify', domains: ['spotify.com'] },
  { id: 'twitch', label: 'Twitch', domains: ['twitch.tv'] },
  { id: 'amazon', label: 'Amazon', names: ['amazon'] },
  { id: 'etsy', label: 'Etsy', domains: ['etsy.com'] },
  { id: 'ebay', label: 'eBay', names: ['ebay'] },
  {
    id: 'recipes',
    label: 'Recipe sites',
    hosts: ['cooking.nytimes.com'],
    domains: [
      'allrecipes.com',
      'foodnetwork.com',
      'seriouseats.com',
      'bonappetit.com',
      'epicurious.com',
      'budgetbytes.com',
      'simplyrecipes.com',
      'tasty.co',
      'delish.com',
      'food52.com',
      'bbcgoodfood.com',
      'kingarthurbaking.com',
      'smittenkitchen.com',
      'thekitchn.com',
      'minimalistbaker.com',
      'cookieandkate.com',
      'recipetineats.com'
    ]
  },
  {
    id: 'news',
    label: 'News sites',
    hosts: ['news.google.com', 'news.yahoo.com', 'abcnews.go.com'],
    domains: [
      'nytimes.com',
      'washingtonpost.com',
      'wsj.com',
      'theguardian.com',
      'bbc.com',
      'bbc.co.uk',
      'cnn.com',
      'reuters.com',
      'apnews.com',
      'npr.org',
      'bloomberg.com',
      'foxnews.com',
      'nbcnews.com',
      'cbsnews.com',
      'usatoday.com',
      'latimes.com',
      'theatlantic.com',
      'economist.com',
      'ft.com',
      'politico.com',
      'axios.com',
      'newyorker.com',
      'aljazeera.com'
    ]
  },
  {
    id: 'travel',
    label: 'Travel booking',
    names: ['booking', 'airbnb', 'expedia', 'kayak', 'tripadvisor', 'skyscanner'],
    domains: [
      'hotels.com',
      'vrbo.com',
      'priceline.com',
      'southwest.com',
      'delta.com',
      'united.com',
      'aa.com',
      'jetblue.com',
      'alaskaair.com',
      'marriott.com',
      'hilton.com',
      'hyatt.com',
      'ihg.com'
    ]
  }
];

const PLATFORM_BY_ID = new Map(PLATFORMS.map((p) => [p.id, p]));
/** Platforms that group many sites. */
const CATEGORY_PLATFORMS = new Set(['news', 'recipes', 'travel']);

/** The platform a host belongs to, or undefined. */
export function platformOf(host: string): PlatformDef | undefined {
  const h = normalizeHost(host);
  const domain = registrableDomain(h);
  const name = registrableName(h);
  for (const p of PLATFORMS) if (p.hosts?.includes(h)) return p;
  for (const p of PLATFORMS) {
    if (p.domains?.includes(domain)) return p;
    if (p.names?.includes(name)) return p;
  }
  return undefined;
}

/**
 * Sites whose page titles are messages, mail subjects, meetings or contacts.
 * Their titles are never kept; the site still counts as a domain.
 */
const COMMS_HOSTS = new Set(
  `mail.google.com calendar.google.com contacts.google.com chat.google.com meet.google.com
   voice.google.com messages.google.com outlook.live.com outlook.office.com outlook.office365.com
   mail.yahoo.com mail.proton.me account.proton.me messenger.com web.whatsapp.com
   web.telegram.org app.slack.com teams.microsoft.com teams.live.com mail.aol.com
   app.fastmail.com`
    .split(/\s+/)
    .filter(Boolean)
);
const COMMS_DOMAINS = new Set([
  'whatsapp.com',
  'discord.com',
  'slack.com',
  'zoom.us',
  'messenger.com',
  'fastmail.com'
]);

// ---------------------------------------------------------------------------
// Titles: kept whole, as the browser showed them. A social post keeps only its words, from the
// platform's own title format.

/** Lowercase letters and digits only, for comparing a community's name with its title. */
function squash(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const MENTION = /(^|\s)@[\w.]{2,}/g;
const LINK = /\b(https?:\/\/|www\.)\S+/gi;

function tidy(text: string): string {
  return text
    .replace(LINK, ' ')
    .replace(EMAIL, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:|,.-]+|[\s:|,-]+$/g, '')
    .trim();
}

/** What a history row was: a page with content, a profile visit, a search, or nothing to keep. */
export type PageRead =
  | {
      kind: 'page';
      /** Registrable domain, or the exact host of a web AI service. */
      site: string;
      content: string;
      platform?: string;
      youtube: boolean;
      /** A public community: 'r/sourdough'. */
      community?: string;
    }
  | { kind: 'profile'; platform: string }
  | { kind: 'search'; term: string | null }
  | { kind: 'skip'; why?: 'private' };

/** A row on a message, mail or meeting site: never kept. */
const PRIVATE = { kind: 'skip', why: 'private' } as const;

/** The search term in a Google, Bing, DuckDuckGo or YouTube results URL. */
export function searchTermOf(url: URL): string | null {
  const host = normalizeHost(url.hostname);
  const name = registrableName(host);
  const path = url.pathname;
  let raw: string | null = null;
  if (name === 'google' && path === '/search') raw = url.searchParams.get('q');
  else if (name === 'bing' && path === '/search') raw = url.searchParams.get('q');
  else if (name === 'duckduckgo' && (path === '/' || path === '')) raw = url.searchParams.get('q');
  else if (name === 'youtube' && path === '/results') raw = url.searchParams.get('search_query');
  return raw === null ? null : normalizeTerm(raw);
}

/** Whether a URL is any site's own search results, whose title carries the query. */
function isSearchPage(url: URL): boolean {
  const p = url.pathname.toLowerCase();
  const q = url.searchParams;
  const hasQuery = ['q', 'query', 'search_query', 'k', 'keywords', 'search', 'p', 'term'].some(
    (k) => q.has(k)
  );
  return hasQuery && (/search|results/.test(p) || p === '/s' || p === '/' || p === '');
}

/** A search term, lowercased and tidied; null when empty or when it is really a URL. */
export function normalizeTerm(raw: string): string | null {
  const t = raw.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 150);
  if (!t || !/\p{L}/u.test(t)) return null;
  // Someone typed an address into the search box: that is a URL, never kept.
  if (/:\/\/|^www\.|^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t)) return null;
  return t;
}

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

/** First path segments on Instagram, Facebook and X that are not someone's profile. */
const IG_RESERVED = words(
  `explore reels reel p tv stories direct accounts about legal developer web challenge emails ar
   topics privacy session`
);
const FB_RESERVED = words(
  `watch marketplace groups events gaming reel reels stories photo photo.php permalink.php
   story.php profile.php people messages notifications friends settings login search hashtag
   bookmarks pages home.php saved memories help privacy policies ads business`
);
const X_RESERVED = words(
  `home explore notifications messages search i settings compose hashtag login logout signup tos
   privacy jobs`
);

/** "Name on X: "the post" / X" gives the post; the poster's name is dropped. */
function quotedPost(title: string, on: RegExp): string | null {
  const m = title.match(on);
  if (!m) return null;
  return title
    .slice(m.index! + m[0].length)
    .trim()
    .replace(/^["“]|["”]$/g, '')
    .replace(MENTION, '$1')
    .trim();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Reads one history row: a page with its whole title, a search, a profile visit, or a row never
 * kept. Never returns any part of the URL beyond the registrable site, and never a profile's name.
 */
export function readPage(rawUrl: string, rawTitle: string): PageRead {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { kind: 'skip' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'skip' };
  const host = normalizeHost(url.hostname);
  if (!host) return { kind: 'skip' };
  const service = WEB_AI.find((p) => p.hosts.includes(host));
  const site = service ? host : registrableDomain(host);

  const term = searchTermOf(url);
  if (!service && (term !== null || isSearchPage(url))) return { kind: 'search', term };
  if (COMMS_HOSTS.has(host) || COMMS_DOMAINS.has(site)) return PRIVATE;

  const platform = service ?? platformOf(host);
  const pid = platform?.id;
  const seg = url.pathname.split('/').filter(Boolean);
  const first = (seg[0] ?? '').toLowerCase();
  let title = rawTitle.replace(/^\(\d+\+?\)\s*/, '').trim();
  let youtube = false;
  let community: string | undefined;

  // People: a profile becomes a count for its platform, never a name.
  switch (pid) {
    case 'instagram':
      if (first === 'direct') return PRIVATE;
      if (first === 'stories' || (first && !IG_RESERVED.has(first)))
        return { kind: 'profile', platform: pid };
      if (first === 'p' || first === 'reel' || first === 'tv') {
        const post = quotedPost(title, /on Instagram:/i);
        if (!post) return { kind: 'skip' };
        title = post;
      }
      break;
    case 'facebook':
      if (first === 'messages' || first === 'groups') return PRIVATE;
      if (first === 'profile.php' || first === 'people') return { kind: 'profile', platform: pid };
      if (first && !FB_RESERVED.has(first)) return { kind: 'profile', platform: pid };
      break;
    case 'x':
      if (first === 'messages' || first === 'i') return PRIVATE;
      if (first && !X_RESERVED.has(first)) {
        if (seg[1] !== 'status') return { kind: 'profile', platform: pid };
        const end = title.lastIndexOf('/');
        if (end < 0 || !/^(?:X|Twitter)$/i.test(title.slice(end + 1).trim()))
          return { kind: 'skip' };
        const post = quotedPost(title.slice(0, end), /on (?:X|Twitter):/i);
        if (!post) return { kind: 'skip' };
        title = post;
      }
      break;
    case 'threads':
      if (first.startsWith('@')) {
        if (seg[1] !== 'post') return { kind: 'profile', platform: pid };
        const post = quotedPost(title, /on Threads:?/i);
        if (!post) return { kind: 'skip' };
        title = post;
      }
      break;
    case 'tiktok':
      if (first.startsWith('@')) {
        if (seg[1] !== 'video') return { kind: 'profile', platform: pid };
        // "Name (@handle) on TikTok | caption" or "caption | TikTok": keep the caption only.
        title = title
          .replace(/^.*?\(@[\w.]+\)\s*(on TikTok)?\s*[|:]?\s*/i, '')
          .replace(/^.+? on TikTok\s*[|:]\s*/i, '')
          .replace(MENTION, '$1');
      }
      break;
    case 'linkedin':
      if (first === 'in' || first === 'pub') return { kind: 'profile', platform: pid };
      if (first === 'messaging' || first === 'feed' || first === 'mynetwork') return PRIVATE;
      if (first === 'posts') {
        const post = quotedPost(title, /on LinkedIn:/i);
        if (!post) return { kind: 'skip' };
        title = post.replace(/\s*\|\s*\d+\s+comments?$/i, '');
      }
      break;
    case 'reddit':
      if (first === 'user' || first === 'u') return { kind: 'profile', platform: pid };
      if (first === 'message' || first === 'chat') return PRIVATE;
      if (first === 'r' && seg[1]) {
        community = `r/${seg[1].toLowerCase()}`;
        const sub = escapeRe(seg[1]);
        title = title
          .replace(new RegExp(`^r/${sub}\\s+on Reddit:\\s*`, 'i'), '')
          .replace(new RegExp(`\\s*[:|-]\\s*r/${sub}\\s*$`, 'i'), '')
          .replace(new RegExp(`^r/${sub}\\s*[:|-]\\s*`, 'i'), '');
        // A subreddit's own front page: the community is the content.
        if (squash(title) === squash(`r/${seg[1]}`) || squash(title) === squash(seg[1])) {
          title = community;
        }
      }
      break;
    case 'youtube':
      if (first === 'watch' || first === 'shorts') youtube = true;
      break;
    case 'spotify':
      if (first === 'user') return { kind: 'profile', platform: pid };
      // "Song - song and lyrics by Artist" keeps the artist; a playlist's maker may be a private person.
      title = title.replace(/\s+/g, ' ');
      {
        const start = title.search(/ - playlist by /i);
        if (start >= 0) {
          const suffix = title.slice(start).match(/ \| Spotify$/i);
          title = title.slice(0, start) + (suffix?.[0] ?? '');
        }
      }
      title = title.replace(/ - (song|album|single|ep)( and lyrics)? by /i, ', by ');
      break;
  }

  // The browser shows the address when a page has no title: that is no title.
  if (/:\/\/|^[\w-]+(\.[\w-]+)+(\/|$)/.test(title.trim())) return { kind: 'skip' };
  // The whole title, as the browser showed it. The site is a field of its own.
  const content = tidy(title);
  if (!content) return { kind: 'skip' };
  return { kind: 'page', site, content, platform: pid, youtube, community };
}

// ---------------------------------------------------------------------------
// Reading the databases.

/** Copies a database (and its WAL file, which holds recent visits) into `dir`. */
async function copyDb(source: string, dir: string, name: string) {
  const target = join(dir, name);
  try {
    await copyFile(source, target);
  } catch (err) {
    return { denied: isDenied(err), path: null };
  }
  // Without its WAL the copy lacks the newest visits: the read goes on, named as partial.
  let whole = true;
  for (const suffix of ['-wal', '-journal']) {
    if (await exists(source + suffix))
      await copyFile(source + suffix, target + suffix).catch(() => (whole = false));
  }
  return { denied: false, path: target, whole };
}

/**
 * Runs one query on a copy, as the tab-separated lines the parsers above read; null when it
 * fails (an older schema, a damaged file).
 */
async function query(db: string, sql: string): Promise<string | null> {
  const r = await queryText(db, sql, { timeoutMs: 30_000 });
  return r.ok ? r.rows.map((row) => `${row.join('\t')}\n`).join('') : null;
}

interface NamedProfile {
  name: string | null;
  account: string | null;
}

/**
 * The profiles a Chromium browser's Local State names: what the person called each, and the
 * account it is signed in to. Only those with a name of the person's own or an account.
 */
export async function profileNames(userData: string): Promise<Map<string, NamedProfile>> {
  const out = new Map<string, NamedProfile>();
  const text = await readFile(join(userData, 'Local State'), 'utf8').catch(() => null);
  if (!text) return out;
  let cache: Record<
    string,
    { name?: string; user_name?: string; is_using_default_name?: boolean }
  > = {};
  try {
    cache =
      (JSON.parse(text) as { profile?: { info_cache?: typeof cache } }).profile?.info_cache ?? {};
  } catch {
    return out;
  }
  for (const [dir, info] of Object.entries(cache)) {
    const name = (info.name ?? '').trim();
    const account = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(info.user_name ?? '')
      ? info.user_name!.toLowerCase()
      : null;
    // The browser marks a name it gave itself ("Person 1"); any other name is the person's own.
    const own = name && info.is_using_default_name !== true ? name : null;
    if (own || account) out.set(dir, { name: own, account });
  }
  return out;
}

function profileItem(
  b: { id: string; label: string },
  dir: string,
  p: NamedProfile,
  minutes: number
): RawItem {
  const domain = p.account?.split('@')[1] ?? null;
  const said = p.name ?? p.account!;
  return {
    source: 'browser',
    kind: 'browser-profile',
    key: `${b.id}:${dir}`,
    label: said,
    text: `A ${b.label} profile${p.name ? ` named "${p.name}"` : ''}${p.account ? `, signed in as ${p.account}` : ''}: ${fmt(minutes)} active minutes in the last 30 days.`,
    weight: minutes,
    facts: {
      browser: b.label,
      ...(p.name ? { name: p.name } : {}),
      ...(p.account ? { account: p.account, domain } : {}),
      minutes30d: minutes
    },
    tokens: tokensFromName(said)
  };
}

/** Chromium profile folders: Default and Profile N. */
const packagedProfiles: Record<string, string[]> = {
  '.config/chromium': [
    'snap/chromium/common/chromium',
    '.var/app/org.chromium.Chromium/config/chromium'
  ],
  '.config/google-chrome': ['.var/app/com.google.Chrome/config/google-chrome'],
  '.config/microsoft-edge': ['.var/app/com.microsoft.Edge/config/microsoft-edge'],
  '.config/BraveSoftware/Brave-Browser': [
    '.var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser',
    'snap/brave/common/.config/BraveSoftware/Brave-Browser'
  ]
};

export async function chromiumRoots(home: string, base: string) {
  if (os === 'win32') return [join(home, base)];
  const root = await realpath(home).catch(() => null);
  if (!root) return [];
  const paths = [];
  for (const part of [base, ...(packagedProfiles[base] ?? [])]) {
    const path = join(home, part);
    const real = await realpath(path).catch(() => null);
    if (real !== join(root, part)) continue;
    const local = await lstat(join(path, 'Local State')).catch(() => null);
    if (!local || local.isFile()) paths.push(path);
  }
  return paths;
}

export async function chromiumProfiles(userData: string): Promise<string[]> {
  const candidates = profilesIn(await list(userData), userData);
  return safeProfiles(candidates);
}

async function safeProfiles(candidates: string[]) {
  if (os === 'win32') return candidates;
  const profiles: string[] = [];
  for (const profile of candidates) {
    const info = await Promise.all(
      ['History', 'History-wal', 'History-journal', 'Bookmarks'].map((name) =>
        lstat(join(profile, name)).catch(() => null)
      )
    );
    if (info.every((entry) => !entry || entry.isFile() || (os === 'darwin' && entry.isDirectory())))
      profiles.push(profile);
  }
  return profiles;
}

function profilesIn(r: ListResult, userData: string): string[] {
  if (!r.ok) return [];
  return r.entries
    .filter((e) => e.isDirectory() && /^(Default|Profile \d+)$/.test(e.name))
    .map((e) => join(userData, e.name))
    .sort();
}

/** Firefox profile databases only. No paths from profiles.ini or links out of the home. */
export async function firefoxHistories(home: string, base = '.mozilla/firefox') {
  const roots =
    base === '.mozilla/firefox'
      ? [
          base,
          '.config/mozilla/firefox',
          'snap/firefox/common/.mozilla/firefox',
          '.var/app/org.mozilla.firefox/.mozilla/firefox',
          '.var/app/org.mozilla.firefox/config/mozilla/firefox'
        ]
      : [base];
  const found: string[] = [];
  const realHome = await realpath(home).catch(() => null);
  if (!realHome) return found;
  for (const root of roots) {
    const dir = join(home, root);
    if ((await realpath(dir).catch(() => null)) !== join(realHome, root)) continue;
    const listed = await list(dir);
    if (!listed.ok) continue;
    for (const entry of listed.entries) {
      await breathe();
      if (!entry.isDirectory() || !/^[a-z0-9]{8,16}\..+/i.test(entry.name)) continue;
      const db = join(dir, entry.name, 'places.sqlite');
      if (!(await lstat(db).catch(() => null))?.isFile()) continue;
      const unsafe = await Promise.all(
        ['-wal', '-journal'].map(async (suffix) => {
          const stat = await lstat(db + suffix).catch(() => null);
          return stat && !stat.isFile();
        })
      );
      if (!unsafe.some(Boolean)) found.push(db);
      if (found.length >= 64) return found;
    }
  }
  return found.sort();
}

/** Same time conversion and visit filter for periodic reads as for the scan. */
export async function firefoxVisitSql(copy: string, since: Date, titles: boolean, limit: number) {
  const { counted } = await historyOf(copy, FIREFOX);
  return `select u.url as url, ${titles ? 'u.title' : "''"} as title, v.visit_time/1000000.0 as t
    from ${FIREFOX.from} where v.visit_time > ${FIREFOX.cutoff(since)} and ${counted}
    order by v.visit_time limit ${Math.floor(limit)}`;
}

interface PageAgg {
  site: string;
  content: string;
  /** The minutes it was visited in, across every URL with this title, each once. */
  minutes: Set<number>;
  /** Seconds on the page across its visits; only Chromium browsers keep it. */
  dwell: number;
  last: number;
  /** Active minutes per local month ('YYYY-MM') and per local hour ('00'..'23'). */
  months: Map<string, number>;
  hours: Map<string, number>;
  /** The local weeks with a visit, each by its Monday, and the first visit; 0 when none. */
  weeks: Set<Day>;
  first: number;
  youtube: boolean;
  platform?: string;
  community?: string;
  bookmark?: boolean;
  folder?: string;
  /** The address of its latest visit (or the bookmark's), as `pageAddress` keeps it. */
  url?: string;
  urlAt?: number;
}

interface SearchAgg {
  term: string;
  /** Its active minutes: the minutes it was searched in, plus any count given without times. */
  times: number;
  minutes: Set<number>;
  untimed: number;
  last: number;
  /** Minutes per local month ('YYYY-MM'), and the local weeks it was searched in, each by its Monday. */
  months: Map<string, number>;
  weeks: Set<Day>;
  /** The first time; 0 when unknown. */
  first: number;
}

/** The local week an instant falls in, named by its Monday. */
function weekOf(t: number): Day {
  const day = dayOf(t);
  return addDays(day, -((weekdayOf(day) + 6) % 7));
}

/**
 * How spread a page's or a search's visits are: the weeks with one and the first day, so the
 * reveal can tell a habit of months from one busy night. Only with visit times.
 */
function spreadFacts(weeks: Set<Day>, first: number): { weeks?: number; first?: Day } {
  return weeks.size > 0 && first > 0 ? { weeks: weeks.size, first: dayOf(first) } : {};
}

/** Everything gathered across browsers before items are built. */
interface Gathered {
  pages: Map<string, PageAgg>;
  searches: Map<string, SearchAgg>;
  hostMonths: Map<string, Map<string, number>>;
  hostHours: Map<string, Map<string, number>>;
  hours: Map<string, number>;
  profileMinutes: Map<string, number>;
}

type PageHit = Extract<PageRead, { kind: 'page' }>;

/** Platforms whose post addresses carry the poster's handle or name. */
const HANDLE_IN_PATH = new Set(['x', 'threads', 'tiktok', 'facebook', 'linkedin']);

/**
 * The address a page keeps, or null where its path names a person: a post on a platform that puts
 * the poster's handle in it, or any "@handle" piece.
 */
function keptAddress(read: PageHit, raw: string): string | null {
  if (read.platform && HANDLE_IN_PATH.has(read.platform)) return null;
  const address = pageAddress(raw);
  if (!address) return null;
  return new URL(address).pathname.split('/').some((p) => p.startsWith('@') || p.startsWith('%40'))
    ? null
    : address;
}

export type HeldPage = 'profile' | 'private' | 'untitled';

/** One history row as a chat's search_history may give it, or why it is held. */
export type HistoryRow =
  | { kind: 'page'; title: string; site: string; address: string | null; service?: string }
  | { kind: 'search'; term: string | null }
  | { kind: 'held'; why: HeldPage };

/**
 * One history row read by the scan's own rules, for a chat's search_history: a page with its
 * title, site and address (`keptAddress`: no key or code, no handle in a social post's path), a
 * search with its term and never its address, and for a profile, a message, mail or meeting site,
 * the reason is returned to count the row.
 */
export function historyRow(rawUrl: string, rawTitle: string): HistoryRow {
  const read = readPage(rawUrl, rawTitle);
  if (read.kind === 'search') return { kind: 'search', term: read.term };
  if (read.kind === 'profile') return { kind: 'held', why: 'profile' };
  if (read.kind === 'skip') return { kind: 'held', why: read.why ?? 'untitled' };
  const service = read.platform && AI_BY_ID.get(read.platform);
  return {
    kind: 'page',
    title: read.content,
    site: read.site,
    address: keptAddress(read, rawUrl),
    ...(service ? { service } : {})
  };
}

interface PageVisits {
  dwell: number;
  last: number;
  /** Each visit's time in milliseconds. */
  times: number[];
}

// Different AI conversations often share a title. Keep a separate hit for each clean address.
function pageKey(page: Pick<PageHit, 'platform' | 'content'>, address?: string | null) {
  const title = page.content.toLowerCase();
  return address && page.platform && AI_BY_ID.has(page.platform) ? title + '\n' + address : title;
}

function addPage(
  g: Gathered,
  read: PageHit,
  { dwell, last, times }: PageVisits,
  address?: string | null
): PageAgg {
  const key = `${read.site}\n${pageKey(read, address)}`;
  const p = g.pages.get(key) ?? {
    site: read.site,
    content: read.content,
    minutes: new Set<number>(),
    dwell: 0,
    last: 0,
    months: new Map<string, number>(),
    hours: new Map<string, number>(),
    weeks: new Set<Day>(),
    first: 0,
    youtube: false,
    platform: read.platform,
    community: read.community
  };
  p.dwell += dwell;
  p.last = Math.max(p.last, last);
  // The page's address is the one it was last seen at.
  if (address && (p.url === undefined || last >= (p.urlAt ?? 0))) {
    p.url = address;
    p.urlAt = last;
  }
  p.youtube ||= read.youtube;
  for (const t of times) {
    // Each minute once, across every URL with this title: 46 moves of one game in 3 minutes are 3.
    const minute = Math.floor(t / 60_000);
    if (p.minutes.has(minute)) continue;
    p.minutes.add(minute);
    const month = monthOf(t);
    const hour = pad(new Date(t).getHours());
    p.months.set(month, (p.months.get(month) ?? 0) + 1);
    p.hours.set(hour, (p.hours.get(hour) ?? 0) + 1);
    if (t > 0) {
      p.weeks.add(weekOf(t));
      p.first = p.first ? Math.min(p.first, t) : t;
    }
  }
  g.pages.set(key, p);
  return p;
}

/** Whole minutes on the page across its visits; 0 outside Chromium browsers. */
const dwellMinutes = (p: PageAgg) => Math.floor(p.dwell / 60);

/**
 * A page's active minutes: the minutes it was visited in, or the minutes the browser timed on it
 * where that is more. Never both added, which would count one minute twice.
 */
const pageReads = (p: PageAgg) => Math.max(p.minutes.size, dwellMinutes(p));

function addSearch(g: Gathered, term: string, times: number, last: number, stamps: number[] = []) {
  const s = g.searches.get(term) ?? {
    term,
    times: 0,
    minutes: new Set<number>(),
    untimed: 0,
    last: 0,
    months: new Map<string, number>(),
    weeks: new Set<Day>(),
    first: 0
  };
  s.last = Math.max(s.last, last);
  if (!stamps.some((t) => t > 0)) s.untimed += times;
  for (const t of stamps) {
    if (!(t > 0)) continue;
    const minute = Math.floor(t / 60_000);
    if (s.minutes.has(minute)) continue;
    s.minutes.add(minute);
    s.months.set(monthOf(t), (s.months.get(monthOf(t)) ?? 0) + 1);
    s.weeks.add(weekOf(t));
    s.first = s.first ? Math.min(s.first, t) : t;
  }
  s.times = s.minutes.size + s.untimed;
  g.searches.set(term, s);
}

/** A row's comma-separated visit times, in milliseconds. */
const visitTimes = (raw: string | undefined, toMs: (t: number) => number) =>
  (raw ?? '')
    .split(',')
    .filter(Boolean)
    .map((t) => toMs(Number(t)));

/**
 * Reads page rows (and, for Chromium, keyword search rows) into `g`. Called only with the
 * Searches and pages switch on, so it keeps searches as well as pages. Thousands of rows take
 * tens of milliseconds, so it gives the thread back as it goes.
 */
async function gatherPages(
  g: Gathered,
  pageRows: string,
  keywordRows: string | null,
  toMs: (t: number) => number
) {
  const keywordIds = new Set<string>();
  for (const line of (keywordRows ?? '').split('\n')) {
    await breathe();
    const [id, rawTerm, rawTimes, rawLast, rawStamps] = line.split('\t');
    if (!id) continue;
    keywordIds.add(id);
    const term = rawTerm ? normalizeTerm(rawTerm) : null;
    if (term)
      addSearch(g, term, Number(rawTimes) || 1, toMs(Number(rawLast)), visitTimes(rawStamps, toMs));
  }
  for (const line of pageRows.split('\n')) {
    await breathe();
    const cols = line.split('\t');
    if (cols.length < 6) continue;
    const [id, url, title, rawMinutes, rawLast, rawDwell, rawTimes] = cols;
    // Web AI sessions can also appear in the browser's keyword table.
    const read = readPage(url, title);
    if (
      keywordIds.has(id) &&
      !(read.kind === 'page' && read.platform && AI_BY_ID.has(read.platform))
    )
      continue;
    const minutes = Number(rawMinutes) || 0;
    const last = toMs(Number(rawLast));
    if (read.kind === 'search') {
      if (read.term) addSearch(g, read.term, minutes, last, visitTimes(rawTimes, toMs));
    } else if (read.kind === 'profile') {
      g.profileMinutes.set(read.platform, (g.profileMinutes.get(read.platform) ?? 0) + minutes);
    } else if (read.kind === 'page') {
      const times = visitTimes(rawTimes, toMs);
      addPage(g, read, { dwell: Number(rawDwell) || 0, last, times }, keptAddress(read, url));
    }
  }
}

interface BookmarkNode {
  type?: string;
  name?: string;
  url?: string;
  date_added?: string;
  children?: BookmarkNode[];
}

/**
 * Chromium bookmarks: a JSON file beside History that needs no copy and no prompt. A bookmark
 * added after `until` (the scan's `now`) is left out, like a visit after it.
 */
async function gatherBookmarks(g: Gathered, profileDir: string, until: Date): Promise<number> {
  const path = join(profileDir, 'Bookmarks');
  const st = await statOrNull(path);
  if (!st || !st.isFile() || st.size > BOOKMARKS_MAX_BYTES) return 0;
  let doc: { roots?: Record<string, BookmarkNode> };
  try {
    doc = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return 0;
  }
  let n = 0;
  const walk = (node: BookmarkNode, folder: string | undefined, depth: number) => {
    if (depth > 20) return;
    if (node.type === 'url' && node.url) {
      const read = readPage(node.url, node.name ?? '');
      if (read.kind !== 'page') return;
      const added = Number(node.date_added);
      const addedMs = Number.isFinite(added) && added > 0 ? chromiumMs(added) : 0;
      if (addedMs > until.getTime()) return;
      const p = addPage(
        g,
        read,
        { dwell: 0, last: addedMs, times: [] },
        keptAddress(read, node.url)
      );
      p.bookmark = true;
      if (folder && !p.folder) p.folder = folder.slice(0, 60);
      n++;
      return;
    }
    // A root is "Bookmarks bar" or "Other bookmarks": not one of the user's own folders.
    const here = depth === 0 ? undefined : node.name?.trim() || folder;
    for (const child of node.children ?? []) walk(child, here, depth + 1);
  };
  for (const root of Object.values(doc.roots ?? {})) {
    if (root && typeof root === 'object') walk(root, undefined, 0);
  }
  return n;
}

const chromiumMs = (t: number) => Math.round(t / 1000 - CHROMIUM_EPOCH_OFFSET * 1000);
const safariMs = (t: number) => Math.round((t + SAFARI_EPOCH_OFFSET) * 1000);

const pad = (n: number) => String(n).padStart(2, '0');
const HOUR_KEYS = Array.from({ length: 24 }, (_, h) => pad(h));

/** h00..h23, every hour present, from '00'..'23' counts. */
function hourFacts(hours: Map<string, number>): Record<string, number> {
  return Object.fromEntries(HOUR_KEYS.map((h) => [`h${h}`, hours.get(h) ?? 0]));
}

/**
 * `prefix` and bucket keys (m2026-06, h09), in order, only the buckets that hold visits. A page's
 * hours are sparse, unlike `hourFacts`, since up to `PAGE_CAP` pages each carry them.
 */
function bucketFacts(
  prefix: 'm' | 'h',
  buckets: Map<string, number> | undefined
): Record<string, number> {
  if (!buckets) return {};
  return Object.fromEntries(
    [...buckets.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, c]) => [prefix + k, c])
  );
}

function peakHour(hours: Map<string, number>): string {
  let best = '00';
  let most = -1;
  for (const h of HOUR_KEYS) {
    const c = hours.get(h) ?? 0;
    if (c > most) [best, most] = [h, c];
  }
  return best;
}

function shortHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function shorten(text: string, max = 100): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd() + '…';
}

function sumBuckets(from: Map<string, Map<string, number>>, keep: (host: string) => boolean) {
  const out = new Map<string, number>();
  for (const [host, m] of from) {
    if (!keep(host)) continue;
    for (const [k, c] of m) out.set(k, (out.get(k) ?? 0) + c);
  }
  return out;
}

export const browserScanner: Scanner = {
  kind: 'browser',
  label: 'Sites you visit',
  reads:
    os === 'linux'
      ? 'The sites you visit, active minutes and Chromium bookmarks. With Searches and pages on, your searches, page titles and addresses. Firefox visits that could be synced are left out.'
      : 'The sites you visit and how many minutes you spend on them, and your bookmarks. With Searches and pages on, the titles of pages you opened in the last 180 days and your searches. With them, the address of each page, including query values. Never the names of people whose profiles you looked at.' +
        (os === 'darwin' ? ' Safari needs Full Disk Access.' : ''),
  async run(ctx: ScanContext): Promise<RawItem[]> {
    const window30: ScanWindow = {
      since: new Date(ctx.now.getTime() - 30 * 86_400_000),
      until: ctx.now
    };
    const windowDeep: ScanWindow = {
      since: new Date(ctx.now.getTime() - DEEP_DAYS * 86_400_000),
      until: ctx.now
    };
    const sites = new Map<string, { minutes: number; browsers: Set<string> }>();
    const items: RawItem[] = [];
    const g: Gathered = {
      pages: new Map(),
      searches: new Map(),
      hostMonths: new Map(),
      hostHours: new Map(),
      hours: new Map(),
      profileMinutes: new Map()
    };

    /**
     * Reads one copied database as `part`: its active minutes in 30 days, or null when even the
     * site counts failed. Hours are counts; titles are contents (page titles and searches), read
     * only behind a switch. A copy without its WAL, or a query asked for that fails, names `part`
     * as missed, once.
     */
    const readDb = async (
      copy: { path: string; whole: boolean },
      part: string,
      dialect: Dialect,
      counts: Map<string, number>,
      reads: { hours: boolean; titles: boolean }
    ): Promise<number | null> => {
      const db = copy.path;
      const toMs =
        dialect === CHROMIUM
          ? chromiumMs
          : dialect === FIREFOX
            ? (t: number) => Math.floor(t / 1000)
            : safariMs;
      const history = await historyOf(db, dialect);
      const asked = (on: boolean, sql: () => string) => (on ? query(db, sql()) : null);
      const [top, total, months, hostHours, hours, pages, keywords] = await Promise.all([
        query(db, domainSql(history, window30)),
        query(db, totalSql(history, window30)),
        query(db, monthSql(history, windowDeep)),
        asked(reads.hours, () => hostHourSql(history, windowDeep)),
        asked(reads.hours, () => hourSql(history, ctx.now)),
        asked(reads.titles, () => pageSql(history, windowDeep)),
        asked(reads.titles && history.searches, () => keywordSql(history, windowDeep))
      ]);
      const failed =
        !copy.whole ||
        top === null ||
        total === null ||
        months === null ||
        (reads.hours && (hostHours === null || hours === null)) ||
        (reads.titles && pages === null) ||
        (reads.titles && history.searches && keywords === null);
      if (failed) ctx.missed(part, 'unreadable');
      if (top === null) return null;
      parseHostCounts(top, counts);
      if (months) parseHostBuckets(months, g.hostMonths);
      if (hostHours) parseHostBuckets(hostHours, g.hostHours);
      for (const line of (hours ?? '').split('\n')) {
        const [h, c] = line.split('\t');
        if (/^\d\d$/.test(h ?? '')) g.hours.set(h, (g.hours.get(h) ?? 0) + (Number(c) || 0));
      }
      if (pages !== null) await gatherPages(g, pages, keywords, toMs);
      return Number(total?.trim()) || 0;
    };

    const dir = await mkdtemp(join(tmpdir(), 'uuli-history-'));
    try {
      let n = 0;
      for (const b of BROWSERS) {
        const counts = new Map<string, number>();
        let profiles = 0;
        // Summed across profiles: a minute spent in two profiles at once counts twice, which is rare.
        let minutes = 0;
        if (b.chromium) {
          for (const userData of await chromiumRoots(ctx.home, b.chromium)) {
            const listed = await list(userData);
            const why = listed.ok ? null : missedWhy(listed.reason);
            if (why) ctx.missed(b.label, why);
            const named = await profileNames(userData);
            for (const profile of await safeProfiles(profilesIn(listed, userData))) {
              const history = join(profile, 'History');
              const part = `${b.label} (${basename(profile)})`;
              let mine = 0;
              if (await exists(history)) {
                const copy = await copyDb(history, dir, `h${n++}.db`);
                const reads = { hours: true, titles: ctx.deep.searches };
                if (copy.path === null) ctx.missed(part, copy.denied ? 'denied' : 'unreadable');
                else {
                  const read = await readDb(copy, part, CHROMIUM, counts, reads);
                  if (read !== null) {
                    profiles++;
                    mine = read;
                    minutes += read;
                  }
                }
              }
              await gatherBookmarks(g, profile, ctx.now);
              // A profile the person named, or signed in to an account ("Work" in Edge, signed in as
              // someone@acme.com), says which part of their life it is for.
              const p = named.get(basename(profile));
              if (p) {
                const prefix =
                  userData === join(ctx.home, b.chromium)
                    ? ''
                    : userData.slice(ctx.home.length + 1) + '/';
                items.push(profileItem(b, prefix + basename(profile), p, mine));
              }
            }
          }
        } else if (b.firefox) {
          for (const db of await firefoxHistories(ctx.home, b.firefox)) {
            const copy = await copyDb(db, dir, `h${n++}.db`);
            if (copy.path === null) {
              ctx.missed(b.label, copy.denied ? 'denied' : 'unreadable');
              continue;
            }
            const value = await readDb(copy, b.label, FIREFOX, counts, {
              hours: true,
              titles: ctx.deep.searches
            });
            if (value !== null) {
              profiles++;
              minutes += value;
            }
          }
        } else if (b.safari) {
          const db = join(ctx.home, b.safari);
          if (!(await exists(db))) continue;
          const copy = await copyDb(db, dir, `h${n++}.db`);
          // Safari refuses a copy without Full Disk Access: its visits are a gap, as the
          // watcher's pages reader names them.
          if (copy.path === null) {
            ctx.missed(b.label, copy.denied ? 'denied' : 'unreadable');
            continue;
          }
          // Safari's hours are read only once the user granted Full Disk Access, and its titles
          // and searches only with Searches and pages on as well.
          const reads = {
            hours: ctx.deep.fullDisk,
            titles: ctx.deep.searches && ctx.deep.fullDisk
          };
          const read = await readDb(copy, b.label, SAFARI, counts, reads);
          if (read === null) continue;
          profiles = 1;
          minutes = read;
        }
        if (profiles === 0) continue;
        items.push({
          source: 'browser',
          kind: 'browser',
          key: b.id,
          label: b.label,
          text: `${b.label}: ${fmt(minutes)} active minutes in the last 30 days.`,
          weight: minutes,
          facts: { minutes30d: minutes, profiles },
          tokens: [b.id]
        });
        for (const [host, c] of counts) {
          const d = sites.get(host) ?? { minutes: 0, browsers: new Set<string>() };
          d.minutes += c;
          d.browsers.add(b.label);
          sites.set(host, d);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    // Domains: the 30-day top sites across every browser, each with its active minutes per month
    // over 180 days. Ties keep the host order, so a scan gives the same list each time.
    const top = [...sites.entries()]
      .sort((a, b) => b[1].minutes - a[1].minutes || (a[0] < b[0] ? -1 : 1))
      .slice(0, TOP);
    for (const [host, d] of top) {
      const name = registrableName(host);
      items.push({
        source: 'browser',
        kind: 'domain',
        key: host,
        label: host,
        text: `On ${host} for ${fmt(d.minutes)} active ${d.minutes === 1 ? 'minute' : 'minutes'} in the last 30 days.`,
        weight: d.minutes,
        facts: {
          minutes30d: d.minutes,
          browsers: [...d.browsers].join(', '),
          ...bucketFacts('m', g.hostMonths.get(host))
        },
        tokens: name && /[a-z]/.test(name) ? [name] : []
      });
    }

    // Pages: heaviest first, capped. The body is what topic finding embeds.
    if (g.pages.size > PAGE_CAP) ctx.missed('Page titles', 'cap');
    const pages = [...g.pages.values()]
      .sort(
        (a, b) => pageReads(b) - pageReads(a) || b.last - a.last || (a.content < b.content ? -1 : 1)
      )
      .slice(0, PAGE_CAP);
    for (const p of pages) {
      await breathe();
      const name = registrableName(p.site);
      const platform = p.platform ? PLATFORM_BY_ID.get(p.platform) : undefined;
      // A single-brand platform says its own name; a group (news, recipes, travel) says the site.
      const siteWord = platform && !CATEGORY_PLATFORMS.has(platform.id) ? platform.label : name;
      const where = [p.community, siteWord, p.folder].filter(Boolean).join(', ');
      // Topics read a page's months and hours, so they count every active minute, not only the last.
      const facts: NonNullable<RawItem['facts']> = {
        site: p.site,
        minutes: p.minutes.size,
        youtube: p.youtube,
        ...spreadFacts(p.weeks, p.first),
        ...bucketFacts('m', p.months),
        ...bucketFacts('h', p.hours)
      };
      if (p.platform) facts.platform = p.platform;
      if (p.community) facts.community = p.community;
      if (p.bookmark) facts.bookmark = true;
      if (p.url) facts.url = p.url;
      if (p.folder) facts.folder = p.folder;
      const minutes = dwellMinutes(p);
      if (minutes > 0) facts.dwellMinutes = minutes;
      const tokens = new Set<string>();
      if (name && /[a-z]/.test(name)) tokens.add(name);
      if (p.platform && AI_BY_ID.has(p.platform)) tokens.add(p.platform);
      if (p.community) tokens.add(p.community.slice(2));
      // Folder words go in tokens so the guardrails see them too.
      if (p.folder) for (const t of tokensFromName(p.folder)) tokens.add(t);
      const n = p.minutes.size;
      const visited = `open in ${n === 1 ? 'one minute' : `${fmt(n)} different minutes`} in ${DEEP_DAYS} days`;
      items.push({
        source: 'browser',
        kind: 'page',
        key: `${p.site}:${shortHash(pageKey(p, p.url))}`,
        label: shorten(p.content),
        text: p.bookmark
          ? `A page on ${p.site} you bookmarked${p.folder ? ` in the folder "${p.folder}"` : ''}${n ? `, ${visited}` : ''}.`
          : `A page on ${p.site}, ${visited}.`,
        // A bookmark never visited still weighs 1.
        weight: pageReads(p) || 1,
        at: p.last > 0 ? new Date(p.last).toISOString() : undefined,
        facts,
        tokens: [...tokens],
        body: `${p.content} (${where})`
      });
    }

    // Searches: gatherPages runs only with Searches and pages on.
    if (g.searches.size > SEARCH_CAP) ctx.missed('Searches', 'cap');
    const searches = [...g.searches.values()]
      .sort((a, b) => b.times - a.times || b.last - a.last || (a.term < b.term ? -1 : 1))
      .slice(0, SEARCH_CAP);
    for (const s of searches) {
      items.push({
        source: 'browser',
        kind: 'search',
        key: shortHash(s.term),
        label: shorten(s.term),
        text: `A search you made ${s.times === 1 ? 'once' : `${fmt(s.times)} times`} in ${DEEP_DAYS} days.`,
        weight: s.times,
        at: s.last > 0 ? new Date(s.last).toISOString() : undefined,
        facts: { times: s.times, ...spreadFacts(s.weeks, s.first), ...bucketFacts('m', s.months) },
        body: s.term
      });
    }

    // Platforms: how much and when someone scrolls, watches, reads and shops.
    for (const p of PLATFORMS) {
      const mine = (host: string) => platformOf(host)?.id === p.id;
      const months = sumBuckets(g.hostMonths, mine);
      const hours = sumBuckets(g.hostHours, mine);
      const total = [...months.values()].reduce((s, c) => s + c, 0);
      if (total === 0) continue;
      const facts: NonNullable<RawItem['facts']> = { minutes: total, ...bucketFacts('m', months) };
      if (hours.size > 0) Object.assign(facts, hourFacts(hours));
      if (p.profiles) facts.profileMinutes = g.profileMinutes.get(p.id) ?? 0;
      items.push({
        source: 'browser',
        kind: 'platform',
        key: p.id,
        label: p.label,
        text:
          `${p.label}: ${fmt(total)} active minutes in the last ${DEEP_DAYS} days` +
          (hours.size > 0 ? `, most often around ${peakHour(hours)}:00.` : '.'),
        weight: total,
        facts,
        tokens: [p.id]
      });
    }

    // Rhythm: when this person browses, in active minutes across the whole history.
    const hourTotal = [...g.hours.values()].reduce((s, c) => s + c, 0);
    if (hourTotal > 0) {
      items.push({
        source: 'browser',
        kind: 'rhythm',
        key: 'browser-hours',
        label: 'Browsing hours',
        text: `Your ${fmt(hourTotal)} active minutes of browsing peak at ${peakHour(g.hours)}:00.`,
        weight: hourTotal,
        facts: hourFacts(g.hours)
      });
    }
    return items;
  },
  summarize(items) {
    const browsers = items.filter((i) => i.kind === 'browser').length;
    const pages = items.filter((i) => i.kind === 'page').length;
    const searches = items.filter((i) => i.kind === 'search').length;
    const from = `from ${fmt(browsers)} ${browsers === 1 ? 'browser' : 'browsers'}`;
    if (pages === 0 && searches === 0) {
      const domains = items.filter((i) => i.kind === 'domain').length;
      return `Read ${fmt(domains)} top sites ${from}`;
    }
    const searchPart = searches > 0 ? ` and ${fmt(searches)} searches` : '';
    return `Read ${fmt(pages)} page titles${searchPart} ${from}`;
  }
};
