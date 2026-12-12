// Creative tools: how the user actually uses Photoshop, Premiere, Resolve,
// Blender and the rest. For each one installed: Spotlight's open count, the
// recent projects the app lists in its own preference files (names only),
// and how much work in its formats changed per month over a year. The file
// counts come from one Spotlight query per format plus each file's date; the
// names Spotlight returns are counted and dropped, never kept. Never opens an
// app, never reads a document.
import { readFile, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { dayOf, monthOf, type RawItem } from '@uuli/contract';
import { userFolder } from '@uuli/platform';
import { mapLimit, run } from '../util/exec.ts';
import { DAY_MS, exists, fmt, list } from '../util/fs.ts';
import { readPlist } from '../util/plist.ts';
import { queryCopy } from '../util/sqlite.ts';
import { tokensFromName } from '../tokens.ts';
import type { ScanContext } from '../types.ts';
import { nameFromUri } from './recents.ts';

/** A file format a creative app saves its work in. */
export interface CreativeFormat {
  id: string;
  /** Plural, for a sentence: "Photoshop files". */
  label: string;
  exts: string[];
}

export const FORMATS: CreativeFormat[] = [
  { id: 'photoshop', label: 'Photoshop files', exts: ['psd', 'psb'] },
  { id: 'illustrator', label: 'Illustrator files', exts: ['ai'] },
  { id: 'indesign', label: 'InDesign files', exts: ['indd'] },
  { id: 'premiere', label: 'Premiere Pro projects', exts: ['prproj'] },
  { id: 'after-effects', label: 'After Effects projects', exts: ['aep'] },
  { id: 'audition', label: 'Audition sessions', exts: ['sesx'] },
  { id: 'resolve', label: 'DaVinci Resolve project files', exts: ['drp'] },
  { id: 'final-cut', label: 'Final Cut Pro libraries', exts: ['fcpbundle'] },
  { id: 'logic', label: 'Logic Pro projects', exts: ['logicx'] },
  { id: 'garageband', label: 'GarageBand projects', exts: ['band'] },
  { id: 'ableton', label: 'Ableton Live sets', exts: ['als'] },
  { id: 'figma', label: 'Figma files', exts: ['fig'] },
  { id: 'sketch', label: 'Sketch files', exts: ['sketch'] },
  { id: 'affinity', label: 'Affinity files', exts: ['afphoto', 'afdesign', 'afpub'] },
  { id: 'pixelmator', label: 'Pixelmator Pro files', exts: ['pxd'] },
  { id: 'blender', label: 'Blender files', exts: ['blend'] },
  { id: 'cinema4d', label: 'Cinema 4D files', exts: ['c4d'] },
  { id: 'print-3d', label: '3D print files', exts: ['3mf', 'stl'] },
  { id: 'cad', label: 'CAD files', exts: ['step', 'stp', 'f3d', 'f3z'] },
  { id: 'lightroom', label: 'Lightroom catalogs', exts: ['lrcat'] },
  { id: 'video', label: 'video files', exts: ['mov', 'mp4'] },
  { id: 'audio', label: 'audio recordings', exts: ['wav', 'aif', 'aiff'] }
];

/** One recent item an app lists: its name, and when it was opened if the app says. */
export interface Recent {
  name: string;
  at?: string;
}

/** A creative app: how to spot it among installed apps, its formats, and its own recent list. */
export interface CreativeApp {
  id: string;
  label: string;
  /** Matches the installed app's name; several versions (2026, 2027) count as one app. */
  app: RegExp;
  formats: string[];
  recents?: (ctx: ScanContext) => Promise<Recent[]>;
}

const PREFS = ['Library', 'Preferences'];
const SUPPORT = ['Library', 'Application Support'];

/** Folders directly in `dir` whose names match, as full paths. */
async function matching(dir: string, re: RegExp): Promise<string[]> {
  const r = await list(dir);
  return r.ok ? r.entries.filter((e) => re.test(e.name)).map((e) => join(dir, e.name)) : [];
}

/**
 * Photoshop's recent files from `MachinePrefs.psp`: a descriptor whose `MRUP`
 * list holds the paths and `MRUD` the time each was opened, in seconds.
 */
export function photoshopMru(b: Buffer): Recent[] {
  const listAt = (key: string): number => {
    const i = b.indexOf(Buffer.from(`${key}VlLs`, 'latin1'));
    return i < 0 ? -1 : i + 8;
  };
  const out: Recent[] = [];
  try {
    let p = listAt('MRUP');
    if (p < 0) return [];
    const count = b.readUInt32BE(p);
    p += 4;
    const paths: string[] = [];
    for (let k = 0; k < count && p + 8 <= b.length; k++) {
      if (b.toString('latin1', p, p + 4) !== 'TEXT') break;
      const chars = b.readUInt32BE(p + 4);
      p += 8;
      // UTF-16 big-endian; swap a copy to read it.
      const text = Buffer.from(b.subarray(p, p + chars * 2))
        .swap16()
        .toString('utf16le')
        .replace(/\0+$/, '');
      p += chars * 2;
      paths.push(text);
    }
    const dates: number[] = [];
    let d = listAt('MRUD');
    if (d >= 0) {
      const n = b.readUInt32BE(d);
      d += 4;
      for (let k = 0; k < n && d + 8 <= b.length; k++) {
        if (b.toString('latin1', d, d + 4) !== 'long') break;
        dates.push(b.readUInt32BE(d + 4));
        d += 8;
      }
    }
    paths.forEach((path, k) => {
      const name = path ? nameFromUri(path) : null;
      if (!name) return;
      const secs = dates[k];
      out.push({ name, at: secs > 1e9 ? new Date(secs * 1000).toISOString() : undefined });
    });
  } catch {
    // A truncated or newer layout gives what was read so far.
  }
  return out;
}

async function photoshopRecents(ctx: ScanContext): Promise<Recent[]> {
  const out: Recent[] = [];
  for (const dir of await matching(join(ctx.home, ...PREFS), /^Adobe Photoshop .* Settings$/)) {
    const b = await readFile(join(dir, 'MachinePrefs.psp')).catch(() => null);
    if (b) out.push(...photoshopMru(b));
  }
  return out;
}

/** Illustrator keeps its recent files, with thumbnails, in a small SQLite file; we read the names only. */
async function illustratorRecents(ctx: ScanContext): Promise<Recent[]> {
  const out: Recent[] = [];
  for (const dir of await matching(join(ctx.home, ...PREFS), /^Adobe Illustrator .* Settings$/)) {
    for (const locale of await matching(dir, /^[a-z]{2}_[A-Z]{2}$/)) {
      const db = join(locale, 'RecentDataCache.log');
      if (!(await exists(db))) continue;
      const r = await queryCopy(db, 'select PROP_NAME as name from RecentThumbnailDataGroup;');
      if (r.ok)
        for (const row of r.value ?? []) {
          const name = typeof row.name === 'string' ? nameFromUri(row.name) : null;
          if (name) out.push({ name });
        }
    }
  }
  return out;
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Premiere Pro's recent projects and when each was opened, from its prefs XML. */
export function premiereMru(xml: string): Recent[] {
  const paths = new Map<number, string>();
  const dates = new Map<number, string>();
  for (const m of xml.matchAll(/<BE\.Prefs\.MRU\.Document\.(Date\.)?(\d+)>([^<]*)</g)) {
    const i = Number(m[2]);
    if (m[1]) dates.set(i, m[3].trim());
    else paths.set(i, decodeXml(m[3].trim()));
  }
  const out: Recent[] = [];
  for (const [i, path] of [...paths].sort((a, b) => a[0] - b[0])) {
    const name = path ? nameFromUri(path) : null;
    if (!name) continue;
    const at = new Date(dates.get(i) ?? '');
    out.push({ name, at: Number.isNaN(at.getTime()) ? undefined : at.toISOString() });
  }
  return out;
}

/** True when `path` sits in a folder the user picked (Documents is guarded by macOS otherwise). */
export function inPicked(path: string, folders: string[]): boolean {
  return folders.some((f) => path === f || path.startsWith(f + sep));
}

async function premiereRecents(ctx: ScanContext): Promise<Recent[]> {
  const root = join(await userFolder('documents', { home: ctx.home }), 'Adobe', 'Premiere Pro');
  if (!inPicked(root, ctx.folders)) {
    ctx.log('Premiere Pro recents skipped (Documents not picked)');
    return [];
  }
  const out: Recent[] = [];
  for (const version of await matching(root, /^\d+\.\d+$/)) {
    for (const profile of await matching(version, /^Profile-/)) {
      const xml = await readFile(join(profile, 'Adobe Premiere Pro Prefs'), 'utf8').catch(() => '');
      if (xml) out.push(...premiereMru(xml));
    }
  }
  return out;
}

/** After Effects lists recent projects in its prefs text as "MRU Project Path ID # n, File Path". */
export function afterEffectsMru(text: string): Recent[] {
  const out: Recent[] = [];
  for (const m of text.matchAll(/"MRU Project Path ID # \d+, File Path"\s*=\s*"([^"]+)"/g)) {
    const name = nameFromUri(m[1]);
    if (name) out.push({ name });
  }
  return out;
}

async function afterEffectsRecents(ctx: ScanContext): Promise<Recent[]> {
  const out: Recent[] = [];
  const root = join(ctx.home, ...PREFS, 'Adobe', 'After Effects');
  for (const version of await matching(root, /^\d/)) {
    for (const f of await matching(version, /Prefs.*\.txt$/)) {
      const text = await readFile(f, 'utf8').catch(() => '');
      if (text) out.push(...afterEffectsMru(text));
    }
  }
  return out;
}

/** Audition's recent files: the Path of each RecentFile in its OpenRecent section. */
export function auditionMru(xml: string): Recent[] {
  const start = xml.indexOf('<Section label="OpenRecent">');
  if (start < 0) return [];
  const section = xml.slice(start);
  const out: Recent[] = [];
  for (const m of section.matchAll(
    /<Section label="RecentFile\d+">[\s\S]*?<KeyVal Key="Path"[^>]*>([^<]*)<\/KeyVal>/g
  )) {
    const name = nameFromUri(decodeXml(m[1].trim()));
    if (name) out.push({ name });
  }
  return out;
}

async function auditionRecents(ctx: ScanContext): Promise<Recent[]> {
  const out: Recent[] = [];
  for (const v of await matching(join(ctx.home, ...PREFS, 'Adobe', 'Audition'), /^\d/)) {
    const xml = await readFile(join(v, 'NonExportableSettings.xml'), 'utf8').catch(() => '');
    if (xml) out.push(...auditionMru(xml));
  }
  return out;
}

/** Lightroom Classic's recent catalogs, quoted inside one string preference. */
export function lightroomCatalogs(value: string): Recent[] {
  return [...value.matchAll(/"([^"]+\.lrcat)"/g)]
    .map((m) => nameFromUri(m[1]))
    .filter((n): n is string => !!n)
    .map((name) => ({ name }));
}

async function lightroomClassicRecents(ctx: ScanContext): Promise<Recent[]> {
  const out: Recent[] = [];
  for (const f of await matching(
    join(ctx.home, ...PREFS),
    /^com\.adobe\.LightroomClassicCC\d*\.plist$/
  )) {
    const plist = await readPlist(f);
    const v =
      plist && typeof plist === 'object' && !Array.isArray(plist) && !Buffer.isBuffer(plist)
        ? (plist as Record<string, unknown>).recentLibraries20
        : null;
    if (typeof v === 'string') out.push(...lightroomCatalogs(v));
  }
  return out;
}

/** Blender's `recent-files.txt`: one path per line, newest first. */
export function blenderRecentFiles(text: string): Recent[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => nameFromUri(l))
    .filter((n): n is string => !!n)
    .map((name) => ({ name }));
}

async function blenderRecents(ctx: ScanContext): Promise<Recent[]> {
  const out: Recent[] = [];
  for (const v of await matching(join(ctx.home, ...SUPPORT, 'Blender'), /^\d/)) {
    const text = await readFile(join(v, 'config', 'recent-files.txt'), 'utf8').catch(() => '');
    if (text) out.push(...blenderRecentFiles(text));
  }
  return out;
}

/** Ableton's binary Preferences.cfg keeps recent sets as UTF-16 paths ending in .als. */
export function abletonSets(b: Buffer): Recent[] {
  const names = new Set<string>();
  // The strings may start on an odd byte, so read both alignments.
  for (const text of [b.toString('utf16le'), b.subarray(1).toString('utf16le')])
    for (const m of text.matchAll(/\/[^\u0000-\u001f]*?\.als\b/g)) {
      const name = nameFromUri(m[0]);
      if (name) names.add(name);
    }
  return [...names].map((name) => ({ name }));
}

async function abletonRecents(ctx: ScanContext): Promise<Recent[]> {
  const out: Recent[] = [];
  for (const v of await matching(join(ctx.home, ...PREFS, 'Ableton'), /^Live /)) {
    const b = await readFile(join(v, 'Preferences.cfg')).catch(() => null);
    if (b) out.push(...abletonSets(b));
  }
  return out;
}

/** Figma desktop's settings.json: titles of the file tabs it remembers, by their figma.com links. */
export function figmaTabs(json: string): Recent[] {
  let root: unknown;
  try {
    root = JSON.parse(json);
  } catch {
    return [];
  }
  const names = new Set<string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 8 || typeof v !== 'object' || v === null) return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    if (
      typeof o.title === 'string' &&
      typeof o.url === 'string' &&
      /figma\.com\/(file|design|board|proto|slides)\//.test(o.url)
    ) {
      const title = o.title.replace(/\s+[–-]\s+Figma$/, '').trim();
      if (title) names.add(title);
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(root, 0);
  return [...names].map((name) => ({ name }));
}

async function figmaRecents(ctx: ScanContext): Promise<Recent[]> {
  const json = await readFile(join(ctx.home, ...SUPPORT, 'Figma', 'settings.json'), 'utf8').catch(
    () => ''
  );
  return json ? figmaTabs(json) : [];
}

/**
 * The creative apps Uuli knows. Apps with no `recents` reader still count:
 * Resolve and Bambu Studio list theirs through `recents.ts`, and Logic, Final
 * Cut, GarageBand, Sketch, Pixelmator and Affinity through the system's
 * recent-documents lists with Full Disk Access; both arrive as apps items.
 */
export const CREATIVE_APPS: CreativeApp[] = [
  {
    id: 'photoshop',
    label: 'Photoshop',
    app: /^Adobe Photoshop\b/,
    formats: ['photoshop'],
    recents: photoshopRecents
  },
  {
    id: 'illustrator',
    label: 'Illustrator',
    app: /^Adobe Illustrator\b/,
    formats: ['illustrator'],
    recents: illustratorRecents
  },
  { id: 'indesign', label: 'InDesign', app: /^Adobe InDesign\b/, formats: ['indesign'] },
  {
    id: 'premiere',
    label: 'Premiere Pro',
    app: /^Adobe Premiere Pro\b/,
    formats: ['premiere', 'video'],
    recents: premiereRecents
  },
  {
    id: 'after-effects',
    label: 'After Effects',
    app: /^Adobe After Effects\b/,
    formats: ['after-effects'],
    recents: afterEffectsRecents
  },
  {
    id: 'audition',
    label: 'Audition',
    app: /^Adobe Audition\b/,
    formats: ['audition', 'audio'],
    recents: auditionRecents
  },
  {
    id: 'lightroom-classic',
    label: 'Lightroom Classic',
    app: /^Adobe Lightroom Classic\b/,
    formats: ['lightroom'],
    recents: lightroomClassicRecents
  },
  { id: 'lightroom', label: 'Lightroom', app: /^Adobe Lightroom( CC)?$/, formats: [] },
  {
    id: 'media-encoder',
    label: 'Media Encoder',
    app: /^Adobe Media Encoder\b/,
    formats: ['video']
  },
  {
    id: 'resolve',
    label: 'DaVinci Resolve',
    app: /^DaVinci Resolve$/,
    formats: ['resolve', 'video']
  },
  {
    id: 'final-cut',
    label: 'Final Cut Pro',
    app: /^Final Cut Pro\b/,
    formats: ['final-cut', 'video']
  },
  { id: 'logic', label: 'Logic Pro', app: /^Logic Pro\b/, formats: ['logic', 'audio'] },
  { id: 'garageband', label: 'GarageBand', app: /^GarageBand$/, formats: ['garageband'] },
  {
    id: 'ableton',
    label: 'Ableton Live',
    app: /^Ableton Live\b/,
    formats: ['ableton', 'audio'],
    recents: abletonRecents
  },
  { id: 'figma', label: 'Figma', app: /^Figma$/, formats: ['figma'], recents: figmaRecents },
  { id: 'sketch', label: 'Sketch', app: /^Sketch$/, formats: ['sketch'] },
  {
    id: 'affinity-photo',
    label: 'Affinity Photo',
    app: /^Affinity Photo\b/,
    formats: ['affinity']
  },
  {
    id: 'affinity-designer',
    label: 'Affinity Designer',
    app: /^Affinity Designer\b/,
    formats: ['affinity']
  },
  {
    id: 'affinity-publisher',
    label: 'Affinity Publisher',
    app: /^Affinity Publisher\b/,
    formats: ['affinity']
  },
  { id: 'affinity', label: 'Affinity', app: /^Affinity$/, formats: ['affinity'] },
  {
    id: 'blender',
    label: 'Blender',
    app: /^Blender$/,
    formats: ['blender'],
    recents: blenderRecents
  },
  { id: 'cinema4d', label: 'Cinema 4D', app: /^Cinema 4D\b/, formats: ['cinema4d'] },
  { id: 'procreate-dream', label: 'Procreate Dreams', app: /^Procreate Dreams?$/, formats: [] },
  { id: 'pixelmator', label: 'Pixelmator Pro', app: /^Pixelmator Pro$/, formats: ['pixelmator'] },
  { id: 'canva', label: 'Canva', app: /^Canva$/, formats: [] },
  { id: 'capcut', label: 'CapCut', app: /^CapCut$/, formats: ['video'] },
  { id: 'obs', label: 'OBS', app: /^OBS$/, formats: ['video'] },
  { id: 'bambu', label: 'Bambu Studio', app: /^Bambu ?Studio$/, formats: ['print-3d'] },
  { id: 'fusion', label: 'Fusion', app: /^Autodesk Fusion( 360)?$/, formats: ['cad'] }
];

/** Lists files of these extensions in these folders. Spotlight in the app; a plain walk in tests. */
export type FileLister = (exts: string[], scopes: string[]) => Promise<string[]>;

/** One Spotlight query by file name, across the scopes. The paths are only ever counted. */
export const spotlightFiles: FileLister = async (exts, scopes) => {
  if (scopes.length === 0) return [];
  const query = exts.map((e) => `kMDItemFSName == "*.${e}"c`).join(' || ');
  const r = await run('/usr/bin/mdfind', ['-0', ...scopes.flatMap((s) => ['-onlyin', s]), query], {
    timeoutMs: 30_000
  });
  return r.ok ? r.stdout.split('\0').filter(Boolean) : [];
};

/** Work in one format: files per month for 12 months and the newest change. */
export interface FormatWork {
  files: number;
  files12m: number;
  files90d: number;
  files30d: number;
  /** Of the last 13 weeks, how many saw a change. */
  weeks13: number;
  last: string | null;
  months: Record<string, number>;
}

/** The user's last 12 months as `mYYYY-MM`, newest first, as the screenshots scanner counts them. */
export function monthKeys(now: Date, n = 12): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.push(`m${monthOf(new Date(now.getFullYear(), now.getMonth() - i, 1))}`);
  }
  return out;
}

/** Turns file change times into the counts above. */
export function workFromTimes(times: number[], now: Date): FormatWork {
  const keys = monthKeys(now);
  const months: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
  const t = now.getTime();
  const weeks = new Set<number>();
  let last = 0;
  const w: FormatWork = {
    files: times.length,
    files12m: 0,
    files90d: 0,
    files30d: 0,
    weeks13: 0,
    last: null,
    months
  };
  for (const ms of times) {
    const key = `m${monthOf(new Date(ms))}`;
    if (key in months) {
      months[key]++;
      w.files12m++;
    }
    const age = t - ms;
    if (age <= 90 * DAY_MS) w.files90d++;
    if (age <= 30 * DAY_MS) w.files30d++;
    if (age >= 0 && age < 13 * 7 * DAY_MS) weeks.add(Math.floor(age / (7 * DAY_MS)));
    if (ms > last) last = ms;
  }
  w.weeks13 = weeks.size;
  w.last = last ? dayOf(new Date(last)) : null;
  return w;
}

/** Files under these never count: dependencies, app bundles, hidden folders and Library caches. */
function counts(path: string): boolean {
  // The pattern reads "/" between folders, which Windows writes as "\".
  const p = sep === '/' ? path : path.split(sep).join('/');
  return !/\/node_modules\/|\.app\/|\/\.[^/]+\/|\/Library\//.test(p);
}

/** Work per format across the picked folders and Movies (Videos), Pictures and Music. */
export async function formatWork(
  ctx: ScanContext,
  lister: FileLister = spotlightFiles
): Promise<Map<string, FormatWork>> {
  const media = await Promise.all(
    (['videos', 'pictures', 'music'] as const).map((k) => userFolder(k, { home: ctx.home }))
  );
  const scopes: string[] = [];
  for (const f of [...ctx.folders, ...media])
    if (!scopes.some((s) => inPicked(f, [s])) && (await exists(f))) scopes.push(f);
  const out = new Map<string, FormatWork>();
  await mapLimit(FORMATS, 6, async (fmtDef) => {
    const paths = [...new Set(await lister(fmtDef.exts, scopes))].filter(counts);
    const times: number[] = [];
    await mapLimit(paths, 16, async (p) => {
      const s = await stat(p).catch(() => null);
      if (s) times.push(s.mtimeMs);
    });
    out.set(fmtDef.id, workFromTimes(times, ctx.now));
  });
  return out;
}

export interface CreativeOptions {
  lister?: FileLister;
  apps?: CreativeApp[];
}

/**
 * Creative items from the apps scanner's own items (installed apps with use
 * counts, and recent lists already read) plus each app's recent list and the
 * work per format. `creative-app` per installed app, `creative-recent` per
 * recent project, `creative-work` per format with files.
 */
export async function creativeItems(
  ctx: ScanContext,
  appsItems: RawItem[],
  opts: CreativeOptions = {}
): Promise<RawItem[]> {
  const t0 = Date.now();
  const defs = opts.apps ?? CREATIVE_APPS;
  const installed = appsItems.filter((i) => i.kind === 'app');
  const found = defs
    .map((d) => ({ def: d, apps: installed.filter((i) => d.app.test(i.label)) }))
    .filter((f) => f.apps.length > 0);
  const [work, recents] = await Promise.all([
    formatWork(ctx, opts.lister),
    mapLimit(found, 4, async (f) => {
      if (!f.def.recents) return [] as Recent[];
      try {
        return await f.def.recents(ctx);
      } catch (err) {
        ctx.log(
          `${f.def.label} recents not read (${(err as NodeJS.ErrnoException).code ?? 'error'})`
        );
        return [] as Recent[];
      }
    })
  ]);

  const items: RawItem[] = [];
  let recentTotal = 0;
  found.forEach(({ def, apps }, i) => {
    const uses = apps.reduce((n, a) => n + (Number(a.facts?.uses) || 0), 0);
    const spotlightLast = apps
      .map((a) => (typeof a.facts?.lastUsed === 'string' ? a.facts.lastUsed : ''))
      .sort()
      .pop();
    // Names repeat across versions (2026 and 2027 share a list); keep each once, newest first.
    const mine = new Map<string, Recent>();
    for (const r of recents[i])
      if (!mine.has(r.name) || (r.at && r.at > (mine.get(r.name)?.at ?? ''))) mine.set(r.name, r);
    const listed = appsItems.filter(
      (x) =>
        (x.kind === 'recent-project' || x.kind === 'recent-doc') &&
        typeof x.facts?.app === 'string' &&
        def.app.test(x.facts.app)
    ).length;
    const recentCount = mine.size + listed;
    recentTotal += recentCount;
    const recentLast = [...mine.values()]
      .map((r) => r.at ?? '')
      .sort()
      .pop();
    const lastUsed =
      [spotlightLast ?? '', recentLast ? dayOf(new Date(recentLast)) : ''].sort().pop() || null;
    const fw = def.formats.map((f) => work.get(f)).filter((w): w is FormatWork => !!w);
    const filesLast90d = fw.reduce((n, w) => n + w.files90d, 0);
    const files12m = fw.reduce((n, w) => n + w.files12m, 0);
    const appTokens = tokensFromName(def.label, 2);
    const parts = [
      uses ? `opened ${fmt(uses)} times` : 'installed',
      lastUsed ? `last on ${lastUsed}` : '',
      recentCount ? `${fmt(recentCount)} recent projects listed` : '',
      def.formats.length
        ? `${fmt(filesLast90d)} files in its formats changed in the last 90 days`
        : ''
    ].filter(Boolean);
    items.push({
      source: 'apps',
      kind: 'creative-app',
      key: def.id,
      label: def.label,
      text: `${def.label}: ${parts.join(', ')}.`,
      weight: uses,
      at: lastUsed ? new Date(lastUsed).toISOString() : undefined,
      facts: { recentCount, lastUsed, uses, filesLast90d, files12m, versions: apps.length },
      tokens: appTokens
    });
    const sorted = [...mine.values()].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
    for (const r of sorted.slice(0, 40)) {
      items.push({
        source: 'apps',
        kind: 'creative-recent',
        key: `${def.id}:${r.name}`,
        label: r.name,
        text: `Recently opened ${r.name} in ${def.label}${r.at ? ` on ${dayOf(new Date(r.at))}` : ''}.`,
        weight: 1,
        at: r.at,
        facts: { app: def.label, opened: r.at ? dayOf(new Date(r.at)) : null },
        tokens: [...new Set([...tokensFromName(r.name, 3), ...appTokens])]
      });
    }
  });

  for (const f of FORMATS) {
    const w = work.get(f.id);
    if (!w || w.files === 0) continue;
    const apps = found.filter((x) => x.def.formats.includes(f.id)).map((x) => x.def.label);
    items.push({
      source: 'apps',
      kind: 'creative-work',
      key: f.id,
      label: f.label,
      text: `${fmt(w.files12m)} ${f.label} (${f.exts.map((e) => '.' + e).join(', ')}) changed in the last 12 months, ${fmt(w.files90d)} in the last 90 days, in ${w.weeks13} of the last 13 weeks${w.last ? `; last on ${w.last}` : ''}.`,
      weight: w.files12m,
      at: w.last ? new Date(w.last).toISOString() : undefined,
      facts: {
        files: w.files,
        files12m: w.files12m,
        files90d: w.files90d,
        files30d: w.files30d,
        weeks13: w.weeks13,
        lastActivity: w.last,
        apps: apps.join(', ') || null,
        ...w.months
      },
      tokens: [
        ...new Set([...tokensFromName(f.label, 3), ...apps.flatMap((a) => tokensFromName(a, 2))])
      ]
    });
  }
  ctx.log(
    `Creative: ${found.length} apps, ${recentTotal} recent projects, ${items.filter((i) => i.kind === 'creative-work').length} formats with work, ${Date.now() - t0} ms`
  );
  return items;
}
