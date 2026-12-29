import type { Tx } from '@uuli/memory';
import { closeChatPermits } from '../ai/permits.ts';
import { revokeWorkerPermissions } from '../live/worker-grants.ts';
import { codeFor, discardSet, setsOf } from '../live/changes.ts';
import { releasePreviewPort } from '../live/preview-ports.ts';
import { workers } from './active.ts';

export type Admission = true | false | 'queued';
export const admissions = new Map<string, (result: Admission) => void>();
export function admitted(id: string, result: Admission) {
  admissions.get(id)?.(result);
  admissions.delete(id);
}

// Call with the run rows locked. Wake queued handoffs as well as stopping live providers.
export async function cancelTasks(tx: Tx, runs: string[]) {
  if (!runs.length) return;
  const { rows } = await tx.query<{ id: string; child_chat_id: string | null }>(
    `update workflow_tasks set status='cancelled',finished_at=now()
     where run_id=any($1::text[]) and status not in ('completed','failed','cancelled')
     returning id,child_chat_id`,
    [runs]
  );
  const children = new Set<string>();
  for (const task of rows) {
    admitted(task.id, false);
    if (task.child_chat_id) children.add(task.child_chat_id);
  }
  for (const [chat, worker] of workers)
    if (runs.includes(worker.run.id)) {
      children.add(chat);
      worker.controller?.abort();
      worker.releaseGrant?.();
      if (worker.turnSession) releasePreviewPort(worker.turnSession);
    }
  revokeWorkerPermissions([...children]);
  for (const child of children) closeChatPermits(child);
  if (children.size)
    await tx.query(
      'delete from chat_questions where source in (select id from chat_messages where chat_id=any($1::text[]))',
      [[...children]]
    );
  const tasks = new Set(rows.map((t) => t.id));
  for (const child of children) {
    for (const set of setsOf(child)) {
      if (
        set.workerTask &&
        tasks.has(set.workerTask) &&
        set.items.some((i) => i.state === 'waiting')
      )
        discardSet(set, codeFor(set));
    }
  }
}
