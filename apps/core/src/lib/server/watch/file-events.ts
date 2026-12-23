// Files changed between sweeps on Windows, from the system's change notices: one recursive
// `fs.watch` per picked folder records changed paths, and the sweep stats only those (names and
// dates, never contents). The walk in `changed.ts` misses deep changes past its caps.
//
// A folder is walked instead when its notices may not cover the whole stretch: no watcher, a
// watcher started after `since`, a notice without a name (buffer overflow), a full set, or the
// folder deleted or replaced (a watcher on a deleted folder hears nothing, even once remade).
import { statSync, watch, type FSWatcher } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { os } from '@uuli/platform';
import { fileTimes, neverNoted, skippedPath, walkChanged, within, WALK_LIMITS } from './changed.ts';

/** Paths held between two sweeps, across all folders: about half a megabyte at most. */
export const MAX_NOTICED = 5_000;

export interface Notices {
  /** One watcher per picked folder, with the time it started and which folder it watches. */
  watchers: Map<string, { watcher: FSWatcher; since: number; folder: string }>;
  /** Paths changed since the last sweep, relative to their picked folder. */
  noticed: Map<string, Set<string>>;
  /** Folders to walk at the next sweep: a notice came without a name, or the set was full. */
  lost: Set<string>;
  /** Notices dropped because the set was full, since the last sweep. */
  dropped: number;
  /** What a notice calls; replaced on each module load, so a watcher runs the newest code. */
  record?: (folder: string, name: string | null) => void;
}

// On globalThis so a `vite dev` reload finds the watchers open instead of opening a second set.
const g = globalThis as unknown as { uuliFileNotices?: Notices };
const held = (): Notices =>
  (g.uuliFileNotices ??= { watchers: new Map(), noticed: new Map(), lost: new Set(), dropped: 0 });
held().record = (folder, name) => notice(held(), folder, name);

/** One change notice for a path inside `folder`, kept unless it is one the walk would skip. */
export function notice(n: Notices, folder: string, name: string | null) {
  if (name === null) {
    n.lost.add(folder);
    return;
  }
  if (skippedPath(name) || within(join(folder, name), neverNoted())) return;
  const set = n.noticed.get(folder) ?? new Set<string>();
  if (set.has(name)) return;
  let total = 0;
  for (const s of n.noticed.values()) total += s.size;
  if (total >= MAX_NOTICED) {
    n.dropped++;
    n.lost.add(folder);
    return;
  }
  set.add(name);
  n.noticed.set(folder, set);
}

/** Which picked folders the sweep reads from notices, and which it walks. */
export function plan(n: Notices, folders: string[], since: Date) {
  const fromNotices: string[] = [];
  const walk: string[] = [];
  for (const f of folders) {
    const w = n.watchers.get(f);
    if (w && w.since <= since.getTime() && !n.lost.has(f)) fromNotices.push(f);
    else walk.push(f);
  }
  return { fromNotices, walk };
}

/** Which folder is at `path` (file id and birth time), so a remade folder is told apart. */
function folderAt(path: string): string | null {
  try {
    const s = statSync(path, { bigint: true });
    return s.isDirectory() ? `${s.ino}:${s.birthtimeNs}` : null;
  } catch {
    return null;
  }
}

/** Closes each watcher whose folder is gone or was replaced, so that folder is walked instead. */
function dropReplaced(n: Notices) {
  for (const [f, w] of n.watchers)
    if (folderAt(f) !== w.folder) {
      console.warn('uuli: a picked folder was deleted or replaced; walking it');
      w.watcher.close();
      n.watchers.delete(f);
    }
}

/** One watcher for each picked folder, and none for a folder no longer picked. */
function keepWatching(n: Notices, folders: string[]) {
  for (const [f, w] of n.watchers)
    if (!folders.includes(f)) {
      w.watcher.close();
      n.watchers.delete(f);
    }
  for (const f of folders) {
    if (n.watchers.has(f)) continue;
    const folder = folderAt(f);
    if (!folder) continue;
    let watcher: FSWatcher;
    try {
      // Not persistent: an open watcher never keeps the app from quitting.
      watcher = watch(f, { recursive: true, persistent: false }, (_kind, name) =>
        g.uuliFileNotices?.record?.(f, name)
      );
    } catch {
      // A folder that is gone or that Windows will not watch: it is walked each sweep instead.
      continue;
    }
    watcher.on('error', (e: NodeJS.ErrnoException) => {
      // The folder is walked until the next sweep starts a new watcher for it.
      console.warn(`uuli: stopped watching a picked folder (${e.code ?? 'error'}); walking it`);
      watcher.close();
      if (n.watchers.get(f)?.watcher === watcher) n.watchers.delete(f);
    });
    n.watchers.set(f, { watcher, since: Date.now(), folder });
  }
}

/** Closes every watcher and forgets what they noticed: collecting stopped or a breather began. */
export function stopFileNotices() {
  const n = g.uuliFileNotices;
  if (!n) return;
  for (const w of n.watchers.values()) w.watcher.close();
  n.watchers.clear();
  n.noticed.clear();
  n.lost.clear();
  n.dropped = 0;
}

/**
 * Files changed in `folders` since `since`, off the Mac: from notices where they cover the
 * stretch, else by the walk. Also starts the watchers for the next sweep. Newest last.
 */
export async function changedOffMac(
  folders: string[],
  since: Date
): Promise<{ path: string; at: string }[]> {
  const n = held();
  const watching = os === 'win32';
  // A picked folder inside one never noted is neither watched nor walked.
  const never = neverNoted();
  const picked: string[] = [];
  for (const folder of folders) {
    if (within(folder, never)) continue;
    // A saved selection can be replaced by a link between sweeps.
    if (os === 'linux' && (await realpath(folder).catch(() => null)) !== resolve(folder)) continue;
    picked.push(folder);
  }
  if (watching) dropReplaced(n);
  const { fromNotices, walk } = watching
    ? plan(n, picked, since)
    : { fromNotices: [], walk: picked };
  const paths = fromNotices.map((f) => [...(n.noticed.get(f) ?? [])].map((p) => join(f, p)));
  if (n.dropped)
    console.warn(`uuli: ${n.dropped} file change notices did not fit; those folders were walked`);
  n.noticed.clear();
  n.lost.clear();
  n.dropped = 0;
  if (watching) keepWatching(n, picked);

  const cut = since.getTime();
  const out: { path: string; at: string }[] = [];
  for (const list of paths) {
    let kept = 0;
    (await fileTimes(list)).forEach((t, k) => {
      if (t === null || t < cut || kept >= WALK_LIMITS.perFolder) return;
      kept++;
      out.push({ path: list[k], at: new Date(t).toISOString() });
    });
  }
  out.push(...(await walkChanged(walk, since)));
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
