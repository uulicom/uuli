// Tools on Windows: everything the shared tools scanner reads (editor extensions,
// command-line tools on PATH, global npm packages), plus what Windows keeps in its
// own places: Scoop and Chocolatey packages, Steam games in every Steam library,
// and how many fonts the person added. Folder names and counts only.
//
// winget is left out: `winget list` refreshes its package sources over the network,
// and what it lists is the uninstall list the apps scanner already reads.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { fmt, list } from '../../util/fs.ts';
import type { ScanContext, Scanner } from '../../types.ts';
import { tool, toolsScanner } from '../tools.ts';

/** The system folders the readers look in; tests pass temp folders. */
export interface WindowsRoots {
  /** %ProgramData%, where Chocolatey keeps its packages. */
  programData: string;
  /** %ProgramFiles(x86)%, where Steam installs itself. */
  programFilesX86: string;
}

function rootsFromEnv(): WindowsRoots {
  const env = process.env;
  return {
    programData: env.ProgramData || 'C:\\ProgramData',
    programFilesX86: env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  };
}

/** Folder names in `dir`, without hidden ones, or [] when it cannot be read. */
async function folders(dir: string): Promise<string[]> {
  const r = await list(dir);
  if (!r.ok) return [];
  return r.entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
}

/**
 * The library folders in Steam's `libraryfolders.vdf`: each `"path"` value, with the file's
 * doubled backslashes made single.
 */
export function steamLibraries(vdf: string): string[] {
  const out: string[] = [];
  for (const m of vdf.matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g))
    out.push(m[1].replace(/\\\\/g, '\\'));
  return out;
}

/** Scoop and Chocolatey packages, Steam games and the font count, as tools items. */
export async function windowsToolItems(home: string, roots: WindowsRoots): Promise<RawItem[]> {
  const items: RawItem[] = [];
  // Scoop keeps itself in apps\scoop beside the packages; it is the manager, not a package.
  for (const name of await folders(join(home, 'scoop', 'apps')))
    if (name !== 'scoop')
      items.push(
        tool(`scoop:${name}`, name, 'tool', `Installed ${name} with Scoop.`, { via: 'scoop' })
      );
  for (const name of await folders(join(roots.programData, 'chocolatey', 'lib')))
    if (name !== 'chocolatey')
      items.push(
        tool(`choco:${name}`, name, 'tool', `Installed ${name} with Chocolatey.`, {
          via: 'chocolatey'
        })
      );

  const steam = join(roots.programFilesX86, 'Steam');
  const vdf = await readFile(join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8').catch(
    () => ''
  );
  const libraries = [...new Set([steam, ...steamLibraries(vdf)])];
  const games = new Set<string>();
  for (const lib of libraries)
    for (const name of await folders(join(lib, 'steamapps', 'common')))
      if (!/^Steamworks/i.test(name)) games.add(name);
  for (const name of games)
    items.push(
      tool(`steam:${name}`, name, 'game', `Has ${name} installed on Steam.`, { via: 'steam' })
    );

  const fonts = await list(join(home, 'AppData', 'Local', 'Microsoft', 'Windows', 'Fonts'));
  if (fonts.ok) {
    const count = fonts.entries.filter((e) => e.isFile()).length;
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
  return items;
}

export const windowsToolsScanner: Scanner = {
  ...toolsScanner,
  reads:
    'Names of editor extensions, Scoop and Chocolatey packages, Steam games, well-known command-line tools and global npm packages, and how many fonts you added.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    const items = await toolsScanner.run(ctx);
    items.push(...(await windowsToolItems(ctx.home, rootsFromEnv())));
    return items;
  }
};
