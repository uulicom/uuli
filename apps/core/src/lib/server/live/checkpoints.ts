// Snapshot the actual checkout before the first provider request and after
// the last one, even when the provider failed or was interrupted.
import { AsyncLocalStorage } from 'node:async_hooks';
import { dirname } from 'node:path';
import { memory } from '@uuli/memory';
import { checkpointGit } from '@uuli/platform';
import { record } from '../diagnostics.ts';
import { checkoutIdentity } from './checkout-identity.ts';
import { commonDir } from './worktree.ts';
import {
  capture,
  checkpointSpace,
  removeCopy,
  requireState,
  type Shot,
  type Space
} from './checkpoint-space.ts';
import { describe } from './checkpoint-diff.ts';

export type CheckpointRow = {
  turnId: string;
  createdAt: string;
  beforeTree: string;
  afterTree: string;
  added: number;
  removed: number;
  filesChanged: number;
};
export async function rowsFor(space: Space) {
  const rows = await (
    await memory()
  ).db.query<CheckpointRow>(
    'select turn_id as "turnId", created_at as "createdAt", before_tree as "beforeTree", after_tree as "afterTree", added, removed, files_changed as "filesChanged" from turn_checkpoints where chat_id=$1 and folder=$2 and identity=$3 order by created_at desc',
    [space.chat, space.folder, space.stamp]
  );
  return rows.rows;
}
type Attempt = { chat: string; turn: string; start?: { space: Space; before: Shot } };
const attempts = new AsyncLocalStorage<Attempt>();
const failed = () => record('chat.checkpoint', { action: 'capture', outcome: 'failed' }, 'warn');
export async function startCheckpoint() {
  const attempt = attempts.getStore();
  if (!attempt) return;
  try {
    const space = await checkpointSpace(attempt.chat);
    if (!space?.writable || attempt.start?.space.current()) return;
    if (attempt.start && !attempt.start.space.git) await removeCopy(attempt.start.before.tree);
    attempt.start = { space, before: await capture(space) };
  } catch {
    failed();
  }
}
// A tool may arrive on a separate MCP request, outside the provider's async context.
export function checkpointRebinder(chat: string) {
  const attempt = attempts.getStore();
  if (attempt?.chat !== chat) return;
  return () =>
    attempts.run(attempt, async () => {
      const old = attempt.start;
      delete attempt.start;
      if (old && !old.space.git) await removeCopy(old.before.tree).catch(failed);
      await startCheckpoint();
    });
}

async function finish(attempt: Attempt, signal?: AbortSignal) {
  if (!attempt.start) return;
  const { space, before } = attempt.start;
  const { chat, turn } = attempt;
  let after: Shot | undefined, tip: string | undefined;
  try {
    const latest = await checkpointSpace(chat);
    // Stop still keeps a checkpoint in a live session. A revoked or deleted
    // checkout no longer belongs to this turn, so do not capture it again.
    const current = space.current();
    if (signal?.aborted && (!current || !latest)) {
      if (!space.git) await removeCopy(before.tree);
      return;
    }
    requireState(current && latest?.writable && latest.stamp === space.stamp);
    after = await capture(latest);
    const { total, added, removed } = await describe(latest, before, after);
    tip = await space.git?.retain(chat, turn, before.tree, after.tree);
    const { rows } = await (
      await memory()
    ).db.query(
      'insert into turn_checkpoints(chat_id,turn_id,folder,identity,common_dir,tip,before_tree,after_tree,files_changed,added,removed) select id,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11 from chats where id=$1 and archived_at is null returning turn_id',
      [
        chat,
        turn,
        space.folder,
        space.stamp,
        space.common,
        tip ?? null,
        before.tree,
        after.tree,
        total,
        added,
        removed
      ]
    );
    requireState(rows.length);
    record('chat.checkpoint', { action: 'capture', outcome: 'done', files: total });
  } catch {
    failed();
    if (tip) await space.git?.forget(chat, turn, tip);
    if (!space.git) {
      await removeCopy(before.tree);
      if (after) await removeCopy(after.tree);
    }
  }
}
export async function withCheckpoint<T>(
  chat: string,
  turn: string,
  run: () => Promise<T>,
  signal?: AbortSignal
) {
  const attempt: Attempt = { chat, turn };
  return attempts.run(attempt, async () => {
    await startCheckpoint();
    try {
      return await run();
    } finally {
      await finish(attempt, signal).catch(failed);
    }
  });
}

// Only remove a ref which still contains exactly the commit Uuli recorded.
// The common repository can outlive an isolated worktree.
async function pruneBatch() {
  const { db } = await memory();
  const { rows } = await db.query<{
    chat_id: string;
    turn_id: string;
    common_dir: string | null;
    identity: string;
    tip: string | null;
    before_tree: string;
    after_tree: string;
  }>(
    'select p.* from turn_checkpoints p left join chats c on c.id=p.chat_id where c.id is null or c.archived_at is not null order by p.created_at limit 500'
  );
  for (const row of rows) {
    try {
      const common = row.common_dir;
      if (common && row.tip) {
        const root = dirname(common);
        if (checkoutIdentity(common) === row.identity.split('|')[1] && commonDir(root) === common) {
          await (
            await checkpointGit(root, common, common)
          ).forget(row.chat_id, row.turn_id, row.tip);
        }
      } else if (!common) {
        await removeCopy(row.before_tree);
        await removeCopy(row.after_tree);
      }
      await db.query('delete from turn_checkpoints where chat_id=$1 and turn_id=$2', [
        row.chat_id,
        row.turn_id
      ]);
    } catch {
      record('chat.checkpoint', { action: 'prune', outcome: 'failed' }, 'warn');
    }
  }
}
let pruning = Promise.resolve();
export function pruneCheckpoints() {
  pruning = pruning.then(pruneBatch, pruneBatch);
  return pruning;
}
export const scheduleCheckpointPrune = () =>
  void pruneCheckpoints().catch(() =>
    record('chat.checkpoint', { action: 'prune', outcome: 'failed' }, 'warn')
  );
