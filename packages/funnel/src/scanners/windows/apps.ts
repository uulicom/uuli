// Apps on Windows: every app in the Start menu, with its publisher and install date
// from the uninstall list in the registry, and how often the person opened it from
// the registry's UserAssist key (run count and last run). Then the recent work apps
// list by name: editors, Bambu Studio, Slack and the recent files Windows keeps.
// Names, counts and dates only, the same item kinds the Mac's apps scanner emits.
import { stat } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { dayOf, type RawItem } from '@uuli/contract';
import { powershellJson } from '@uuli/platform';
import { mapLimit } from '../../util/exec.ts';
import { DAY_MS, fmt, list } from '../../util/fs.ts';
import { tokensFromName } from '../../tokens.ts';
import { ScanSkipped, type ScanContext, type Scanner } from '../../types.ts';
import {
  bambuRecents,
  editorRecents,
  recentItems,
  slackRecents,
  type AppSupport,
  type Recents
} from '../recents.ts';

/** One app in the Start menu: its name and the id Windows starts it by. */
export interface StartApp {
  name: string;
  id: string;
}

/** One program in the registry's uninstall list, as PowerShell printed it. */
export interface InstalledEntry {
  name: string;
  publisher: string;
  /** "YYYYMMDD", or '' when the installer left it out. */
  date: string;
  /** 1 for parts Windows hides from the uninstall list (runtimes, components). */
  system: number;
  /** Set for an update to another program. */
  parent: string;
  release: string;
}

/** One UserAssist value: its ROT13 name and its 72 bytes of counters. */
export interface UseEntry {
  name: string;
  data: string;
}

export interface WindowsAppsData {
  start: StartApp[];
  installed: InstalledEntry[];
  used: UseEntry[];
}

// One PowerShell run reads all three. Get-StartApps lists the Start menu, its shortcut
// folders and the Store apps alike, each with the id UserAssist records a launch by, so a
// launch matches its app by id rather than by a guess at its name. Only names, publishers,
// dates and the UserAssist counters are printed; no install path and no command line.
const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$start = @(Get-StartApps | ForEach-Object { @{ name = [string]$_.Name; id = [string]$_.AppID } })
$roots = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
$installed = @(foreach ($r in $roots) { Get-ItemProperty -Path "$r\\*" | Where-Object { $_.DisplayName } | ForEach-Object {
  @{ name = [string]$_.DisplayName; publisher = [string]$_.Publisher; date = [string]$_.InstallDate;
     system = [int]$_.SystemComponent; parent = [string]$_.ParentKeyName; release = [string]$_.ReleaseType } } })
$used = @(foreach ($k in Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UserAssist') {
  $c = Get-Item -LiteralPath "$($k.PSPath)\\Count"
  if ($c) { foreach ($n in $c.GetValueNames()) { $v = $c.GetValue($n)
    if ($v -is [byte[]] -and $v.Length -eq 72) { @{ name = $n; data = [Convert]::ToBase64String($v) } } } } })
ConvertTo-Json -Compress -Depth 3 -InputObject @{ start = $start; installed = $installed; used = $used }
`;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const rows = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v)
    ? v.filter((r): r is Record<string, unknown> => typeof r === 'object' && !!r)
    : [];

/** The PowerShell answer, checked field by field; null when it is not the expected object. */
export function parseAppsData(value: unknown): WindowsAppsData | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  return {
    start: rows(v.start)
      .map((r) => ({ name: str(r.name).trim(), id: str(r.id) }))
      .filter((a) => a.name && a.id),
    installed: rows(v.installed)
      .map((r) => ({
        name: str(r.name).trim(),
        publisher: str(r.publisher).trim(),
        date: str(r.date).trim(),
        system: typeof r.system === 'number' ? r.system : 0,
        parent: str(r.parent),
        release: str(r.release)
      }))
      .filter((e) => e.name),
    used: rows(v.used)
      .map((r) => ({ name: str(r.name), data: str(r.data) }))
      .filter((u) => u.name && u.data)
  };
}

/** UserAssist names are ROT13: letters turned 13 places, everything else as is. */
export function rot13(s: string): string {
  return s.replace(/[a-z]/gi, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

/** Milliseconds between 1601-01-01 (a Windows FILETIME's start) and 1970-01-01. */
const FILETIME_EPOCH_MS = 11_644_473_600_000;

/**
 * A UserAssist value's run count and last run. Since Windows 7 the value is 72 bytes: the run
 * count at byte 4 and the last run, as a FILETIME, at byte 60.
 */
export function parseUse(entry: UseEntry): { id: string; runs: number; last: Date | null } | null {
  const data = Buffer.from(entry.data, 'base64');
  if (data.length < 68) return null;
  const runs = data.readUInt32LE(4);
  const ticks = data.readBigUInt64LE(60);
  const ms = Number(ticks / 10_000n) - FILETIME_EPOCH_MS;
  const last = ticks > 0n && ms > 0 ? new Date(ms) : null;
  return { id: rot13(entry.name), runs, last };
}

/**
 * True for a Start menu entry that is an app: not a web link, a help file or an uninstaller.
 * An id with a folder in it is a program's path; only a program counts.
 */
export function isApp(app: StartApp): boolean {
  if (/^uninstall\b/i.test(app.name)) return false;
  if (/^https?:/i.test(app.id)) return false;
  if (app.id.includes('\\')) return /\.exe$/i.test(app.id);
  return true;
}

/** Steam and Epic start their games by a link of their own: the one category Windows tells. */
export function categoryOf(app: StartApp): string | null {
  return /^(steam|com\.epicgames\.launcher):\/\//i.test(app.id) ? 'games' : null;
}

/** True for an uninstall entry that is a program the person installed, not a part or an update. */
export function isProgram(e: InstalledEntry): boolean {
  if (e.system === 1 || e.parent) return false;
  if (/update|hotfix/i.test(e.release)) return false;
  // Runtimes other programs install for themselves, never the person's choice.
  return !/redistributable/i.test(e.name);
}

/**
 * A name reduced to what two lists of the same app agree on: lower case, without versions,
 * bracketed notes, "64-bit" and the publisher's first word ("Microsoft Visual Studio Code
 * (User)" and "Visual Studio Code" both give "visual studio code").
 */
export function sameAppKey(name: string, publisher: string): string {
  const vendor = publisher.toLowerCase().split(/[^\p{L}\p{N}]+/u)[0] ?? '';
  const words = name
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\bv?\d+(\.\d+)+\b|\b(x64|x86|arm64|64-bit|32-bit)\b/g, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (vendor && words.length > 1 && words[0] === vendor) words.shift();
  return words.join(' ');
}

/** "20250314" as "2025-03-14", or null. */
export function installDay(date: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(date);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

interface App {
  name: string;
  category: string | null;
  publisher: string | null;
  installed: string | null;
  uses: number;
  last: Date | null;
}

/** The apps, each with its publisher, install date, run count and last run, by name. */
export function windowsApps(data: WindowsAppsData): App[] {
  const apps = new Map<string, App>();
  const byId = new Map<string, App>();
  for (const s of data.start) {
    if (!isApp(s)) continue;
    const key = s.name.toLowerCase();
    const app = apps.get(key) ?? {
      name: s.name,
      category: categoryOf(s),
      publisher: null,
      installed: null,
      uses: 0,
      last: null
    };
    apps.set(key, app);
    byId.set(s.id.toLowerCase(), app);
  }

  for (const e of data.installed) {
    if (!isProgram(e)) continue;
    const key = sameAppKey(e.name, e.publisher);
    const match = [...apps.values()].find((a) => sameAppKey(a.name, e.publisher) === key);
    if (match) {
      match.publisher ??= e.publisher || null;
      match.installed ??= installDay(e.date);
      continue;
    }
    // A program with no Start menu entry is still installed: a tool, a driver, a game.
    apps.set(e.name.toLowerCase(), {
      name: e.name,
      category: null,
      publisher: e.publisher || null,
      installed: installDay(e.date),
      uses: 0,
      last: null
    });
  }

  for (const entry of data.used) {
    const use = parseUse(entry);
    if (!use) continue;
    // A launch is recorded by the app's id, or for a shortcut by the shortcut's own path.
    const app =
      byId.get(use.id.toLowerCase()) ??
      (/\.lnk$/i.test(use.id)
        ? apps.get(win32.basename(use.id).slice(0, -4).toLowerCase())
        : undefined);
    if (!app) continue;
    app.uses += use.runs;
    if (use.last && (!app.last || use.last > app.last)) app.last = use.last;
  }
  return [...apps.values()];
}

/** The same `app` and `app-category` items the Mac's scanner emits, from Windows' lists. */
export function appItems(apps: App[], now: Date): RawItem[] {
  const sixMonthsAgo = now.getTime() - 182 * DAY_MS;
  const items: RawItem[] = apps.map((a) => {
    const last = a.last;
    // Windows keeps the last run of a Store or pinned app but often leaves its run count at 0,
    // so the date alone says it is in use, and such an app weighs one opening.
    const unused = !last || last.getTime() < sixMonthsAgo;
    // UserAssist misses apps started at sign-in or from a terminal, so "no record" is the
    // honest wording where the Mac says "never opened".
    const text = !last
      ? `${a.name} is installed but Windows has no record of it being opened.`
      : unused
        ? `${a.name} is installed but was last opened on ${dayOf(last)}.`
        : a.uses > 0
          ? `${a.name}: opened ${fmt(a.uses)} times, last on ${dayOf(last)}.`
          : `${a.name}: last opened on ${dayOf(last)}.`;
    return {
      source: 'apps',
      kind: 'app',
      key: a.name,
      label: a.name,
      text,
      weight: Math.max(a.uses, last ? 1 : 0),
      at: last?.toISOString(),
      facts: {
        uses: a.uses,
        lastUsed: last ? dayOf(last) : null,
        unused,
        category: a.category,
        publisher: a.publisher,
        installed: a.installed
      },
      tokens: tokensFromName(a.name, 3)
    };
  });
  items.sort((a, b) => b.weight - a.weight);

  const byCategory = new Map<string, { apps: number; uses: number; used: number }>();
  for (const item of items) {
    const c = String(item.facts?.category ?? 'uncategorized');
    const v = byCategory.get(c) ?? { apps: 0, uses: 0, used: 0 };
    v.apps++;
    v.uses += item.weight;
    if (!item.facts?.unused) v.used++;
    byCategory.set(c, v);
  }
  for (const [c, v] of [...byCategory].sort((a, b) => b[1].uses - a[1].uses)) {
    items.push({
      source: 'apps',
      kind: 'app-category',
      key: c,
      label: c,
      text: `${fmt(v.apps)} ${c} apps installed, ${fmt(v.used)} in use, opened ${fmt(v.uses)} times in all.`,
      weight: v.uses,
      facts: { apps: v.apps, used: v.used, uses: v.uses }
    });
  }
  return items;
}

/** Windows' own folder for the settings apps keep per person, under the home folder. */
export function roaming(home: string): string {
  return join(home, 'AppData', 'Roaming');
}

/**
 * The files Windows lists as recently opened: one shortcut per file in Recent, named after the
 * file. Names only, newest first; the shortcut's target path is never read. A shortcut without
 * an extension in its name is a folder, not a file.
 */
export async function recentFiles(home: string): Promise<Recents[]> {
  const dir = join(roaming(home), 'Microsoft', 'Windows', 'Recent');
  const r = await list(dir);
  if (!r.ok) return [];
  const links = r.entries.filter((e) => e.isFile() && /\.[^.\s]{1,8}\.lnk$/i.test(e.name));
  const dated = await mapLimit(links, 16, async (e) => ({
    name: e.name.slice(0, -4),
    at: (await stat(join(dir, e.name)).catch(() => null))?.mtimeMs ?? 0
  }));
  const names = dated.sort((a, b) => b.at - a.at).map((d) => d.name);
  return names.length
    ? [{ app: 'windows-recent', label: 'Windows', kind: 'recent-doc', names }]
    : [];
}

type Read = () => Promise<unknown>;

/** Every apps item on Windows. `read` is PowerShell's answer; tests pass their own. */
export async function windowsAppItems(
  ctx: ScanContext,
  read: Read = () => powershellJson(SCRIPT, 30_000)
): Promise<RawItem[]> {
  const data = parseAppsData(await read());
  if (!data) throw new ScanSkipped('PowerShell did not answer');
  const items = appItems(windowsApps(data), ctx.now);

  const where: AppSupport = { support: roaming(ctx.home) };
  const lists: Recents[] = [];
  const tasks: [string, () => Promise<Recents[]>][] = [
    ['editors', () => editorRecents(ctx.home, where)],
    ['Bambu Studio', () => bambuRecents(ctx.home, where)],
    ['Slack', () => slackRecents(ctx.home, false, where)],
    ['recent files', () => recentFiles(ctx.home)]
  ];
  for (const [what, task] of tasks) {
    try {
      lists.push(...(await task()));
    } catch (err) {
      ctx.log(`${what} recents not read (${(err as NodeJS.ErrnoException).code ?? 'error'})`);
    }
  }
  items.push(...recentItems(lists));
  return items;
}

export const windowsAppsScanner: Scanner = {
  kind: 'apps',
  label: 'Apps you use',
  reads:
    'Which apps are installed, who made each and when it was installed, how often you open each, and the names of recent projects and files they list. Never what is in them.',
  run: (ctx) => windowsAppItems(ctx),
  summarize(items) {
    const apps = items.filter((i) => i.kind === 'app');
    const unused = apps.filter((i) => i.facts?.unused).length;
    const recents = items.filter((i) => i.kind === 'app-recents').length;
    return `Read ${fmt(apps.length)} apps (${fmt(unused)} unused) and recent work from ${fmt(recents)}`;
  }
};
