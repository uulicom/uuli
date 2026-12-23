import { githubKey } from './live/github-profile.ts';
// Looking after many chats at once (select chats in the sidebar to delete,
// archive or file them). A chat can be archived (tucked away, still found by search) and can sit
// in one folder. Everything here takes many ids and says how many chats it changed, so the screen
// can say the number it acted on.
import { error } from '@sveltejs/kit';
import {
  APPLY_DEFAULTS,
  chatDefaults,
  checkDefaults,
  folderKey,
  connectorKey,
  isolationKey,
  previousTreesKey,
  treeKey,
  projectKey
} from './folder-defaults.ts';
import type { ChatChoice, FolderDefaults } from '../chats/models.ts';
import { logFolderModes } from './approval-history.ts';
import { sessionOf, setPreset, revokeMoved, revokeInherited } from './live/session.ts';
import { chatChoiceKey } from './chat-models.ts';
import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import { finishDeletedChats, waiting } from './chats.ts';
import { ACTIVE_MOVE, hasSeparateWorker, WORKER_MOVE } from '../chats/chat-move.ts';
import { record } from './diagnostics.ts';

export interface ChatFolder {
  id: string;
  name: string;
  position: number;
  parent_id: string | null;
  created_at: string;
  /** The chats in it that are not archived: the ones the list shows under it. */
  count: number;
}

/** The longest folder name kept. */
export const FOLDER_NAME_MAX = 60;
/** The most ids one request may name. */
export const BULK_MAX = 1000;

const nameOf = (name: unknown): string =>
  typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, FOLDER_NAME_MAX) : '';

/** Ids as sent, with anything that is not a plain id dropped and repeats removed. */
const idsOf = (ids: unknown): string[] =>
  Array.isArray(ids)
    ? [...new Set(ids.filter((i): i is string => typeof i === 'string' && i.length > 0))].slice(
        0,
        BULK_MAX
      )
    : [];

/** Every folder, in the order they were made, with how many chats each shows. */
export async function listFolders(): Promise<ChatFolder[]> {
  const r = await (
    await memory()
  ).db.query<ChatFolder>(
    `select f.*, (select count(*)::int from chats c where c.folder_id = f.id and c.archived_at is null) as count
     from chat_folders f order by f.position, f.created_at`
  );
  return r.rows;
}

/** A new folder at the end. Null when the name is empty. */
export async function createFolder(
  name: unknown,
  parent: string | null = null,
  initial?: FolderDefaults
): Promise<ChatFolder | null> {
  const n = nameOf(name);
  if (!n) return null;
  const id = randomUUID();
  const defaults = initial ? await checkDefaults(initial, id) : undefined;
  const created = await (
    await memory()
  ).db.transaction(async (tx) => {
    const r = await tx.query<ChatFolder>(
      `insert into chat_folders (id, name, position, parent_id)
     select $1, $2, (select coalesce(max(position), 0) + 1 from chat_folders), $3::text
     where $3::text is null or exists(select 1 from chat_folders where id=$3)
     returning *, 0 as count`,
      [id, n, parent]
    );
    if (defaults && r.rows.length)
      await tx.query('insert into settings(key,value) values ($1,$2::jsonb)', [
        folderKey(id),
        JSON.stringify(defaults)
      ]);
    return r.rows[0] ?? null;
  });
  if (created && defaults?.choice) await logFolderModes(new Map([[null, null]]), defaults.choice);
  return created;
}

// Lock in stable order so simultaneous reciprocal moves cannot form a cycle.
export async function moveFolder(id: string, parent: string | null): Promise<boolean> {
  const db = (await memory()).db;
  const moved = await db.transaction(async (tx) => {
    const { rows } = await tx.query<Pick<ChatFolder, 'id' | 'parent_id'>>(
      'select id,parent_id from chat_folders order by id for update'
    );
    const parents = new Map(rows.map((row) => [row.id, row.parent_id]));
    if (!parents.has(id)) return false;
    const seen = new Set([id]);
    for (let at = parent; at !== null; at = parents.get(at) ?? null) {
      if (seen.has(at) || !parents.has(at)) return false;
      seen.add(at);
    }
    await tx.query('update chat_folders set parent_id=$2 where id=$1', [id, parent]);
    return true;
  });
  if (moved) revokeInherited(id);
  return moved;
}

/** A folder's new name. False when the name is empty or the folder is gone. */
export async function renameFolder(id: string, name: unknown): Promise<boolean> {
  const n = nameOf(name);
  if (!n) return false;
  const r = await (
    await memory()
  ).db.query(`update chat_folders set name = $2 where id = $1`, [id, n]);
  return (r.affectedRows ?? 0) > 0;
}

/**
 * Deletes a folder. Its chats go back to the main list, unless `chats` is 'delete': then the
 * chats the list shows under it are deleted with their messages. An archived chat that was in it
 * stays in the archive either way.
 */
export async function deleteFolder(
  id: string,
  opts: { chats?: 'keep' | 'delete' } = {}
): Promise<{ ok: boolean; deleted: number; released: number }> {
  const db = (await memory()).db;
  const gone: string[] = [];
  const done = await db.transaction(async (tx) => {
    if (opts.chats === 'delete') {
      const d = await tx.query<{ id: string }>(
        `delete from chats where folder_id = $1 and archived_at is null returning id`,
        [id]
      );
      gone.push(...d.rows.map((r) => r.id));
      await tx.query(
        "update settings set value=value - $1::text[] where (key like 'file-saving:%' or key like 'web-pages:%') and value ?| $1::text[]",
        [gone.map((id) => 'chat:' + id)]
      );
    }
    const kept = await tx.query<{ archived_at: string | null }>(
      `update chats set folder_id = null where folder_id = $1 returning archived_at`,
      [id]
    );
    const released = kept.rows.filter((c) => !c.archived_at).length;
    const f = await tx.query<{ id: string }>(
      `delete from chat_folders where id = $1 returning id`,
      [id]
    );
    await tx.query('delete from settings where key=any($1::text[])', [
      [
        folderKey(id),
        githubKey(id),
        ...gone.flatMap((id) => [
          chatChoiceKey(id),
          projectKey(id),
          isolationKey(id),
          connectorKey(id),
          previousTreesKey(id),
          treeKey(id),
          'github-watch:' + id,
          'linked-pulls:' + id
        ])
      ]
    ]);
    return { ok: f.rows.length > 0, deleted: gone.length, released };
  });
  if (done.ok) revokeMoved([], [id]);
  await finishDeletedChats(gone);
  return done;
}

/** Archives chats: they leave the main list and stay searchable. Returns how many changed. */
export async function archiveChats(ids: unknown): Promise<number> {
  const list = idsOf(ids);
  if (!list.length) return 0;
  const { db } = await memory();
  const r = await db.query<{ id: string }>(
    `update chats set archived_at = now() where id = any($1::text[]) and archived_at is null returning id`,
    [list]
  );
  if (r.rows.length) await (await import('./workflows/input.ts')).restoreWorkflowInputs(db);
  return r.rows.length;
}

/** Brings chats back from the archive, each to the folder it was in. Returns how many changed. */
export async function unarchiveChats(ids: unknown): Promise<number> {
  const list = idsOf(ids);
  if (!list.length) return 0;
  const { db } = await memory();
  const r = await db.query<{ id: string }>(
    `update chats set archived_at = null where id = any($1::text[]) and archived_at is not null returning id`,
    [list]
  );
  if (r.rows.length) await (await import('./workflows/input.ts')).restoreWorkflowInputs(db);
  return r.rows.length;
}

/**
 * Moves chats into a folder, or out of any folder with null. A chat moved from the archive comes
 * back with it. Returns how many chats are now there, or null when the folder does not exist.
 */
export async function moveChats(
  ids: unknown,
  folder: string | null,
  apply?: unknown
): Promise<number | null> {
  const list = idsOf(ids);
  const db = (await memory()).db;
  const selected = apply === undefined ? undefined : await checkDefaults(apply);
  if (selected && !folder) error(400);
  const changes = new Map<string, ChatChoice | null>();
  const relocated: string[] = [];
  const count = await db.transaction(async (tx) => {
    if (folder !== null) {
      const f = await tx.query<{ matches: boolean }>(
        'select s.value @> $3::jsonb as matches from chat_folders f left join settings s on s.key=$2 where f.id=$1',
        [
          folder,
          folderKey(folder),
          JSON.stringify(selected, (key, value) =>
            key === 'effort' && value === '' ? undefined : value
          ) ?? '{}'
        ]
      );
      if (!f.rows.length) return null;
      if (selected && !f.rows[0].matches) error(409, 'The folder settings changed.');
    }
    if (!list.length) return 0;
    // Lock parents before looking for workers. A launch checks the same rows before attaching.
    const { rows } = await tx.query<{ id: string; context: string | null }>(
      'select id,context from chats where id=any($1::text[]) order by id for update',
      [list]
    );
    if (hasSeparateWorker(rows)) {
      record('chat.move', { outcome: 'separate-worker' });
      error(409, WORKER_MOVE);
    }
    const moved = rows.map((c) => c.id);
    const family = await tx.query<{ id: string; context: string | null }>(
      `with recursive family(id) as (
         select id from chats where id=any($1::text[])
         union
         select c.id from chats c join family f on c.context='handoff:'||f.id
       )
       select id,context from chats where id in (select id from family)
         and folder_id is distinct from $2 order by id for update`,
      [moved, folder]
    );
    relocated.push(...family.rows.map((c) => c.id));
    if (relocated.length) {
      const active = await tx.query(
        `select 1 from workflow_runs where parent_chat_id=any($1::text[])
           and status not in ('completed','failed','cancelled') limit 1`,
        [relocated]
      );
      if (
        active.rows.length ||
        family.rows.some((c) => c.context?.startsWith('handoff:') && waiting(c.id).thinking)
      ) {
        record('chat.move', { outcome: 'active' });
        error(409, ACTIVE_MOVE);
      }
      await tx.query('update workflow_runs set folder_id=$2 where parent_chat_id=any($1::text[])', [
        relocated,
        folder
      ]);
      await tx.query('update chats set folder_id=$2 where id=any($1::text[])', [relocated, folder]);
    }
    // Only explicitly selected chats leave the archive or adopt new folder settings.
    await tx.query(
      'update chats set archived_at=null where id=any($1::text[]) and archived_at is not null',
      [moved]
    );
    if (selected) {
      if (selected.choice) {
        const old = await tx.query<{ id: string; choice: ChatChoice | null }>(
          "select id, value as choice from unnest($1::text[]) as ids(id) left join settings on key='chat-model:' || id",
          [moved]
        );
        for (const { id, choice } of old.rows)
          if (selected.choice.mode || (choice?.mode && choice.profile !== selected.choice.profile))
            changes.set(id, choice);
      }
      await tx.query(APPLY_DEFAULTS, [moved, JSON.stringify(chatDefaults(selected))]);
    }
    return new Set([...moved, ...relocated]).size;
  });
  if (count && (selected || relocated.length))
    revokeMoved(selected ? [...list, ...relocated] : relocated);
  record('chat.move', { outcome: count === null ? 'missing-folder' : 'moved' });
  // A folder move never grants permissions to an already open checkout.
  const next = selected?.choice;
  for (const id of changes.keys()) {
    const s = sessionOf(id);
    if (s?.preset && (s.preset.profile !== next?.profile || s.preset.mode !== next?.mode))
      setPreset(id, s.id, '');
  }
  await logFolderModes(changes, next);
  return count;
}

/**
 * Deletes exactly the chats named, with their messages, and the folders named. A chat left in a
 * deleted folder goes back to the main list. Returns how many of each were deleted.
 */
export async function deleteChats(
  ids: unknown,
  folders: unknown = []
): Promise<{ chats: number; folders: number }> {
  const list = idsOf(ids);
  const gone = idsOf(folders);
  if (!list.length && !gone.length) return { chats: 0, folders: 0 };
  const db = (await memory()).db;
  const deleted: string[] = [];
  const done = await db.transaction(async (tx) => {
    // The messages go with their chat (`on delete cascade`), as they do for one chat.
    const c = list.length
      ? await tx.query<{ id: string }>(
          `delete from chats where id = any($1::text[]) returning id`,
          [list]
        )
      : { rows: [] };
    deleted.push(...c.rows.map((r) => r.id));
    await tx.query(
      "update settings set value=value - $1::text[] where (key like 'file-saving:%' or key like 'web-pages:%') and value ?| $1::text[]",
      [deleted.map((id) => 'chat:' + id)]
    );
    await tx.query('delete from settings where key=any($1::text[])', [
      [
        ...gone.map(folderKey),
        ...gone.map(githubKey),
        ...deleted.flatMap((id) => [
          chatChoiceKey(id),
          projectKey(id),
          isolationKey(id),
          connectorKey(id),
          previousTreesKey(id),
          treeKey(id),
          'github-watch:' + id,
          'linked-pulls:' + id
        ])
      ]
    ]);
    if (!gone.length) return { chats: c.rows.length, folders: 0 };
    await tx.query(`update chats set folder_id = null where folder_id = any($1::text[])`, [gone]);
    const f = await tx.query<{ id: string }>(
      `delete from chat_folders where id = any($1::text[]) returning id`,
      [gone]
    );
    return { chats: c.rows.length, folders: f.rows.length };
  });
  if (done.folders) revokeMoved([], gone);
  await finishDeletedChats(deleted);
  return done;
}
