// Small file-system helpers that read names and metadata only, never contents.
import type { Dirent, Stats } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { MissedWhy } from '@uuli/contract';
import { isDenied } from '@uuli/platform';

export { isDenied };

/** Why a folder could not be listed. */
export type ListFailure = 'denied' | 'missing' | 'other';

/**
 * What a failed read leaves unread, for `ScanContext.missed`: nothing when the thing is not
 * there, since a folder or database that does not exist holds nothing to miss.
 */
export function missedWhy(failure: ListFailure): MissedWhy | null {
  return failure === 'missing' ? null : failure === 'denied' ? 'denied' : 'unreadable';
}

/** What a program that gave no answer leaves unread: it ran out of time, or it failed. */
export function ranMissed(r: { timedOut: boolean }): MissedWhy {
  return r.timedOut ? 'timeout' : 'unreadable';
}

export type ListResult = { ok: true; entries: Dirent[] } | { ok: false; reason: ListFailure };

/**
 * A scanner's skip message when none of the picked folders could be listed. A folder that does not
 * exist (on Windows, often a Desktop that OneDrive moved) is said so, apart from one Uuli may not read.
 */
export function noFolderRead(failures: ListFailure[]): string {
  const missing = failures.filter((f) => f === 'missing').length;
  if (missing === 0) return 'None of the picked folders could be read';
  if (missing === failures.length)
    return missing === 1
      ? 'The picked folder does not exist'
      : `None of the ${missing} picked folders exist`;
  return `None of the picked folders could be read, and ${missing} of them ${missing === 1 ? 'does' : 'do'} not exist`;
}

/**
 * The log line for `count` of `what` a reader did not open because of the cloud check. When the
 * check itself failed (`cloudOnly` answers `failed`), every path was put aside unlooked at, so
 * the line says the check failed rather than that they are kept only in the cloud.
 */
export function cloudNotRead(
  what: string,
  count: number,
  { checkFailed = false }: { checkFailed?: boolean } = {}
): string {
  return checkFailed
    ? `Could not check which ${what} are kept only in the cloud, so ${fmt(count)} were not read`
    : `${fmt(count)} ${what} kept only in the cloud were not read`;
}

export async function list(dir: string): Promise<ListResult> {
  try {
    return { ok: true, entries: await readdir(dir, { withFileTypes: true }) };
  } catch (err) {
    if (isDenied(err)) return { ok: false, reason: 'denied' };
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, reason: 'missing' };
    return { ok: false, reason: 'other' };
  }
}

/** Entry names in a folder, or [] when it cannot be read. */
export async function names(dir: string): Promise<string[]> {
  const r = await list(dir);
  return r.ok ? r.entries.map((e) => e.name) : [];
}

export async function statOrNull(path: string): Promise<Stats | null> {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

export async function isDir(path: string): Promise<boolean> {
  return (await statOrNull(path))?.isDirectory() ?? false;
}

export async function exists(path: string): Promise<boolean> {
  return (await statOrNull(path)) !== null;
}

/**
 * "~/Downloads/x.pdf" for paths under home, the path itself otherwise. Windows paths keep
 * their own separator: "~\Downloads\x.pdf".
 */
export function tildePath(path: string, home: string): string {
  if (path === home) return '~';
  const next = path[home.length];
  return path.startsWith(home) && (next === '/' || next === sep)
    ? '~' + path.slice(home.length)
    : path;
}

export function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  // On Windows "~\Documents" works as well as "~/Documents".
  return path.startsWith('~/') || path.startsWith(`~${sep}`) ? join(home, path.slice(2)) : path;
}

export const DAY_MS = 86_400_000;

export function fmt(n: number): string {
  return n.toLocaleString('en-US');
}
