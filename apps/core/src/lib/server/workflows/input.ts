// Project a paused stage onto the same stream as a live worker question. No new
// queue or saved response token, and restoring the stream never launches work.
import { workerPermissionsCurrent } from '../live/worker-grants.ts';
import { setsOf, codeFor, setView } from '../live/changes.ts';
import { record } from '../diagnostics.ts';
import { randomUUID } from 'node:crypto';
import { memory, type Db, type Tx } from '@uuli/memory';
import type { PermitAsk, ProviderQuestion } from '../../permits/types.ts';
import { prettyModelLabel } from '../../chats/models.ts';
import { markedPrivate } from '../chat-privacy.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { validReplies } from '../ai/questions.ts';
import { syncWorkflowInputs, workflowInputCard } from '../ai/permits.ts';
import { face } from './cards.ts';
import type { Run, Task } from './store-types.ts';
import { guidanceFor } from './receipt.ts';

type Paused = Run &
  Pick<Task, 'agent_id' | 'target' | 'receipt' | 'child_chat_id'> & {
    task: string;
    finished: Date;
  };

// One chat may host several passes. An expired session can no longer
// accept Apply, so it must not lock the worker out of a fresh retry.
export function fileInputPending(chat: string | null, task: string, sessionId?: string) {
  if (!chat) return false;
  const sets = setsOf(chat).filter(
    (set) => set.workerTask === task && set.items.some((item) => item.state === 'waiting')
  );
  if (!sets.length) return false;
  return sets.some((set) => !set.sessionId || set.sessionId === sessionId);
}

async function currentFileInput(chat: string | null, task: string) {
  if (!chat) return false;
  const { sessionOf } = await import('../live/session.ts');
  return fileInputPending(chat, task, sessionOf(chat)?.id);
}

export async function stageFileInputPending(tx: Tx, run: Run, task?: string) {
  const { rows } = await tx.query<{ id: string; child_chat_id: string | null }>(
    `select id,child_chat_id from workflow_tasks where run_id=$1 and stage_id=$2
     and status in ('waiting_user','interrupted','paused_quota','aligning')
     and ($3::text is null or id=$3)
     and stage_attempt=(select max(stage_attempt) from workflow_tasks where run_id=$1 and stage_id=$2)`,
    [run.id, run.stages[run.current_stage_index].id, task ?? null]
  );
  for (const row of rows) if (await currentFileInput(row.child_chat_id, row.id)) return true;
  return false;
}

async function visible(tx: Tx, run: Run) {
  // Match Team activity. A private parent or sibling hides the entire review.
  const { rows } = await tx.query<{ id: string; title_private: boolean | null }>(
    `select id,title_private from chats where id=$1 or id in
       (select child_chat_id from workflow_tasks where run_id=$2)`,
    [run.parent_chat_id, run.id]
  );
  return !(await markedPrivate(rows, tx)).size;
}

function choices(receipt: Task['receipt']): ProviderQuestion['choices'] {
  if (receipt?.options?.length)
    return receipt.options.map(({ label, description, recommended }) => ({
      label,
      description: description ?? '',
      ...(recommended && { recommended })
    }));
  // Never attach recovery commands to a worker's question or invent a recommendation.
  // The answer box stays available for open questions and older saved reports.
  if (receipt?.guidance?.trim()) return [];
  // A reply is never permission to skip a failed check or bypass a review.
  return [
    {
      label: 'Retry this stage',
      description: 'Try again with the same instructions and permissions.',
      recommended: true
    },
    {
      label: 'Explain the blocker',
      description: 'Ask the worker to explain what went wrong and suggest a next step.'
    }
  ];
}

async function project(db: Db, id?: string) {
  const { rows } = await db.query<Paused>(
    `select r.*,t.id as task,t.agent_id,t.target,t.receipt,t.child_chat_id,
       coalesce(t.finished_at,r.updated_at) as finished
     from workflow_runs r join workflow_tasks t on t.run_id=r.id
     join chats p on p.id=r.parent_chat_id join chats c on c.id=coalesce(t.child_chat_id,p.id)
     where r.status='needs_user' and t.status='waiting_user' and ($1::text is null or r.id=$1)
       and (r.stages->0 ? 'envelope' or t.stage_id=r.stages->r.current_stage_index->>'id')
       and t.stage_attempt=(select max(stage_attempt) from workflow_tasks where run_id=r.id and stage_id=t.stage_id)
       and p.archived_at is null and c.archived_at is null
       and p.folder_id is not distinct from r.folder_id and c.folder_id is not distinct from r.folder_id
       and (t.child_chat_id is null or c.context='handoff:'||p.id)
     order by finished,t.id`,
    [id ?? null]
  );
  const views: Omit<PermitAsk, 'code'>[] = [];
  for (const run of rows) {
    const first = run.stages[0];
    if (first?.envelope) {
      // Only the team review can renew an expired grant. Project this question
      // back onto the HUD after renewal, when its answer can actually be used.
      if (
        !first.permissions ||
        first.permissions.parent !== run.parent_chat_id ||
        !workerPermissionsCurrent(first.permissions, run.parent_chat_id)
      )
        continue;
      run.current_stage_index = run.stages.findIndex((s) => s.id === run.task);
    }
    const stage = run.stages[run.current_stage_index];
    if (!stage?.workers?.length || !(await visible(db, run))) continue;
    // Show the actual approval first. Offer a retry only after review.
    if (run.child_chat_id && (await currentFileInput(run.child_chat_id, run.task))) {
      const chat = run.child_chat_id;
      const { sessionOf } = await import('../live/session.ts');
      const session = sessionOf(chat);
      for (const set of setsOf(chat)) {
        if (
          set.workerTask !== run.task ||
          (set.sessionId && set.sessionId !== session?.id) ||
          !set.items.some((i) => i.state === 'waiting')
        )
          continue;
        const view = setView(set);
        views.push({
          id: 'files-' + set.id,
          chat,
          where: 'Workflow',
          server: 'Workflow',
          tool: 'file-review',
          fields: [],
          once: true,
          created: Date.parse(set.at),
          local: {
            title: 'Review file changes',
            detail: stage.name,
            fileReview: {
              ...view,
              items: view.items.filter((i) => i.state === 'waiting'),
              code: codeFor(set),
              runId: run.id,
              taskId: run.task,
              parent: run.parent_chat_id
            }
          }
        });
      }
      continue;
    }
    const worker = await face(db, run, run.agent_id, 'Worker', run.target);
    const workerName = worker.spec?.model ? prettyModelLabel(worker.spec.model) : worker.name;
    const { question, detail } = guidanceFor(
      run.receipt,
      stage.dependsOn ? undefined : run.stages[run.current_stage_index + 1]?.name
    );
    const rework =
      !stage.dependsOn &&
      stage.role === 'review' &&
      run.stages.slice(0, run.current_stage_index).some((s) => s.role === 'build');
    views.push({
      id: 'workflow-' + run.task + '-' + run.version,
      chat: run.child_chat_id ?? run.parent_chat_id,
      where: 'Workflow',
      server: 'Workflow',
      tool: 'question',
      fields: [],
      once: true,
      created: run.finished.getTime(),
      local: {
        title: workerName,
        detail: stage.name,
        workflowInput: {
          runId: run.id,
          taskId: run.task,
          version: run.version,
          workerName,
          stageName: stage.name,
          worker,
          parent: run.parent_chat_id,
          ...(run.stages.some((s) => s.integrate && s.dependsOn?.includes(stage.id)) && {
            retryFiles: true
          }),
          ...(rework && { rework })
        }
      },
      questions: [
        {
          id: run.task,
          question,
          detail: run.receipt?.guidance && run.receipt.summary ? run.receipt.summary : detail,
          choices: choices(run.receipt),
          multiple: false
        }
      ]
    });
  }
  syncWorkflowInputs(views, id);
}

// Serialize projections so an older reconnect cannot re-publish a just-answered card.
let previous = Promise.resolve();
export function restoreWorkflowInputs(db: Db, id?: string) {
  previous = previous
    .then(() => project(db, id))
    .catch(() => {
      syncWorkflowInputs([], id);
      console.error('Uuli could not restore paused worker questions.');
    });
  return previous;
}

export type InputReply = { task: string; chat: string; text: string };

// The caller already holds the run lock. The receipt and the transition must
// commit together, including when the same button is clicked in two windows.
export async function recordInput(tx: Tx, run: Run, reply: InputReply) {
  if (run.status !== 'needs_user' || !(await visible(tx, run))) return false;
  const { rows } = await tx.query(
    `select t.id from workflow_tasks t join chats p on p.id=$3
     join chats c on c.id=coalesce(t.child_chat_id,p.id)
     where t.id=$1 and t.run_id=$2 and t.status='waiting_user' and t.stage_id=$4
       and t.stage_attempt=(select max(stage_attempt) from workflow_tasks where run_id=$2 and stage_id=$4)
       and c.id=$5 and p.archived_at is null and c.archived_at is null
       and p.folder_id is not distinct from $6 and c.folder_id is not distinct from $6
       and (t.child_chat_id is null or c.context='handoff:'||p.id) for update of t`,
    [
      reply.task,
      run.id,
      run.parent_chat_id,
      run.stages[run.current_stage_index].id,
      reply.chat,
      run.folder_id
    ]
  );
  if (!rows.length) return false;
  // Match keepCardAction, anchored to the first visible handoff even after
  // repeated replies. A new assistant row would render an empty answer and
  // incorrectly introduce another provider turn.
  const key = 'workflow-' + reply.task + '-' + run.version;
  const saved = await tx.query(
    `update chat_messages set trail=jsonb_set(
        coalesce(trail,'{"steps":[],"summary":"","ms":0}'::jsonb),'{cardActions}',
        coalesce(trail->'cardActions','[]'::jsonb) || $3::jsonb)
     where id=(select id from chat_messages where chat_id=$1
       and (trail->'handoff'->>'taskId'=$2 or role='uuli')
       order by coalesce(trail->'handoff'->>'taskId'=$2,false) desc,created_at,id limit 1)
     returning id`,
    [reply.chat, reply.task, JSON.stringify([{ key, text: reply.text, at: Date.now() }])]
  );
  // Setup can fail before the first message exists.
  if (!saved.rows.length)
    await tx.query(
      "insert into chat_messages(id,chat_id,role,text,others_read) values($1,$2,'uuli',$3,false)",
      [randomUUID(), reply.chat, reply.text]
    );
  return true;
}

export async function answerWorkflowInput(
  id: string,
  code: string,
  allow: boolean,
  selection: unknown
) {
  const card = workflowInputCard(id, code);
  const input = card?.local?.workflowInput;
  if (!card?.questions || !card.chat || !input) return false;
  const { runId, version, taskId } = input;
  const { cancelRun, resume, requestChanges, drain } = await import('./runner.ts');
  let ok = false;
  // Only explicit controls select an action. Worker-provided labels and typed
  // replies (including "Cancel run") can only ever be feedback.
  if (!allow) {
    if (selection !== undefined) return false;
    ok = await cancelRun(runId, version, {
      task: taskId,
      chat: card.chat,
      text: 'You cancelled the run.'
    });
  } else if (input.rework && selection && typeof selection === 'object' && 'changes' in selection) {
    const note = selection.changes;
    if (typeof note !== 'string' || note.length > 40000 || hasToken(note)) return false;
    ok = await requestChanges(runId, version, note, {
      task: taskId,
      chat: card.chat,
      text: 'You requested changes.' + (note.trim() ? ' ' + note.trim() : '')
    });
  } else {
    if (!validReplies(card.questions, selection, false, 40000)) return false;
    const answer = selection[0][0].trim();
    if (hasToken(answer)) return false;
    ok = await resume(runId, version, answer, undefined, {
      task: taskId,
      chat: card.chat,
      text: 'You replied “' + answer + '”'
    });
  }
  record('chat.workerReview', { outcome: ok ? (allow ? 'answered' : 'cancelled') : 'changed' });
  if (ok) void drain();
  else await restoreWorkflowInputs((await memory()).db, runId);
  return ok;
}
