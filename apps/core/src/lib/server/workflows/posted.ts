import { randomUUID } from 'node:crypto';
import type { Db, Tx } from '@uuli/memory';
import type { Run } from './store-types.ts';
import type { RunStatus } from '@uuli/contract';

export const batchRuns = `from workflow_runs seed join workflow_runs r on
  r.parent_chat_id=seed.parent_chat_id and (r.id=seed.id or r.batch_id=seed.batch_id)`;

export type SummaryRun = {
  id: string;
  title: string;
  status: RunStatus;
  final: boolean;
};

export function ready(runs: SummaryRun[]) {
  return (
    runs.length > 0 &&
    runs.every(
      (r) =>
        ['completed', 'failed', 'cancelled'].includes(r.status) ||
        (r.status === 'waiting_gate' && r.final) ||
        (r.status === 'needs_user' && runs.length > 1)
    )
  );
}

// A paused batch may already have reported its original result. Retain that
// message. A pending notice can deliver the new result without another event.
export async function supersedeSummary(tx: Tx, run: Run) {
  await tx.query('select id from chats where id=$1 for no key update', [run.parent_chat_id]);
  await tx.query(
    `update workflow_events set payload=payload||'{"superseded":true}'::jsonb
     where kind='parent_summary' and payload->>'state'='posted'
     and run_id in (select r.id ${batchRuns} where seed.id=$1)`,
    [run.id]
  );
}

export async function skipSummary(tx: Tx, id: string) {
  await tx.query(
    `update workflow_events set payload=payload||'{"state":"skipped"}'::jsonb
   where kind='parent_summary' and payload->>'state' in ('pending','writing')
   and run_id in (select r.id ${batchRuns} where seed.id=$1)`,
    [id]
  );
}

// Serialize the last two workers on the parent, without locking each other's run.
export async function queueSummary(tx: Tx, run: Run, status: RunStatus) {
  if (!['completed', 'failed', 'cancelled', 'needs_user', 'waiting_gate'].includes(status)) return;
  await tx.query('select id from chats where id=$1 for no key update', [run.parent_chat_id]);
  const { rows } = await tx.query<SummaryRun & { batch_id: string | null; marked: boolean }>(
    `
    select r.id,r.title,r.status,r.batch_id,
    r.current_stage_index=jsonb_array_length(r.stages)-1 as final,
    exists(select 1 from workflow_events where run_id=r.id and kind='parent_summary'
      and not (payload ? 'superseded')) as marked
    ${batchRuns} where seed.id=$1`,
    [run.id]
  );
  if (rows.some((r) => r.marked) || !ready(rows)) return;
  await tx.query(
    "insert into workflow_events(id,run_id,kind,payload) values($1,$2,'parent_summary',$3)",
    [
      randomUUID(),
      run.id,
      JSON.stringify({ batchId: rows[0].batch_id ?? run.id, state: 'pending' })
    ]
  );
}

// A run can finish in a parent reply. Standalone summaries use the event ID.
export const summaryLine = "coalesce(e.payload->>'line',e.id)";

// The sidebar needs only new message IDs. Names and receipts stay in the chat.
export async function postedSummaries(db: Db) {
  return (
    await db.query<{ id: string; parent: string }>(`
    select m.id,m.chat_id as parent from workflow_events e
    join chat_messages m on m.id=${summaryLine} join chats p on p.id=m.chat_id
    where e.kind='parent_summary' and e.payload->>'state'='posted' and p.archived_at is null
      and m.created_at>now()-interval '10 minutes'
    order by m.created_at desc limit 100`)
  ).rows;
}
