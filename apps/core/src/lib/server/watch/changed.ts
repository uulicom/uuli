// Files changed in the picked folders since the last sweep, off the Mac, by walking them (the Mac
// asks Spotlight; on Windows `file-events.ts` comes first). Names and dates only, never contents,
// so an online-only OneDrive file is never downloaded. The walk is breadth first, so top levels
// come first, and stops at a cap on entries and time; deeper changes past it go unnoticed.
import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { uuliHome } from '@uuli/memory';
import { logsDir, os } from '@uuli/platform';
import { readHome, NO_HOME } from '../homes.ts';

export interface WalkLimits {
  /** Folder entries looked at in one sweep, across every folder. */
  entries: number;
  /** Time for one sweep's walk, in milliseconds. */
  ms: number;
  /** Files kept per picked folder, as the Mac reader keeps Spotlight's first 80. */
  perFolder: number;
}

export const WALK_LIMITS: WalkLimits = { entries: 20_000, ms: 1_500, perFolder: 80 };

/** Folders never walked into, as the Mac reader skips them: app data, dependencies, builds. */
const SKIPPED_FOLDERS = new Set(['node_modules', 'Library', 'AppData', 'target', 'dist', 'build']);

/**
 * Folders never noted, wherever they sit: Uuli's own data and logs (UULI_HOME may put them
 * anywhere) and Windows' AppData. By path, since `SKIPPED_FOLDERS` only reaches below a picked one.
 */
export function neverNoted(): string[] {
  const roots = [uuliHome(), logsDir()];
  const home = readHome();
  if (os === 'win32' && home) roots.push(join(home, 'AppData'));
  if (os === 'linux') {
    const home = readHome() ?? NO_HOME;
    for (const folder of ['.config', '.cache', '.local', '.ssh', '.gnupg', '.mozilla', '.var'])
      roots.push(join(home, folder));
    for (const path of [
      process.env.XDG_CONFIG_HOME,
      process.env.XDG_DATA_HOME,
      process.env.XDG_CACHE_HOME,
      process.env.XDG_STATE_HOME
    ])
      if (path && isAbsolute(path)) roots.push(path);
  }
  return roots;
}

/** True when `path` is one of `roots` or inside one. */
export function within(path: string, roots: string[]): boolean {
  return roots.some((root) => {
    const r = relative(root, path);
    // On Windows a path on another drive comes back absolute, not as '..'.
    return !(r === '..' || r.startsWith('..' + sep) || isAbsolute(r));
  });
}

/** Names that are not the person's own work: hidden files, Office lock files, Windows' own. */
const notTheirs = (name: string) =>
  name.startsWith('.') ||
  name.startsWith('~$') ||
  name.startsWith('$') ||
  /^(desktop\.ini|thumbs\.db)$/i.test(name);

/** True when a path relative to a picked folder is one the walk would never reach or keep. */
export function skippedPath(relative: string): boolean {
  const parts = relative.split(/[\\/]/).filter(Boolean);
  return parts.some(notTheirs) || parts.slice(0, -1).some((folder) => SKIPPED_FOLDERS.has(folder));
}

/** How many stats run at once: enough to hide each one's wait, few enough to keep the disk calm. */
const STATS_AT_ONCE = 32;

/** Each path's modification time, in order; null for a folder or a path that is gone. */
export async function fileTimes(paths: string[]): Promise<(number | null)[]> {
  const out: (number | null)[] = [];
  for (let j = 0; j < paths.length; j += STATS_AT_ONCE) {
    const stats = await Promise.all(
      // A file deleted after it was listed or noticed has no change left to note.
      paths.slice(j, j + STATS_AT_ONCE).map((p) => stat(p).catch(() => null))
    );
    out.push(...stats.map((s) => (s?.isFile() ? s.mtimeMs : null)));
  }
  return out;
}

/** Changed files, newest last; each `at` is the file's own modification time. */
export async function walkChanged(
  folders: string[],
  since: Date,
  limits: WalkLimits = WALK_LIMITS
): Promise<{ path: string; at: string }[]> {
  const started = Date.now();
  const cut = since.getTime();
  const out: { path: string; at: string }[] = [];
  const never = neverNoted();
  // One count per picked folder; every folder found below it counts against its own.
  const queue = folders.map((dir) => ({ root: { kept: 0 }, dir }));
  let entries = 0;
  for (let i = 0; i < queue.length; i++) {
    if (entries >= limits.entries || Date.now() - started >= limits.ms) break;
    const { root, dir } = queue[i];
    let listed: Dirent[];
    try {
      listed = await readdir(dir, { withFileTypes: true });
    } catch {
      // A folder that went away or that Windows will not list: the rest are still read.
      continue;
    }
    const files: string[] = [];
    for (const e of listed) {
      if (entries++ >= limits.entries) break;
      if (notTheirs(e.name)) continue;
      // Links and junctions are not followed, so the walk never loops or leaves the picked folder.
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(e.name) && !within(path, never)) queue.push({ root, dir: path });
      } else if (e.isFile()) files.push(path);
    }
    (await fileTimes(files)).forEach((t, k) => {
      if (t === null || t < cut || root.kept >= limits.perFolder) return;
      root.kept++;
      out.push({ path: files[k], at: new Date(t).toISOString() });
    });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
