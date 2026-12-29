// Build a historical run for tests of retained chat and activity data.
import { randomUUID } from 'node:crypto';
import type { Db } from '@uuli/memory';
import type { StageDefinition, SpecialistTarget } from '@uuli/contract';
import type { Task, Run } from '#lib/server/workflows/store-types.ts';
import type { Handoff } from '#lib/server/workflows/store.ts';
export interface Dispatch {
  handoff?: Handoff;
  permissions?: import('#lib/server/live/worker-grants.ts').WorkerPermissions;
  parent: string;
  child: string;
  folder?: string;
  batch: string;
  agentId?: string;
  target: SpecialistTarget;
  title: string;
  brief: string;
  gate?: 'pause' | 'auto';
  isolated: boolean;
  project?: string;
}

export async function track(db: Db, d: Dispatch, taskId: string = randomUUID()) {
  const runId = randomUUID();

  const stage: StageDefinition = {
    id: 'handoff',
    name: 'Hand off',
    role: 'custom',
    goal: d.title,
    briefTemplate: d.brief,
    targetOverride: d.target,
    agentId: d.agentId,
    gate: d.gate ?? 'auto',
    interaction: 'autonomous',
    parallelism: 'single',
    workspace: d.handoff?.shared
      ? { mode: 'shared_worktree', fromStageId: d.handoff.shared.task }
      : d.isolated
        ? { mode: 'new_worktree' }
        : { mode: 'shared_worktree', fromStageId: 'parent' }
  };
  const snapshot =
    d.handoff || (d.isolated && d.folder && d.project)
      ? {
          ...stage,
          project: d.project,
          handoff: d.handoff,
          permissions: d.permissions,
          workers: [{ id: d.agentId ?? 'inline-handoff', target: d.target, instructions: '' }]
        }
      : stage;
  await db.transaction(async (tx) => {
    // A folder move can land between creating the worker and scheduling its run.
    const pair = await tx.query(
      'select id from chats where id in ($1,$2) and folder_id is not distinct from $3 order by id for share',
      [d.parent, d.child, d.folder ?? null]
    );
    if (pair.rows.length !== 2) throw Error('Destination changed');
    await tx.query(
      `insert into workflow_runs(id,batch_id,folder_id,parent_chat_id,title,status,stages)
       values($1,$2,$3,$4,$5,'running',$6)`,
      [runId, d.batch, d.folder ?? null, d.parent, d.title, JSON.stringify([snapshot])]
    );
    await tx.query(
      `insert into workflow_tasks(id,run_id,stage_id,agent_id,child_chat_id,title,brief,goal,
        target,workspace,status,started_at)
       values($1,$2,$3,$4,$5,$6,$7,$6,$8,$9,$10,case when $10='running' then now() end)`,
      [
        taskId,
        runId,
        stage.id,
        d.agentId ?? null,
        d.child,
        d.title,
        d.brief,
        JSON.stringify(d.target),
        JSON.stringify(d.isolated ? stage.workspace : null),
        d.handoff ? 'queued' : 'running'
      ]
    );
  });
  return { chatId: d.child, runId, taskId, stageId: stage.id, agentId: d.agentId, stageAttempt: 1 };
}

export async function trackedWorker(db: Db, ids: { taskId: string; runId: string }) {
  const run = (await db.query<Run>('select * from workflow_runs where id=$1', [ids.runId])).rows[0];
  const task = (
    await db.query<Task>('select * from workflow_tasks where id=$1 and run_id=$2', [
      ids.taskId,
      ids.runId
    ])
  ).rows[0];
  if (!run || !task) throw Error('Missing handoff');
  return { run, task };
}
