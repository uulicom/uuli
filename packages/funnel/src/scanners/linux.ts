// Desktop entry files describe installed apps. They do not tell us which
// apps were used. Never run an entry or keep its command line or arguments.
import { constants } from 'node:fs';
import { open, readFile, realpath } from 'node:fs/promises';
import { arch, cpus, homedir, release, totalmem } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { isSandboxed, userFolder } from '@uuli/platform';
import { tokensFromName } from '../tokens.ts';
import type { ScanContext, Scanner } from '../types.ts';
import { breathe } from '../util/breathe.ts';
import { mapLimit } from '../util/exec.ts';
import { fmt, list } from '../util/fs.ts';
import { editorRecents, recentItems, slackNames, type Recents } from './recents.ts';

export function linuxDirs(home: string) {
  // A fixture has its own home, with no access to the desktop around it.
  const own = home === homedir() && !isSandboxed() && !process.env.UULI_SCAN_HOME;
  const env = own ? process.env : {};
  const data =
    env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME)
      ? env.XDG_DATA_HOME
      : join(home, '.local/share');
  const config =
    env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : join(home, '.config');
  const shared = own
    ? [
        ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(isAbsolute),
        '/var/lib/flatpak/exports/share',
        '/var/lib/snapd/desktop'
      ]
    : [];
  const bases = new Set([data, join(data, 'flatpak/exports/share'), ...shared]);
  return { config, data, own, apps: [...bases].map((base) => join(base, 'applications')) };
}

const CATEGORIES = new Map([
  ['AudioVideo', 'music and video'],
  ['Development', 'development'],
  ['Education', 'education'],
  ['Game', 'games'],
  ['Graphics', 'graphics'],
  ['Network', 'internet'],
  ['Office', 'office'],
  ['Science', 'science'],
  ['Settings', 'settings'],
  ['System', 'system'],
  ['Utility', 'utilities']
]);

export function desktopEntry(text: string) {
  let active = false;
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('[')) {
      if (active) break;
      active = line.trim() === '[Desktop Entry]';
    }
    if (!active) continue;
    const entry = /^(Name|Type|Hidden|NoDisplay|Categories)\s*=(.*)$/.exec(line);
    if (entry) fields.set(entry[1], entry[2].trim());
  }
  if (
    fields.get('Type') !== 'Application' ||
    fields.get('Hidden') === 'true' ||
    fields.get('NoDisplay') === 'true'
  )
    return null;
  const name = fields.get('Name')?.replace(/\\s/g, ' ').trim();
  if (!name || name.length > 150 || /[\x00-\x1f\x7f]/.test(name)) return null;
  const cats = fields.get('Categories')?.split(';') ?? [];
  const category = cats.map((c) => CATEGORIES.get(c)).find(Boolean) ?? 'other';
  return { name, category };
}

async function metadata(path: string, cap = 256 * 1024) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  ).catch(() => null);
  if (!file) return '';
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > cap) return '';
    const { buffer, bytesRead } = await file.read(Buffer.alloc(stat.size));
    return buffer.toString('utf8', 0, bytesRead);
  } catch {
    return '';
  } finally {
    await file.close();
  }
}

async function appsIn(dirs: string[]) {
  const paths = new Map<string, string>();
  for (const dir of dirs) {
    const entries = await list(dir);
    if (!entries.ok) continue;
    for (const entry of entries.entries) {
      await breathe();
      if (paths.size >= 4096) break;
      if (entry.name.startsWith('.') || !entry.name.endsWith('.desktop') || paths.has(entry.name))
        continue;
      // A hidden user entry masks one with the same id further down the search path.
      const path = join(dir, entry.name);
      if (entry.isFile()) paths.set(entry.name, path);
      // Flatpak exports links to the installed app's own desktop entry.
      if (entry.isSymbolicLink() && dir.endsWith('/flatpak/exports/share/applications')) {
        const target = await realpath(path).catch(() => '');
        if (target.startsWith(join(dir, '../../../app') + sep) && target.endsWith('/' + entry.name))
          paths.set(entry.name, target);
      }
    }
  }
  const entries = await mapLimit([...paths.values()], 12, async (path) =>
    desktopEntry(await metadata(path))
  );
  const apps = new Map<string, RawItem>();
  for (const app of entries) {
    await breathe();
    if (!app || apps.has(app.name)) continue;
    const { name, category } = app;
    apps.set(name, {
      source: 'apps',
      kind: 'app',
      key: name,
      label: name,
      text: name + ' is installed.',
      weight: 0,
      facts: { installed: true, uses: null, lastUsed: null, category },
      tokens: tokensFromName(name, 3)
    });
  }
  return [...apps.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export const linuxAppsScanner: Scanner = {
  kind: 'apps',
  label: 'Installed apps',
  reads:
    'Installed app names and categories, recent project names from supported editors and Slack workspace names. No messages or launch history.',
  async run(ctx: ScanContext) {
    const { config, apps } = linuxDirs(ctx.home);
    const items = await appsIn(apps);
    const recent: Recents[] = await editorRecents(ctx.home, { support: config }).catch(() => []);
    const root = await realpath(ctx.home).catch(() => null);
    for (const app of ['com.visualstudio.code', 'com.vscodium.codium']) {
      const part = '.var/app/' + app + '/config';
      const support = join(ctx.home, part);
      if (root && (await realpath(support).catch(() => null)) === join(root, part))
        recent.push(...(await editorRecents(ctx.home, { support }).catch(() => [])));
    }
    for (const dir of [
      config,
      join(ctx.home, '.var/app/com.slack.Slack/config'),
      join(ctx.home, 'snap/slack/common/.config')
    ]) {
      const path = join(dir, 'Slack/storage/root-state.json');
      if (
        dir !== config &&
        (!root ||
          (await realpath(path).catch(() => null)) !== join(root, path.slice(ctx.home.length)))
      )
        continue;
      const slack = await metadata(path, 4 * 1024 * 1024);
      const names = slackNames(slack);
      if (names.length) recent.push({ app: 'slack', label: 'Slack', kind: 'workspace', names });
    }
    const merged = new Map<string, Recents>();
    for (const entry of recent) {
      const previous = merged.get(entry.app);
      merged.set(entry.app, {
        ...entry,
        names: [...new Set([...(previous?.names ?? []), ...entry.names])]
      });
    }
    items.push(...recentItems([...merged.values()]));
    return items;
  },
  summarize(items) {
    const apps = items.filter((i) => i.kind === 'app').length;
    const recents = items.filter((i) => i.kind === 'app-recents').length;
    return 'Found ' + fmt(apps) + ' installed apps and recent work from ' + fmt(recents);
  }
};

export const linuxSystemScanner: Scanner = {
  kind: 'system',
  label: 'This computer',
  reads:
    'Linux version, processor, memory, language and the number of items on the Desktop if you chose it.',
  async run(ctx) {
    const items: RawItem[] = [];
    if (linuxDirs(ctx.home).own) {
      const releaseFile = await readFile('/etc/os-release', 'utf8').catch(() => '');
      const name = /^PRETTY_NAME=["']?([^"'\n]{1,120})["']?$/m.exec(releaseFile)?.[1] || 'Linux';
      const locale = Intl.DateTimeFormat().resolvedOptions().locale;
      const memory = String(Math.round(totalmem() / 2 ** 30)) + ' GB';
      const chip = cpus()[0]?.model.trim() || arch();
      items.push(
        {
          source: 'system',
          kind: 'hardware',
          key: 'hardware',
          label: 'Computer',
          text: 'This computer has a ' + chip + ' processor and ' + memory + ' of memory.',
          weight: 0,
          facts: { chip, memory },
          tokens: tokensFromName(chip, 3)
        },
        {
          source: 'system',
          kind: 'os',
          key: 'linux',
          label: name,
          text: 'This computer runs ' + name + '.',
          weight: 0,
          facts: { name, version: release() }
        },
        {
          source: 'system',
          kind: 'locale',
          key: 'locale',
          label: locale,
          text: 'The language and region setting is ' + locale + '.',
          weight: 0,
          facts: { locale }
        }
      );
    }
    const desktop = await userFolder('desktop', { home: ctx.home, os: 'linux' });
    if (ctx.folders.includes(desktop)) {
      const entries = await list(desktop);
      if (entries.ok) {
        const count = entries.entries.filter((e) => !e.name.startsWith('.')).length;
        items.push({
          source: 'system',
          kind: 'desktop',
          key: 'desktop-count',
          label: 'Desktop',
          text: 'The Desktop holds ' + fmt(count) + ' items.',
          weight: count,
          facts: { count }
        });
      }
    }
    return items;
  },
  summarize: (items) => 'Read ' + fmt(items.length) + ' facts about this computer'
};
