// "Titles and dates only" for a picked folder (docs/decisions/2026-12-07_held-never-missing.md):
// Uuli lists its files by name and date and never opens them. The scan reads no text there
// (`@uuli/funnel` `inTitlesOnly`), the writing study skips it, a chat's file tools list it but never
// open a file in it (`live/scope.ts` `titlesOnlyAt`), and setting the mode drops what was kept
// from it before: its documents' passages and the user's writing from its files.
import { isAbsolute, join, resolve } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { inTitlesOnly } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { NO_HOME, readHome } from './homes.ts';

/** A picked folder as Settings shows it: its path as saved and whether only titles are read. */
export interface FolderMode {
  path: string;
  titlesOnly: boolean;
}

/** A saved folder as an absolute path: `~/` is the home this copy reads. */
export function absoluteFolder(folder: string, home: string): string | null {
  const f = folder.trim();
  const written = f === '~' ? home : f.startsWith('~/') ? join(home, f.slice(2)) : f;
  return written && isAbsolute(written) ? resolve(written) : null;
}

/** The folders set to titles and dates only, as absolute paths. */
export function titlesOnlyFolders(
  access: Pick<AccessChoice, 'titlesOnly'> | null,
  home = readHome() ?? NO_HOME
): string[] {
  return (access?.titlesOnly ?? []).flatMap((f) => absoluteFolder(f, home) ?? []);
}

/** Each picked folder and its mode, in the order the user picked them. */
export async function folderModes(): Promise<FolderMode[]> {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  const closed = new Set(access?.titlesOnly ?? []);
  return (access?.folders ?? []).map((path) => ({ path, titlesOnly: closed.has(path) }));
}

/** What setting a folder to titles only took from memory, by place. */
export interface FolderDropped {
  passages: number;
  writing: number;
}

/**
 * Sets one picked folder to titles and dates only, or back to reading its contents. Only a folder
 * the user picked can be set. Turning the mode on drops at once what was kept of its files' text.
 * Turning it off reads nothing now: the next scan reads the text again.
 */
export async function setTitlesOnly(
  folder: string,
  on: boolean
): Promise<{ ok: true; dropped: FolderDropped } | { ok: false; why: 'not-picked' }> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.folders.includes(folder)) return { ok: false, why: 'not-picked' };
  const now = new Set(access.titlesOnly ?? []);
  if (on) now.add(folder);
  else now.delete(folder);
  // Only this field, so a save of another switch at the same moment is never written over.
  await mem.mergeSetting('access', {
    titlesOnly: access.folders.filter((f) => now.has(f))
  });
  const dropped = on ? await dropFolderText(folder) : { passages: 0, writing: 0 };
  return { ok: true, dropped };
}

/**
 * Drops what Uuli kept of the text of files in `folder`: the passages of its documents (found by
 * the scanned item each passage came from, whose path the log holds) and the user's own writing
 * from its files (kept under each file's path).
 */
export async function dropFolderText(folder: string): Promise<FolderDropped> {
  const home = readHome() ?? NO_HOME;
  const root = absoluteFolder(folder, home);
  if (!root) return { passages: 0, writing: 0 };
  const mem = await memory();
  // A scanned document's event names its item by id and its path from the home (`~/…`).
  const docs = await mem.db.query<{ id: string; key: string }>(
    `select distinct body->>'itemId' as id, body->'item'->>'key' as key from events
     where body ? 'itemId' and body->'item'->>'kind' = 'doc'`
  );
  const items = docs.rows
    .filter((d) => d.id && d.key && inTitlesOnly(absoluteFolder(d.key, home) ?? '', [root]))
    .map((d) => d.id);
  const passages = items.length
    ? ((
        await mem.db.query(`delete from passages where source = 'files' and item = any($1)`, [
          items
        ])
      ).affectedRows ?? 0)
    : 0;
  const writing =
    (
      await mem.db.query(
        `delete from writing where conversation = $1 or starts_with(conversation, $2)`,
        [root, root.endsWith('/') ? root : `${root}/`]
      )
    ).affectedRows ?? 0;
  return { passages, writing };
}
