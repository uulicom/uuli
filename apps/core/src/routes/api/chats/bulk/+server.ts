import { record } from '#lib/server/diagnostics.ts';
import { error, json } from '@sveltejs/kit';
import { chatFamily } from '#lib/server/workflows/cascade.ts';
import { memory } from '@uuli/memory';
import { logApproval } from '#lib/server/approval-history.ts';
import { workers as activeWorkers } from '#lib/server/workflows/active.ts';
import {
  archiveFolderKey,
  BULK_MAX,
  familyStopToken,
  stopForTreeReview
} from '#lib/server/chat-folders.ts';
import { reviewChatTrees, cleanChatTree } from '#lib/server/live/worktree.ts';
import { finishWorkRequest, workRequest } from '#lib/server/live/work-wait.ts';
import { waiting } from '#lib/server/chats.ts';
import { archiveChats, deleteChats, moveChats, unarchiveChats } from '#lib/server/chat-folders.ts';

const archiveKey = 'archive-trash-worktrees';
async function archiveShortcut(key = archiveKey) {
  const value = await (await memory()).getSetting<unknown>(key);
  return { shortcut: value === true || value === 'permanent', permanent: value === 'permanent' };
}

async function archiveScope(ids: string[]) {
  const global = await archiveShortcut();
  if (global.shortcut) return global;
  const { rows } = await (
    await memory()
  ).db.query<{ folder_id: string | null; value: unknown }>(
    `select distinct c.folder_id,s.value from chats c
      left join settings s on s.key=$2::text || c.folder_id
      where c.id=any($1::text[])`,
    [ids, archiveFolderKey('')]
  );
  const archiveFolder = rows.length === 1 ? (rows[0].folder_id ?? undefined) : undefined;
  const permanent =
    rows.length > 0 && rows.every((row) => row.folder_id && row.value === 'permanent');
  if (permanent) return { archiveFolder, shortcut: true, permanent: true };
  const shortcut = rows.length > 0 && rows.every((row) => row.folder_id && row.value === true);
  return { archiveFolder, shortcut: shortcut || undefined };
}

/**
 * One action on many chats: { action, ids, folder?, folders? }.
 * 'archive' and 'unarchive' take `ids`. 'move' takes `ids` and `folder` (an id, or null for no
 * folder). 'delete' takes `ids` and, to delete folders with them, `folders`.
 * Answers with how many chats it changed: { ok, chats, folders? }.
 */
export async function POST({ request }) {
  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    days?: unknown;
    enabled?: unknown;
    confirmedPermanent?: unknown;
    scope?: unknown;
    mode?: unknown;
    operation?: unknown;
    token?: unknown;
    stop?: unknown;
    open?: unknown;
    name?: unknown;
    ids?: unknown;
    folder?: unknown;
    apply?: unknown;
    folders?: unknown;
  };
  if (!Array.isArray(body.ids)) error(400, 'ids expected');
  switch (body.action) {
    case 'archive-preference':
    case 'archive-shortcut': {
      if (body.ids.length) error(400);
      const mem = await memory();
      let key = archiveKey;
      if (body.scope === 'folder' && typeof body.folder === 'string') {
        if (
          !(await mem.db.query('select id from chat_folders where id=$1', [body.folder])).rows
            .length
        )
          error(404);
        key = archiveFolderKey(body.folder);
      } else if (body.scope !== 'global' || body.folder !== undefined) error(400);
      if (body.action === 'archive-preference') {
        const local = await archiveShortcut(key),
          global = await archiveShortcut();
        return json({
          enabled: local.shortcut,
          permanent: local.permanent,
          global: global.shortcut,
          globalPermanent: global.permanent
        });
      }
      if (typeof body.enabled !== 'boolean') error(400);
      const permanent = body.mode === 'permanent';
      if (
        permanent
          ? !body.enabled || body.confirmedPermanent !== true
          : body.mode !== undefined || body.confirmedPermanent !== undefined
      )
        error(400);
      try {
        await mem.setSetting(key, permanent ? 'permanent' : body.enabled);
        record('chat.archiveShortcut', {
          outcome: permanent ? 'permanent' : body.enabled ? 'enabled' : 'disabled'
        });
        return json({ ok: true });
      } catch {
        record('chat.archiveShortcut', { outcome: 'failed' });
        error(500);
      }
    }
    case 'retention': {
      const { retentionOptions, retentionKey } = await import('#lib/server/live/worktree-tools.ts');
      if (typeof body.days !== 'number' || !retentionOptions.includes(body.days)) error(400);
      await (await memory()).setSetting(retentionKey, body.days);
      return json({ ok: true });
    }
    case 'review-kept':
    case 'trash-kept': {
      if (
        typeof body.name !== 'string' ||
        body.ids.length ||
        (body.action === 'trash-kept' && typeof body.token !== 'string')
      )
        error(400);
      const { reviewKept } = await import('#lib/server/live/worktree-tools.ts');
      return json(
        await reviewKept(
          body.name,
          (id) => waiting(id).thinking || activeWorkers.has(id),
          body.action === 'trash-kept' ? (body.token as string) : undefined
        )
      );
    }
    case 'worktrees': {
      const { worktreeList, worktreeDetails, retentionDays } =
        await import('#lib/server/live/worktree-tools.ts');
      if (typeof body.name !== 'string')
        return json({
          rows: await worktreeList(),
          ...(await archiveShortcut()),
          days: await retentionDays()
        });
      if (body.ids.length > 1 || (body.ids.length && typeof body.ids[0] !== 'string')) error(400);
      return json(await worktreeDetails(body.name, body.ids[0], body.open === true));
    }
    case 'stop-review':
    case 'review-trees':
    case 'clean-tree': {
      if (body.ids.length > BULK_MAX || body.ids.some((id) => typeof id !== 'string'))
        error(400, 'Invalid chat list');
      const db = (await memory()).db;
      const busy = (id: string) => waiting(id).thinking || activeWorkers.has(id);
      const stop = body.action === 'stop-review';
      if (
        stop &&
        ((body.operation !== 'Delete' && body.operation !== 'Archive') ||
          typeof body.stop !== 'string')
      )
        error(400, 'Invalid stop review');
      // A direct review in Settings concerns one checkout only. Expand the
      // selection only for the corresponding chat action.
      if (
        stop ||
        (body.action === 'review-trees' &&
          (body.operation === 'Archive' || body.operation === 'Delete'))
      ) {
        const operation = body.operation === 'Archive' ? 'Archive' : 'Delete';
        const roots =
          typeof body.folder === 'string'
            ? (
                await db.query<{ id: string }>(
                  'select id from chats where folder_id=$1 and archived_at is null',
                  [body.folder]
                )
              ).rows.map((row) => row.id)
            : body.ids;
        const { ids, workers } =
          stop && typeof body.stop === 'string'
            ? await stopForTreeReview(roots, body.stop, operation)
            : await chatFamily(db, roots, body.operation === 'Archive' ? 'archive' : 'delete');
        const trees = await reviewChatTrees(ids, busy);
        const scope = operation === 'Archive' ? await archiveScope(ids) : undefined;
        const running =
          !stop && (trees.length || scope?.shortcut)
            ? await familyStopToken(db, ids, operation)
            : undefined;
        return json({
          ...scope,
          stop: running?.token,
          activity: running?.activity,
          trees,
          workers,
          days: await (await import('#lib/server/live/worktree-tools.ts')).retentionDays(),
          count: ids.length - workers
        });
      }
      const { rows } = await db.query<{ id: string }>(
        'select id from chats where id=any($1::text[])',
        [body.ids]
      );
      if (body.action === 'review-trees')
        return json({
          trees: await reviewChatTrees(
            rows.map((row) => row.id),
            busy
          )
        });
      if (
        !body.ids.length ||
        rows.length !== body.ids.length ||
        typeof body.name !== 'string' ||
        typeof body.token !== 'string' ||
        (body.mode !== 'trash' && body.mode !== 'permanent')
      )
        error(400, 'Invalid cleanup choice');
      const result = await cleanChatTree(body.ids, body.name, body.mode, body.token, busy);
      if (!result.ok) return json(result);
      for (const { chat, id } of result.sessions) {
        finishWorkRequest(chat, workRequest(chat, 'commands', id), null);
        await logApproval(chat, 'work-session', 'revoked', 'session');
      }
      for (const chat of body.ids)
        await logApproval(
          chat,
          body.mode === 'trash' ? 'trash-worktree' : 'delete-worktree',
          'allowed',
          'once'
        );
      return json({ ok: true, warning: result.warning });
    }
    case 'archive':
      return json({ ok: true, chats: await archiveChats(body.ids) });
    case 'unarchive':
      return json({ ok: true, chats: await unarchiveChats(body.ids) });
    case 'move': {
      if (body.folder !== null && typeof body.folder !== 'string') error(400, 'folder expected');
      if (
        body.apply !== undefined &&
        body.ids.some((id) => typeof id === 'string' && waiting(id).thinking)
      )
        error(409, 'Wait for the answer or move without changing settings.');
      const n = await moveChats(body.ids, body.folder, body.apply);
      if (n === null) error(404, 'no such folder');
      return json({ ok: true, chats: n });
    }
    case 'delete':
      return json({ ok: true, ...(await deleteChats(body.ids, body.folders ?? [])) });
    default:
      error(400, 'action expected: archive, unarchive, move or delete');
  }
}
