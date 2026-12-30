import type { Tx } from '@uuli/memory';
import { clearOffers, stopSessions } from '../live/session.ts';
import { stopPreview } from '../live/dev-server.ts';
import { closeChatPermits, removeHandoff } from '../ai/permits.ts';
import { revokeWorkerPermissions } from '../live/worker-grants.ts';
import { codeFor, discardSet, allSets } from '../live/changes.ts';
import { releasePreviewPort } from '../live/preview-ports.ts';
import { workers } from './active.ts';

export type Admission = true | false | 'queued';
export const admissions = new Map<string, (result: Admission) => void>();
export function admitted(id: string, result: Admission) {
  admissions.get(id)?.(result);
  admissions.delete(id);
}

// Call with the run rows locked. Wake queued handoffs as well as stopping live providers.
export async function cancelTasks(tx: Tx, runs: string[], selected?: string[]) {
  if (!runs.length) return;
  const scope = [runs, selected ?? null];
  const filter = 'run_id=any($1::text[]) and ($2::text[] is null or id=any($2))';
  await tx.query(
    `update workflow_tasks set status='cancelled',finished_at=now()
     where ${filter} and status not in ('completed','failed','cancelled')`,
    scope
  );
  // Completed workers can still own a preview session.
  const { rows } = await tx.query<{ id: string; child_chat_id: string | null }>(
    `select id,child_chat_id from workflow_tasks where ${filter}`,
    scope
  );
  const pending = await tx.query<{ id: string }>(
    `update workflow_proposals set status='declined',proposal=null where status in ('waiting','draft')
     and proposal->>'runId'=any($1::text[])
     and ($2::text[] is null or proposal->'change'->'ids' ?| $2) returning id`,
    scope
  );
  for (const p of pending.rows) removeHandoff(p.id);
  const sessions = new Set<string>();
  const children = new Set<string>();
  for (const task of rows) {
    admitted(task.id, false);
    if (task.child_chat_id) children.add(task.child_chat_id);
  }
  for (const [chat, worker] of workers)
    if (runs.includes(worker.run.id) && (!selected || selected.includes(worker.task.id))) {
      children.add(chat);
      worker.controller?.abort();
      worker.releaseGrant?.();
      if (worker.turnSession) sessions.add(worker.turnSession);
    }
  for (const id of stopSessions(children)) sessions.add(id);
  for (const id of sessions) {
    releasePreviewPort(id);
    void stopPreview(id).catch(() => console.error('uuli: preview cleanup failed'));
  }
  revokeWorkerPermissions([...children]);
  for (const child of children) {
    closeChatPermits(child);
    clearOffers(child);
  }
  if (children.size)
    await tx.query(
      'delete from chat_questions where source in (select id from chat_messages where chat_id=any($1::text[]))',
      [[...children]]
    );
  const tasks = new Set(rows.map((t) => t.id));
  if (tasks.size)
    for (const set of allSets()) {
      if (
        set.workerTask &&
        tasks.has(set.workerTask) &&
        set.items.some((i) => i.state === 'waiting')
      )
        discardSet(set, codeFor(set));
    }
}
