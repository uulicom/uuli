import type { Worktree } from '../live/worktree.ts';
import type { Tx } from '@uuli/memory';
import { selectionKey } from '../hosts/selection.ts';
import { chatChoiceKey } from '../chat-models.ts';
import {
  connectorKey,
  isolationKey,
  previousTreesKey,
  projectKey,
  treeKey
} from '../folder-defaults.ts';
import { stopRunPreviews } from '../live/dev-server.ts';
import { event } from './store-types.ts';
import { cancelTasks } from './cancellation.ts';

type Action = 'move' | 'delete' | 'archive' | 'restore';

// A same-folder worker may predate workflow_tasks. Across folders, require both
// context and a task owned by that exact parent. UNION also bounds malformed cycles.
// Compare timestamps inside Postgres to keep the full precision of the archive stamp.
export async function chatFamily(tx: Tx, ids: string[], action: Action, lock = false) {
  if (lock)
    await tx.query('select id from chats where id=any($1::text[]) order by id for update', [ids]);
  const { rows } = await tx.query<{ id: string; worker: boolean; handoff: boolean }>(
    `with recursive family(id,folder_id,stamp,worker) as (
      select id,folder_id,archived_at,false from chats where id=any($1::text[])
      union
      select c.id,c.folder_id,f.stamp,true from family f join chats c on c.context='handoff:'||f.id
      where c.folder_id is not distinct from f.folder_id or exists (
        select 1 from workflow_runs r join workflow_tasks t on t.run_id=r.id
        where r.parent_chat_id=f.id and t.child_chat_id=c.id)
    )
    select c.id, coalesce(c.context like 'handoff:%',false) as handoff, exists(select 1 from family f where f.id=c.id and f.worker) as worker
    from chats c where exists(select 1 from family f where f.id=c.id and
      ($2 in ('delete','move') or ($2='archive' and c.archived_at is null) or ($2='restore' and c.archived_at=f.stamp)))
    order by c.id ${lock ? 'for update' : ''}`,
    [ids, action]
  );
  return {
    ids: rows.map((r) => r.id),
    workers: rows.filter((r) => r.worker).length,
    handoffs: rows.filter((r) => r.handoff).map((r) => r.id)
  };
}

export async function cancelOwned(tx: Tx, ids: string[]) {
  // Don't schedule a parent summary for a chat that is disappearing.
  const { rows } = await tx.query<{ id: string }>(
    `update workflow_runs set status='cancelled',version=version+1,updated_at=now()
      where parent_chat_id=any($1::text[]) and status not in ('completed','failed','cancelled')
      returning id`,
    [ids]
  );
  const runs = rows.map((r) => r.id);
  for (const run of runs) stopRunPreviews(run);
  await cancelTasks(tx, runs);
  return rows;
}

async function rememberCopies(tx: Tx, records: { key: string; value: Worktree | Worktree[] }[]) {
  // Keep only the checkout identity needed to review files after chat deletion.
  const remember = async (chat: string, tree: Worktree) => {
    if (!tree?.identity) return;
    const { source, common, folder, branch, identity } = tree;
    await tx.query(
      `insert into settings(key,value) values ($1,$2::jsonb)
      on conflict(key) do update set value=excluded.value`,
      [
        'kept-worktree:' + folder,
        JSON.stringify({ chat, at: Date.now(), tree: { source, common, folder, branch, identity } })
      ]
    );
    for (const member of tree.companions ?? []) await remember(chat, member);
  };
  for (const { key, value } of records)
    for (const tree of Array.isArray(value) ? value : [value])
      await remember(key.slice(key.indexOf(':') + 1), tree);
}

export async function deleteFamily(
  tx: Tx,
  roots: string[],
  check?: (tx: Tx, ids: string[]) => Promise<void>
) {
  if (!roots.length) return [];
  const { ids } = await chatFamily(tx, roots, 'delete', true);
  // Review the locked family before cancelling work or removing any records.
  await check?.(tx, ids);
  if (!ids.length) return [];
  // Older creation receipts lack the identity needed after the chat is gone.
  const saved = await tx.query<{ key: string; value: Worktree | Worktree[] }>(
    'select key,value from settings where key=any($1::text[])',
    [ids.flatMap((id) => [treeKey(id), previousTreesKey(id)])]
  );
  if (saved.rows.length) {
    const { steps, recordDone } = await import('../live/journal.ts');
    const receipts = steps().filter((s) => s.kind === 'worktree' && s.ok && !s.checkout);
    for (const { key, value } of saved.rows) {
      const chat = key.slice(key.indexOf(':') + 1);
      for (const tree of Array.isArray(value) ? value : [value]) {
        if (!tree?.identity) continue;
        const receipt = receipts.findLast((s) => s.chat === chat && s.path === tree.folder);
        if (receipt)
          recordDone(receipt.id, true, {
            checkout: { branch: tree.branch, identity: tree.identity }
          });
      }
    }
  }
  await rememberCopies(tx, saved.rows);
  await cancelOwned(tx, ids);
  await tx.query(
    "update settings set value=value - $1::text[] where (key like 'file-saving:%' or key like 'web-pages:%') and value ?| $1::text[]",
    [ids.map((id) => 'chat:' + id)]
  );
  await tx.query('delete from settings where key=any($1::text[])', [
    ids.flatMap((id) => [
      chatChoiceKey(id),
      projectKey(id),
      selectionKey(id),
      isolationKey(id),
      connectorKey(id),
      previousTreesKey(id),
      treeKey(id),
      'github-watch:' + id,
      'linked-pulls:' + id,
      'pull-plan:' + id
    ])
  ]);
  await tx.query('delete from chats where id=any($1::text[])', [ids]);
  return ids;
}

export async function archiveFamily(tx: Tx, roots: string[]) {
  const { ids, handoffs } = await chatFamily(tx, roots, 'archive', true);
  const saved = await tx.query<{ key: string; value: Worktree | Worktree[] }>(
    'select key,value from settings where key=any($1::text[])',
    [ids.flatMap((id) => [treeKey(id), previousTreesKey(id)])]
  );
  await rememberCopies(tx, saved.rows);
  const cancelled = await cancelOwned(tx, ids);
  for (const run of cancelled) await event(tx, run.id, 'cancelled', { reason: 'archived' });
  await tx.query('update chats set archived_at=now() where id=any($1::text[])', [ids]);
  return { ids, handoffs };
}

export async function restoreFamily(tx: Tx, roots: string[]) {
  const { ids } = await chatFamily(tx, roots, 'restore', true);
  await tx.query('update chats set archived_at=null where id=any($1::text[])', [ids]);
  return ids.length;
}
