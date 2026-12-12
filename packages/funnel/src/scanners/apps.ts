// Apps: Spotlight's use count, last-used date and App Store category for every
// installed app, and the recent work each app lists in its own plain files. Time in
// each app is app time's own record (the core's apptime/history.ts), never this scan.
import { basename, join } from 'node:path';
import { dayOf, type RawItem } from '@uuli/contract';
import { mapLimit, run } from '../util/exec.ts';
import { DAY_MS, fmt, isDenied, list } from '../util/fs.ts';
import { tokensFromName } from '../tokens.ts';
import type { ScanContext, Scanner } from '../types.ts';
import { creativeItems } from './creative.ts';
import { nameFromBundleId } from './knowledge.ts';
import {
  bambuRecents,
  davinciRecents,
  editorRecents,
  meetingAppsPresent,
  officeRecents,
  recentItems,
  slackRecents,
  systemRecents,
  type Recents
} from './recents.ts';

const MDLS = '/usr/bin/mdls';
const BATCH = 150;

/**
 * Every .app in /Applications (and one folder below it), ~/Applications and
 * /System/Applications, where Music, Photos, Mail and the other built-in apps live.
 */
export async function findApps(home: string, system = true): Promise<string[]> {
  const out: string[] = [];
  const roots = ['/Applications', join(home, 'Applications')];
  if (system) roots.push('/System/Applications', '/System/Applications/Utilities');
  for (const root of roots) {
    const r = await list(root);
    if (!r.ok) continue;
    for (const e of r.entries) {
      const path = join(root, e.name);
      if (e.name.endsWith('.app')) out.push(path);
      else if (root === '/Applications' && e.isDirectory() && !e.name.startsWith('.')) {
        const sub = await list(path);
        if (sub.ok)
          for (const s of sub.entries) if (s.name.endsWith('.app')) out.push(join(path, s.name));
      }
    }
  }
  return out;
}

/** One Spotlight attribute for many paths, in order. Values are '' when unset. */
export async function mdlsRaw(attr: string, paths: string[]): Promise<string[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < paths.length; i += BATCH) chunks.push(paths.slice(i, i + BATCH));
  const parts = await mapLimit(chunks, 4, async (chunk) => {
    const r = await run(MDLS, ['-raw', '-nullMarker', '', '-name', attr, ...chunk], {
      timeoutMs: 20_000
    });
    const values = r.stdout.split('\0');
    if (values.length === chunk.length) return values;
    // A path vanished or could not be read: ask one at a time so the rest line up.
    return mapLimit(chunk, 8, async (path) => {
      const one = await run(MDLS, ['-raw', '-nullMarker', '', '-name', attr, path], {
        timeoutMs: 10_000
      });
      return one.ok ? one.stdout : '';
    });
  });
  return parts.flat();
}

/**
 * Several Spotlight attributes for many paths: one row per path, one value per
 * attribute, in the order asked. mdls prints each file's values sorted by
 * attribute name, whatever order they were asked in, so we ask in that order
 * and put them back.
 */
export async function mdlsMulti(attrs: string[], paths: string[]): Promise<string[][]> {
  const rowsSorted = await mdlsSorted([...new Set(attrs)].sort(), paths);
  const sorted = [...new Set(attrs)].sort();
  const at = attrs.map((a) => sorted.indexOf(a));
  return rowsSorted.map((row) => at.map((i) => row[i] ?? ''));
}

async function mdlsSorted(attrs: string[], paths: string[]): Promise<string[][]> {
  const names = attrs.flatMap((a) => ['-name', a]);
  const chunks: string[][] = [];
  for (let i = 0; i < paths.length; i += BATCH) chunks.push(paths.slice(i, i + BATCH));
  const parts = await mapLimit(chunks, 4, async (chunk) => {
    const r = await run(MDLS, ['-raw', '-nullMarker', '', ...names, ...chunk], {
      timeoutMs: 30_000
    });
    const values = r.stdout.split('\0');
    if (values.length === chunk.length * attrs.length) {
      const rows: string[][] = [];
      for (let i = 0; i < chunk.length; i++)
        rows.push(values.slice(i * attrs.length, (i + 1) * attrs.length));
      return rows;
    }
    return mapLimit(chunk, 8, async (path) => {
      const one = await run(MDLS, ['-raw', '-nullMarker', '', ...names, path], {
        timeoutMs: 10_000
      });
      const v = one.ok ? one.stdout.split('\0') : [];
      return v.length === attrs.length ? v : attrs.map(() => '');
    });
  });
  return parts.flat();
}

/** "public.app-category.board-games" gives "board-games"; '' gives null. */
export function shortCategory(raw: string): string | null {
  const v = raw.trim().replace(/^public\.app-category\./, '');
  return v ? v.toLowerCase() : null;
}

/** "2026-11-19 04:59:26 +0000" as a Date, or null. */
export function parseMdlsDate(value: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Installed apps by bundle id (lower case) to the name the user sees: "com.apple.mobilesms" to
 * "Messages". For naming Screen Time and Biome rows outside a scan.
 */
export async function appNamesByBundle(home: string): Promise<Map<string, string>> {
  const paths = await findApps(home);
  const rows = await mdlsMulti(['kMDItemCFBundleIdentifier'], paths);
  const out = new Map<string, string>();
  rows.forEach((r, i) => {
    const id = (r[0] ?? '').trim().toLowerCase();
    if (id && !out.has(id)) out.set(id, basename(paths[i], '.app'));
  });
  return out;
}

export const appsScanner: Scanner = {
  kind: 'apps',
  label: 'Apps you use',
  reads:
    'Which apps are installed, what kind each is, how often you open each, and the names of recent projects and files they list. With Full Disk Access, minutes per app from Screen Time. Never what is in them.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    const paths = await findApps(ctx.home);
    const rows = await mdlsMulti(
      [
        'kMDItemUseCount',
        'kMDItemLastUsedDate',
        'kMDItemAppStoreCategoryType',
        'kMDItemCFBundleIdentifier'
      ],
      paths
    );
    const counts = rows.map((r) => r[0] ?? '');
    const dates = rows.map((r) => r[1] ?? '');
    const categories = rows.map((r) => shortCategory(r[2] ?? ''));
    // Spotlight leaves the category blank for many apps; their Info.plist says it.
    await mapLimit(paths, 8, async (path, i) => {
      if (categories[i]) return;
      const r = await run(
        '/usr/bin/plutil',
        [
          '-extract',
          'LSApplicationCategoryType',
          'raw',
          '-o',
          '-',
          '--',
          join(path, 'Contents', 'Info.plist')
        ],
        { timeoutMs: 5_000 }
      );
      if (r.ok) categories[i] = shortCategory(r.stdout);
    });
    const bundleNames = new Map<string, string>();
    rows.forEach((r, i) => {
      const id = (r[3] ?? '').trim();
      if (id && !bundleNames.has(id.toLowerCase()))
        bundleNames.set(id.toLowerCase(), basename(paths[i], '.app'));
    });
    const appName = (id: string) => bundleNames.get(id.toLowerCase()) ?? nameFromBundleId(id);
    const sixMonthsAgo = ctx.now.getTime() - 182 * DAY_MS;
    const seen = new Set<string>();
    const items: RawItem[] = [];
    paths.forEach((path, i) => {
      const name = basename(path, '.app');
      if (seen.has(name)) return;
      seen.add(name);
      const uses = Number.parseInt(counts[i] ?? '', 10) || 0;
      const last = parseMdlsDate(dates[i] ?? '');
      const unused = uses === 0 || !last || last.getTime() < sixMonthsAgo;
      const text = unused
        ? last
          ? `${name} is installed but was last opened on ${dayOf(last)}.`
          : `${name} is installed but has never been opened.`
        : `${name}: opened ${fmt(uses)} times, last on ${dayOf(last)}.`;
      items.push({
        source: 'apps',
        kind: 'app',
        key: name,
        label: name,
        text,
        weight: uses,
        at: last?.toISOString(),
        facts: { uses, lastUsed: last ? dayOf(last) : null, unused, category: categories[i] },
        tokens: tokensFromName(name, 3)
      });
    });
    items.sort((a, b) => b.weight - a.weight);

    // The shape of the user's app life: how many apps, and how much use, per category.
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

    items.push(...(await readRecents(ctx, appName)));
    // Creative tools build on the apps and recent lists above, so they come after them.
    try {
      items.push(...(await creativeItems(ctx, items)));
    } catch (err) {
      ctx.missed('Creative tools', isDenied(err) ? 'denied' : 'unreadable');
    }

    return items;
  },
  summarize(items) {
    const apps = items.filter((i) => i.kind === 'app');
    const unused = apps.filter((i) => i.facts?.unused).length;
    const recents = items.filter((i) => i.kind === 'app-recents').length;
    return `Read ${fmt(apps.length)} apps (${fmt(unused)} unused) and recent work from ${fmt(recents)}`;
  }
};

/** Every recent list the user can read without a prompt, plus the guarded ones with Full Disk Access. */
async function readRecents(ctx: ScanContext, appName: (id: string) => string): Promise<RawItem[]> {
  const lists: Recents[] = [];
  const tasks: [string, () => Promise<Recents[]>][] = [
    ['editors', () => editorRecents(ctx.home)],
    ['Bambu Studio', () => bambuRecents(ctx.home)],
    ['DaVinci Resolve', () => davinciRecents(ctx.home)],
    ['Slack', () => slackRecents(ctx.home, ctx.deep.fullDisk)]
  ];
  if (ctx.deep.fullDisk) {
    tasks.push(['recent documents', () => systemRecents(ctx.home, appName, ctx.log)]);
    tasks.push(['Office', () => officeRecents(ctx.home)]);
  } else ctx.log('Recent documents and Office recents skipped (Full Disk Access not granted)');
  for (const [what, task] of tasks) {
    try {
      lists.push(...(await task()));
    } catch (err) {
      ctx.missed(`${what} recents`, isDenied(err) ? 'denied' : 'unreadable');
    }
  }
  const meetings = await meetingAppsPresent(ctx.home);
  if (meetings.length) ctx.log(`${meetings.join(' and ')}: no local meeting count to read`);
  return recentItems(lists);
}
