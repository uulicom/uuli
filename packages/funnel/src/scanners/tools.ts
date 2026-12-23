// Tools: Homebrew packages, editor extensions, fonts, Steam games, notable
// command-line tools on the login PATH and global npm packages, by name.
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { linuxDirs } from './linux.ts';
import { os, pathDirs } from '@uuli/platform';
import { run } from '../util/exec.ts';
import { exists, fmt, list, missedWhy, ranMissed, type ListResult } from '../util/fs.ts';
import { tokensFromName } from '../tokens.ts';
import type { ScanContext, Scanner } from '../types.ts';
import { notableClis, npmGlobals } from './cli-tools.ts';

const BREW_PATHS = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'];

/** Homebrew never updates or phones home while we ask it what is installed. */
const BREW_ENV = {
  ...process.env,
  HOMEBREW_NO_AUTO_UPDATE: '1',
  HOMEBREW_NO_ANALYTICS: '1',
  HOMEBREW_NO_INSTALL_FROM_API: '1',
  HOMEBREW_NO_ENV_HINTS: '1'
};

/** True when `r` listed its folder; a folder there but unreadable is named as `part` missed. */
function listed(
  ctx: ScanContext,
  part: string,
  r: ListResult
): r is Extract<ListResult, { ok: true }> {
  if (r.ok) return true;
  const why = missedWhy(r.reason);
  if (why) ctx.missed(part, why);
  return false;
}

/** Homebrew's answer to `args`, one name a line; a failed answer is named as `part` missed. */
async function brewList(
  ctx: ScanContext,
  ask: { brew: string; args: string[]; part: string }
): Promise<string[]> {
  const r = await run(ask.brew, ask.args, { timeoutMs: 30_000, env: BREW_ENV });
  if (!r.ok) {
    ctx.missed(ask.part, ranMissed(r));
    return [];
  }
  return r.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/** "ms-python.python-2024.1.0-darwin-arm64" gives "ms-python.python". */
export function extensionId(folder: string): string | null {
  if (folder.startsWith('.') || folder.endsWith('.json')) return null;
  return folder.replace(/-\d+\.\d+\.\d+.*$/, '');
}

export function tool(
  key: string,
  label: string,
  kind: string,
  text: string,
  facts: RawItem['facts']
) {
  return {
    source: 'tools' as const,
    kind,
    key,
    label,
    text,
    weight: 1,
    facts,
    tokens: tokensFromName(label.replace(/^.*\./, ''), 3)
  };
}

export const toolsScanner: Scanner = {
  kind: 'tools',
  label: 'Tools and games',
  reads:
    os === 'linux'
      ? 'Editor extensions, Steam games, command-line tools, global npm packages and your font count.'
      : 'Names of Homebrew packages, editor extensions, Steam games, well-known command-line tools and global npm packages, and how many fonts you added.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    const items: RawItem[] = [];

    let brew: string | null = null;
    for (const p of os === 'darwin' ? BREW_PATHS : []) if (!brew && (await exists(p))) brew = p;
    if (brew) {
      const [leaves, casks] = await Promise.all([
        brewList(ctx, { brew, args: ['leaves'], part: 'Homebrew packages' }),
        brewList(ctx, { brew, args: ['list', '--cask', '-1'], part: 'Homebrew apps' })
      ]);
      for (const name of leaves)
        items.push(
          tool(`brew:${name}`, name, 'tool', `Installed ${name} with Homebrew.`, {
            via: 'homebrew'
          })
        );
      for (const name of casks)
        items.push(
          tool(`cask:${name}`, name, 'tool', `Installed the ${name} app with Homebrew.`, {
            via: 'homebrew-cask'
          })
        );
    } else if (os === 'darwin') ctx.log('Homebrew not installed');

    const editors: [string, string][] = [
      ['VS Code', join(ctx.home, '.vscode', 'extensions')],
      ['Cursor', join(ctx.home, '.cursor', 'extensions')]
    ];
    for (const [editor, dir] of editors) {
      const r = await list(dir);
      if (!listed(ctx, `${editor} extensions`, r)) continue;
      const ids = new Set<string>();
      for (const e of r.entries) {
        const id = e.isDirectory() ? extensionId(e.name) : null;
        if (id) ids.add(id);
      }
      for (const id of ids)
        items.push(
          tool(`${editor}:${id}`, id, 'extension', `Has the ${id} extension in ${editor}.`, {
            editor
          })
        );
    }

    const linux = os === 'linux' ? linuxDirs(ctx.home) : null;
    const fonts = await list(
      linux ? join(linux.data, 'fonts') : join(ctx.home, 'Library', 'Fonts')
    );
    if (listed(ctx, 'Fonts', fonts)) {
      const count = fonts.entries.filter((e) => !e.name.startsWith('.')).length;
      items.push({
        source: 'tools',
        kind: 'fonts',
        key: 'user-fonts',
        label: 'Fonts',
        text: `Added ${fmt(count)} fonts of their own.`,
        weight: count,
        facts: { count }
      });
    }

    const steam = await list(
      linux
        ? join(linux.data, 'Steam/steamapps/common')
        : join(ctx.home, 'Library', 'Application Support', 'Steam', 'steamapps', 'common')
    );
    if (listed(ctx, 'Steam games', steam)) {
      for (const e of steam.entries) {
        if (!e.isDirectory() || e.name.startsWith('.') || /^Steamworks/i.test(e.name)) continue;
        items.push(
          tool(`steam:${e.name}`, e.name, 'game', `Has ${e.name} installed on Steam.`, {
            via: 'steam'
          })
        );
      }
    }

    const dirs = await pathDirs(ctx.home);
    const [clis, npm] = await Promise.all([notableClis(dirs), npmGlobals(dirs)]);
    const already = new Set(items.map((i) => i.label));
    for (const name of clis) {
      if (already.has(name)) continue;
      items.push(
        tool(`cli:${name}`, name, 'cli', `Has the ${name} command-line tool.`, { via: 'path' })
      );
    }
    if (npm === null) ctx.log('npm not found on the login PATH');
    for (const name of npm ?? [])
      items.push(
        tool(`npm:${name}`, name, 'tool', `Installed ${name} globally with npm.`, {
          via: 'npm-global'
        })
      );
    return items;
  },
  summarize(items) {
    return `Read ${fmt(items.filter((i) => i.kind !== 'fonts').length)} tools and games`;
  }
};
