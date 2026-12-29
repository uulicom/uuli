import { randomUUID } from 'node:crypto';
import { workerSpec } from './spec.ts';
import { AI_NAME } from '../../chats/progress.ts';
import type { HandoffFinding, SpecialistTarget } from '@uuli/contract';
import type { Tx } from '@uuli/memory';
import type { HandoffCardMeta, HandoffAgent, Trail } from '../../chats/progress.ts';
import { starterFaces } from './builtins.ts';
import type { Run, Step, Task } from './store-types.ts';

const starters = starterFaces();

export async function face(
  tx: Tx,
  run: Run,
  id: string | null,
  fallback: string,
  target?: SpecialistTarget
): Promise<HandoffAgent> {
  if (id === 'inline-integration') return { id, name: 'Uuli', icon: 'layers' };
  if (id?.startsWith('standin-')) {
    const identity = run.stages.flatMap((step) => step.workers).find((w) => w.id === id)?.standIn;
    if (identity) return { id, name: identity.name, icon: identity.icon };
  }
  const spec = workerSpec(id, target);
  if (spec) return { id: id ?? '', name: AI_NAME[spec.provider], icon: '', spec };
  if (id) {
    const { rows } = await tx.query<HandoffAgent>(
      "select id,name,icon from agents where id=$1 and (scope='global' or folder_id=$2)",
      [id, run.folder_id]
    );
    const found = rows[0] ?? starters.find((a) => a.id === id);
    if (found) return found;
  }
  return { id: id ?? '', name: fallback, icon: '' };
}

function trail(handoff: HandoffCardMeta): Trail {
  return { steps: [], ms: 0, summary: '', handoff };
}

// Write the receipt with the queue entry. The target task stays fixed even
// when the same stage runs again or several people review it in parallel.
export async function sendHandoff(
  tx: Tx,
  source: Run,
  run: Run,
  stage: Step,
  taskId: string,
  agent: string,
  attempt: number,
  blockers: HandoffFinding[]
) {
  if (source.status === 'draft') return;
  const prior = source.stages[source.current_stage_index];
  const { rows } = await tx.query<Task>(
    `select t.id,t.child_chat_id,t.agent_id,t.target,t.receipt from workflow_tasks t
     join chats c on c.id=t.child_chat_id and c.context='handoff:'||$3 and c.archived_at is null
       and c.folder_id is not distinct from $4
     where t.run_id=$1 and t.stage_id=$2 and t.stage_attempt=(
       select max(stage_attempt) from workflow_tasks where run_id=$1 and stage_id=$2)
       and t.receipt is not null order by t.id`,
    [source.id, prior.id, source.parent_chat_id, source.folder_id]
  );
  if (!rows.length) return;
  const toAgent = await face(
    tx,
    run,
    agent,
    stage.name,
    stage.workers.find((w) => w.id === agent)?.target
  );
  // Alignment can replace a draft. Show the version the user approved.
  const aligned = Object.values(run.artifacts).find(
    (a) => a.alignedByUser && a.stageId === prior.id
  );
  for (const row of rows) {
    const receipt = row.receipt!;
    const checks = receipt.checks ?? [];
    const passed = checks.filter((c) => c.passed).length;
    const fromAgent = await face(tx, source, row.agent_id, prior.name, row.target);
    const handoff: HandoffCardMeta = {
      direction: 'outgoing',
      runId: run.id,
      taskId,
      stageId: stage.id,
      stageName: stage.name,
      role: stage.role,
      peerTaskId: row.id,
      attempt,
      isRework: attempt > 1,
      fromAgent,
      checkGroups: checks.length
        ? [
            {
              agent: fromAgent.name,
              checks: checks.map(({ name, passed, source }) => ({ name, passed, source }))
            }
          ]
        : undefined,
      toAgent,
      summary: aligned?.content ?? receipt.summary,
      branch: receipt.branch,
      checks: { passed, failed: checks.length - passed },
      changedFiles: receipt.changedFiles?.length,
      blockers: blockers.map(({ id, file, line, summary }) => ({ id, file, line, summary }))
    };
    await tx.query(
      `insert into chat_messages(id,chat_id,role,text,others_read,trail,created_at)
       select $1,$2,'uuli','',false,$3::jsonb,greatest(clock_timestamp(),max(created_at)+interval '1 microsecond')
       from chat_messages where chat_id=$2`,
      [randomUUID(), row.child_chat_id, JSON.stringify(trail(handoff))]
    );
  }
}

export async function receiveHandoff(
  tx: Tx,
  run: Run,
  task: Task,
  prompt: string,
  branch?: string,
  deltaFiles?: string[]
) {
  const stage = run.stages[run.current_stage_index];
  const { rows } = await tx.query<{ peer: string; card: HandoffCardMeta }>(
    `select c.id as peer,m.trail->'handoff' as card from chats c
     join chat_messages m on m.chat_id=c.id
     where c.context='handoff:'||$1 and c.folder_id is not distinct from $2 and c.archived_at is null
       and m.trail->'handoff'->>'direction'='outgoing' and m.trail->'handoff'->>'taskId'=$3
     order by m.created_at,m.id`,
    [run.parent_chat_id, run.folder_id, task.id]
  );
  const sender = rows[0];
  let fromAgent = sender?.card.fromAgent;
  if (!sender) {
    const parent = await tx.query<{ context: string | null }>(
      'select context from chats where id=$1',
      [run.parent_chat_id]
    );
    const context = parent.rows[0]?.context;
    if (context?.startsWith('agent:'))
      fromAgent = await face(tx, run, context.slice(6), 'Parent chat');
  }
  return {
    direction: 'incoming',
    runId: run.id,
    taskId: task.id,
    stageId: stage.id,
    stageName: stage.name,
    role: stage.role,
    peerTaskId: sender?.card.peerTaskId,
    deltaFiles,
    attempt: task.stage_attempt,
    isRework: task.stage_attempt > 1,
    branch,
    fromAgent,
    peerChatId: sender?.peer ?? run.parent_chat_id,
    peers:
      rows.length > 1
        ? rows.map((r) => ({ agent: r.card.fromAgent!, chat: r.peer, taskId: r.card.peerTaskId }))
        : undefined,
    toAgent: await face(tx, run, task.agent_id, stage.name, task.target),
    summary:
      rows
        .map((r) => r.card.summary)
        .filter(Boolean)
        .join('\n\n') || run.title,
    goal: task.goal ?? stage.goal,
    blockers: sender?.card.blockers,
    checkGroups: rows.flatMap((r) => r.card.checkGroups ?? []),
    artifacts: Object.values(run.artifacts)
      .filter((a) => a.alignedByUser)
      .map(({ title, content }) => ({ title, content })),
    brief: task.brief,
    instructions: stage.workers.find((w) => w.id === task.agent_id)?.instructions,
    prompt
  } satisfies HandoffCardMeta;
}
