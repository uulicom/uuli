// Where the user keeps code: walk the home folder a few levels down for git repositories and
// offer the top-level folders that hold them. On Windows each fixed drive's root is walked first.
// The walk never holds the server's thread, and never opens a folder macOS would ask about
// (`folder-access.ts`): the access screen must not raise a question the person did not expect.
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { os, powershellJson } from '@uuli/platform';
import { readableNow } from './folder-access.ts';
import { limitedToHome, NO_HOME, readHome } from './homes.ts';

/**
 * Folders never worth walking: system data, media libraries, caches, the Trash. AppData (whose
 * Temp holds repositories programs cloned) is skipped on Windows only.
 */
const SKIP = new Set([
  ...(os === 'win32' ? ['AppData'] : []),
  'Library',
  'Applications',
  'Movies',
  'Music',
  'Pictures',
  'Public',
  'node_modules',
  'target',
  'build',
  'dist',
  'vendor',
  'Pods',
  'DerivedData',
  '.Trash'
]);

/**
 * What Windows keeps at a drive's root, skipped only there. Users holds the home folder, walked
 * anyway; names starting with `$` are skipped too.
 */
const DRIVE_SKIP = new Set([
  'Windows',
  'Program Files',
  'Program Files (x86)',
  'ProgramData',
  'Users',
  'System Volume Information',
  'Recovery',
  'PerfLogs'
]);

/** The whole search, home and drives, stops after this long. */
const BUDGET_MS = 3000;

export interface CodeFolder {
  name: string;
  path: string;
  repos: number;
}

const DRIVES_SCRIPT =
  "ConvertTo-Json -Compress -InputObject @([IO.DriveInfo]::GetDrives() | Where-Object DriveType -eq 'Fixed' | ForEach-Object Name)";

/**
 * The roots of this PC's fixed drives, never a network or removable one, which could stall the
 * walk. Empty off Windows or when PowerShell does not answer in time.
 */
export async function fixedDrives(timeoutMs: number): Promise<string[]> {
  if (os !== 'win32' || timeoutMs <= 0) return [];
  const names = await powershellJson(DRIVES_SCRIPT, timeoutMs);
  return Array.isArray(names)
    ? names.filter((n): n is string => typeof n === 'string' && /^[A-Z]:\\$/i.test(n))
    : [];
}

/**
 * A folder to walk: the home folder or a drive's root (`drive`), until `until` (epoch ms).
 * `skip` names folders never opened.
 */
export interface Base {
  path: string;
  drive: boolean;
  until: number;
  skip?: (dir: string) => boolean;
}

/** A folder's entries, or null when it cannot be read or does not answer by `until`. */
async function entriesOf(dir: string, until: number): Promise<Dirent[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), until - Date.now())));
  try {
    return await Promise.race([readdir(dir, { withFileTypes: true }).catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Folders under each base that hold git repositories, by how many. */
export async function codeFoldersUnder(bases: Base[], maxDepth = 4): Promise<CodeFolder[]> {
  const counts = new Map<string, number>();
  const walk = async (
    { path: base, drive, until, skip }: Base,
    dir: string,
    depth: number
  ): Promise<void> => {
    // A full walk of a large home folder must never hold up the access screen.
    if (Date.now() > until || skip?.(dir)) return;
    const entries = await entriesOf(dir, until);
    if (!entries) return;
    if (entries.some((e) => e.name === '.git')) {
      const top = relative(base, dir).split(sep)[0];
      if (top) counts.set(join(base, top), (counts.get(join(base, top)) ?? 0) + 1);
      return; // A repository's own folders are not walked further.
    }
    if (depth >= maxDepth) return;
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      if (e.name.startsWith('.') || SKIP.has(e.name) || e.name.endsWith('.app')) continue;
      // Parallels exposes host folders under the fixed drive's Mac directory.
      if (
        drive &&
        depth === 0 &&
        (DRIVE_SKIP.has(e.name) || e.name.toLowerCase() === 'mac' || e.name.startsWith('$'))
      )
        continue;
      await walk({ path: base, drive, until, skip }, join(dir, e.name), depth + 1);
    }
  };
  for (const b of bases) await walk(b, b.path, 0);
  return (
    [...counts.entries()]
      .map(([path, repos]) => ({ name: basename(path), path, repos }))
      // Most repositories first, ties by name ignoring case, so every system gives the same order.
      .sort(
        (a, b) => b.repos - a.repos || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })
      )
  );
}

let cache: { at: number; key: string; folders: CodeFolder[] } | null = null;
let walking: Promise<CodeFolder[]> | null = null;

/** Desktop, Documents and Downloads as the walk may open them now: only once macOS allowed each. */
async function closedNow(home: string): Promise<string[]> {
  const guarded = ['Desktop', 'Documents', 'Downloads'].map((n) => join(home, n));
  const open = new Set(await readableNow(guarded));
  return guarded.filter((g) => !open.has(g));
}

async function walkEverywhere(closed: string[]): Promise<CodeFolder[]> {
  const deadline = Date.now() + BUDGET_MS;
  // PowerShell and the drives' roots get a second each before the home folder, which can take
  // the whole budget.
  const drives = limitedToHome() ? [] : await fixedDrives(1000);
  const rootsUntil = Math.min(deadline, Date.now() + 1000);
  const skip = (dir: string) => closed.includes(dir);
  return codeFoldersUnder([
    ...drives.map((path) => ({ path, drive: true, until: rootsUntil })),
    { path: readHome() ?? NO_HOME, drive: false, until: deadline, skip }
  ]);
}

/**
 * This computer's code folders. Callers during a walk share it; `walk` is a test stand-in. A
 * guarded folder allowed since the last walk walks again.
 */
export async function findCodeFolders(
  walk: (closed: string[]) => Promise<CodeFolder[]> = walkEverywhere
): Promise<CodeFolder[]> {
  const closed = await closedNow(readHome() ?? NO_HOME);
  const key = JSON.stringify([readHome(), limitedToHome(), closed]);
  if (cache && cache.key === key && Date.now() - cache.at < 10 * 60_000) return cache.folders;
  walking ??= walk(closed)
    .then((folders) => {
      cache = { at: Date.now(), key, folders };
      return folders;
    })
    .finally(() => {
      walking = null;
    });
  return walking;
}
