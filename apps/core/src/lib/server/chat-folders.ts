import { revokeWorkerPermissions } from './live/worker-grants.ts';
import {
  cancelOwned,
  chatFamily,
  deleteFamily,
  archiveFamily,
  restoreFamily
} from './workflows/cascade.ts';
import { githubKey } from './live/github-profile.ts';
// Looking after many chats at once (select chats in the sidebar to delete,
// archive or file them). A chat can be archived (tucked away, still found by search) and can sit
// in one folder. Everything here takes many ids and says how many chats it changed, so the screen
// can say the number it acted on.
import { error } from '@sveltejs/kit';
import { APPLY_DEFAULTS, chatDefaults, checkDefaults, folderKey } from './folder-defaults.ts';
import type { ChatChoice, FolderDefaults } from '../chats/models.ts';
import { logApproval, logFolderModes } from './approval-history.ts';
import { sessionOf, setPreset, revokeMoved, revokeInherited } from './live/session.ts';
import { createHash, randomUUID } from 'node:crypto';
import { previewActive } from './live/dev-server.ts';
import { event } from './workflows/store-types.ts';
import { workers } from './workflows/active.ts';
import { memory, type Tx } from '@uuli/memory';
import {
  restartChats,
  chatListChanged,
  finishDeletedChats,
  stopChatSessions,
  stopChatWork,
  waiting
} from './chats.ts';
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
 * visible chats go with their workers and messages. Unrelated archived chats stay in the archive.
 */
export async function deleteFolder(
  id: string,
  opts: { chats?: 'keep' | 'delete' } = {}
): Promise<{ ok: boolean; deleted: number; released: number }> {
  const db = (await memory()).db;
  const detached: string[] = [];
  const gone: string[] = [];
  const done = await db.transaction(async (tx) => {
    if (opts.chats === 'delete') {
      const d = await tx.query<{ id: string }>(
        'select id from chats where folder_id = $1 and archived_at is null for update',
        [id]
      );
      gone.push(
        ...(await deleteFamily(
          tx,
          d.rows.map((r) => r.id)
        ))
      );
    }
    const kept = await tx.query<{ id: string; archived_at: string | null }>(
      `update chats set folder_id = null where folder_id = $1 returning id, archived_at`,
      [id]
    );
    detached.push(...kept.rows.map((r) => r.id));
    const released = kept.rows.filter((c) => !c.archived_at).length;
    const f = await tx.query<{ id: string }>(
      `delete from chat_folders where id = $1 returning id`,
      [id]
    );
    await tx.query('delete from settings where key=any($1::text[])', [
      [folderKey(id), githubKey(id), archiveFolderKey(id)]
    ]);
    return { ok: f.rows.length > 0, deleted: gone.length, released };
  });
  if (done.ok) revokeMoved([], [id]);
  await invalidateMoved(detached);
  await finishDeletedChats(gone);
  return done;
}

export const archiveFolderKey = (id: string) => 'archive-trash-worktrees:' + id;

// A stop is separate from deletion. A new worker, turn or session needs another review.
export async function familyStopToken(
  tx: Tx,
  ids: string[],
  operation: 'Archive' | 'Delete',
  lock = false
) {
  const { rows } = await tx.query<{ id: string; version: number }>(
    `select id,version from workflow_runs where parent_chat_id=any($1::text[])
      and status not in ('completed','failed','cancelled') order by id ${lock ? 'for update' : ''}`,
    [ids]
  );
  const selected = new Set(ids);
  const turns = restartChats()
    .filter((t) => selected.has(t.chat))
    .map((t) => [t.chat, t.line, t.queued]);
  const previews = ids.filter(previewActive);
  if (!rows.length && !turns.length && !previews.length) return;
  const activity: string[] = [];
  if (rows.length) activity.push(rows.length === 1 ? '1 team run' : rows.length + ' team runs');
  if (turns.length) activity.push(turns.length === 1 ? '1 answer' : turns.length + ' answers');
  if (previews.length)
    activity.push(
      previews.length === 1 ? '1 chat with previews' : previews.length + ' chats with previews'
    );
  const token = createHash('sha256')
    .update(
      JSON.stringify([operation, ids, rows, turns, previews, ids.map((id) => sessionOf(id)?.id)])
    )
    .digest('hex');
  return { token, activity };
}

export async function stopForTreeReview(
  roots: string[],
  token: string,
  operation: 'Archive' | 'Delete'
) {
  const { db } = await memory();
  const family = await db.transaction(async (tx) => {
    const family = await chatFamily(
      tx,
      roots,
      operation === 'Archive' ? 'archive' : 'delete',
      true
    );
    if (token !== (await familyStopToken(tx, family.ids, operation, true))?.token)
      error(409, 'The selected work changed. Review the chats again.');
    const sessions = family.ids.filter((id) => sessionOf(id));
    for (const run of await cancelOwned(tx, family.ids))
      await event(tx, run.id, 'cancelled', { reason: 'cleanup' });
    return { ...family, sessions };
  });
  await stopChatWork(family.ids, { keepHistory: true });
  for (const chat of family.sessions) await logApproval(chat, 'work-session', 'revoked', 'session');
  await (await import('./workflows/input.ts')).restoreWorkflowInputs(db);
  chatListChanged();
  // Closing a provider may still be finishing a checkpoint or a worker snapshot.
  // A checkout that stays busy remains locked during cleanup.
  const until = performance.now() + 3000;
  while (
    family.ids.some((id) => waiting(id).thinking || workers.has(id)) &&
    performance.now() < until
  )
    await new Promise((resolve) => setTimeout(resolve, 20));
  return family;
}

/** Archives chats: they leave the main list and stay searchable. Returns how many changed. */
export async function archiveChats(ids: unknown): Promise<number> {
  const list = idsOf(ids);
  if (!list.length) return 0;
  const { db } = await memory();
  const archived = await db.transaction((tx) => archiveFamily(tx, list));
  if (archived.ids.length) {
    await (await import('./coordination.ts')).invalidateCoordination(archived.ids);
    // Invalidate grants issued by parent chats without discarding their own pending messages.
    (await import('./live/checkpoints.ts')).scheduleCheckpointPrune();
    const { closeChatPermits } = await import('./ai/permits.ts');
    const { clearOffers } = await import('./live/session.ts');
    const { forgetQuestions } = await import('./ai/recovery.ts');
    for (const id of archived.ids) {
      closeChatPermits(id);
      clearOffers(id);
      await forgetQuestions(id);
    }
    revokeWorkerPermissions(archived.ids);
    (await import('./workflows/wakeups.ts')).cancelParentWakes(archived.ids);
    await stopChatSessions(archived.ids);
    await stopChatWork(archived.handoffs);
    await (await import('./workflows/input.ts')).restoreWorkflowInputs(db);
  }
  return archived.ids.length;
}

/** Brings chats back from the archive, each to the folder it was in. Returns how many changed. */
export async function unarchiveChats(ids: unknown): Promise<number> {
  const list = idsOf(ids);
  if (!list.length) return 0;
  const { db } = await memory();
  const count = await db.transaction((tx) => restoreFamily(tx, list));
  if (count) await (await import('./workflows/input.ts')).restoreWorkflowInputs(db);
  return count;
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
    const owned = await chatFamily(tx, moved, 'move');
    const family = await tx.query<{ id: string; context: string | null }>(
      'select id,context from chats where id=any($1::text[]) and folder_id is distinct from $2 order by id for update',
      [owned.ids, folder]
    );
    // Moving an archived parent also brings back workers archived with it.
    // Check ownership before moving anything across folder boundaries.
    await restoreFamily(tx, moved);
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
      await tx.query('update chats set folder_id=$2, interacted=true where id=any($1::text[])', [
        relocated,
        folder
      ]);
    }
    // Only explicitly selected chats adopt new folder settings.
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
  if (count && (selected || relocated.length)) {
    const moved = selected ? [...list, ...relocated] : relocated;
    revokeMoved(moved);
    await invalidateMoved(moved);
  }
  record('chat.move', { outcome: count === null ? 'missing-folder' : 'moved' });
  // A folder move never grants permissions to an already open checkout.
  const next = selected?.choice;
  for (const id of changes.keys()) {
    const s = sessionOf(id);
    if (s?.preset && (s.preset.profile !== next?.profile || s.preset.mode !== next?.mode))
      setPreset(id, s.id, '');
  }
  if (count) chatListChanged();
  await logFolderModes(changes, next);
  return count;
}

/**
 * Deletes the chats named, with their workers and messages, and the folders named. A chat left in a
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
  const detached: string[] = [];
  const deleted: string[] = [];
  const done = await db.transaction(async (tx) => {
    deleted.push(...(await deleteFamily(tx, list)));
    if (gone.length)
      await tx.query('delete from settings where key=any($1::text[])', [
        [...gone.map(folderKey), ...gone.map(githubKey), ...gone.map(archiveFolderKey)]
      ]);
    if (!gone.length) return { chats: deleted.length, folders: 0 };
    const kept = await tx.query<{ id: string }>(
      `update chats set folder_id = null where folder_id = any($1::text[]) returning id`,
      [gone]
    );
    detached.push(...kept.rows.map((r) => r.id));
    const f = await tx.query<{ id: string }>(
      `delete from chat_folders where id = any($1::text[]) returning id`,
      [gone]
    );
    return { chats: deleted.length, folders: f.rows.length };
  });
  if (done.folders) revokeMoved([], gone);
  await invalidateMoved(detached);
  await finishDeletedChats(deleted);
  return done;
}

async function invalidateMoved(ids: string[]) {
  if (!ids.length) return;
  await (await import('./coordination.ts')).invalidateCoordination(ids);
}
