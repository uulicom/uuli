import { record } from '../diagnostics.ts';
import { cancelTasks } from './cancellation.ts';
import { assignments, reviewBuilders } from './review-return.ts';
import { recordInput, restoreWorkflowInputs, stageFileInputPending } from './input.ts';
import { sendHandoff, face } from './cards.ts';
import { randomUUID } from 'node:crypto';
import type { Db, Tx } from '@uuli/memory';
import type {
  BuildSlice,
  HandoffFinding,
  HandoffReceipt,
  StageDefinition,
  StageArtifact,
  SpecialistTarget,
  RunStatus,
  TaskStatus
} from '@uuli/contract';
import { parseBuilds } from './builds.ts';
import { sliceText } from '../../chats/build-plan.ts';
import { queueSummary } from './posted.ts';
import { activeBlocker } from '../../chats/review-findings.ts';
import { reconcile } from './receipt.ts';

import {
  canRevise,
  expand,
  integrationInputs,
  listProblem,
  persistStages,
  revise
} from './expansion.ts';
export interface Step extends StageDefinition {
  coordinate?: boolean;
  resultsOnly?: boolean;
  group?: { id: string; concurrency: number };
  item?: { title: string; brief: string; index: number; count: number };
  issues?: HandoffFinding[];
  revisionOf?: string;
  slice?: BuildSlice;
  project?: string;
  chatProject?: boolean;
  handoff?: import('./store.ts').Handoff;
  permissions?: import('../live/worker-grants.ts').WorkerPermissions;
  pull?: import('./sources.ts').Pin;
  workers: { id: string; target: SpecialistTarget; instructions: string }[];
}
export interface Run {
  id: string;
  parent_chat_id: string;
  folder_id: string;
  workflow_id: string | null;
  status: RunStatus;
  title: string;
  stages: Step[];
  current_stage_index: number;
  artifacts: Record<string, StageArtifact>;
  version: number;
}
export interface Task {
  id: string;
  run_id: string;
  child_chat_id: string | null;
  agent_id: string;
  status: TaskStatus;
  target: SpecialistTarget;
  stage_attempt: number;
  stage_id: string;
  receipt: HandoffReceipt | null;
  brief: string;
  goal: string;
  workspace: StageDefinition['workspace'] & {
    claim?: string;
    integrated?: boolean;
    integrationApproval?: string;
    conflicts?: string[];
    seal?: string;
    checkout?: string;
    resumeFrom?: string;
    pass?: { blockers: HandoffFinding[]; focusLength: number; originalLength: number };
  };
}

export async function event(tx: Tx, run: string, kind: string, data: unknown, task?: string) {
  await tx.query(
    'insert into workflow_events(id,run_id,task_id,kind,payload) values($1,$2,$3,$4,$5)',
    [randomUUID(), run, task ?? null, kind, JSON.stringify(data)]
  );
}

export async function locked(tx: Tx, id: string) {
  const r = await tx.query<Run>('select * from workflow_runs where id=$1 for update', [id]);
  return r.rows[0] as Run | undefined;
}

export async function transition(
  tx: Tx,
  run: Run,
  status: RunStatus,
  index = run.current_stage_index
) {
  const r = await tx.query(
    `update workflow_runs set status=$3,current_stage_index=$4,artifacts=$5,version=version+1,
     updated_at=now() where id=$1 and version=$2 returning version`,
    [run.id, run.version, status, index, JSON.stringify(run.artifacts)]
  );
  if (!r.rows.length) throw Error('Run changed');
  await event(tx, run.id, status, { index });
  await queueSummary(tx, run, status);
}

export async function enqueue(
  tx: Tx,
  run: Run,
  index: number,
  extra = '',
  rework?: { blockers: HandoffFinding[] },
  source = run
) {
  if (run.stages[0]?.dependsOn) {
    if (run.status !== 'draft' || index !== 0) throw Error('Start at the first step');
    await event(
      tx,
      run.id,
      'path_template',
      run.stages.map(
        ({ workers, permissions, coordinate, project, chatProject, briefTemplate, ...step }) => ({
          ...step,
          briefTemplate: run.workflow_id ? briefTemplate : ''
        })
      )
    );
    return schedulePaths(tx, run);
  }
  await queueStep(tx, run, index, extra, rework, source);
  const stage = run.stages[index];
  if (!stage) return transition(tx, run, 'completed');
  await transition(tx, run, stage.interaction === 'collaborate' ? 'aligning' : 'running', index);
}

async function queueStep(
  tx: Tx,
  run: Run,
  index: number,
  extra: string,
  rework: { blockers: HandoffFinding[] } | undefined,
  source: Run
) {
  const stage = run.stages[index];
  if (!stage) return;
  if (!stage.workers?.length) throw Error('Missing agent');
  const prior = await tx.query<{ attempt: number }>(
    'select coalesce(max(stage_attempt),0) as attempt from workflow_tasks where run_id=$1 and stage_id=$2',
    [run.id, stage.id]
  );
  const attempt = prior.rows[0].attempt + 1;
  if (rework && !prior.rows[0].attempt) throw Error('No earlier builder checkout');
  const workspace = rework ? { mode: 'shared_worktree', fromStageId: stage.id } : stage.workspace;
  // A split chooses one builder per isolated checkout. Outside a split, the
  // first configured builder is the default. Only reviews share a checkout.
  const workers = stage.role === 'build' ? stage.workers.slice(0, 1) : stage.workers;
  const scope = run.stages.slice(0, index + 1).findLast((s) => s.slice)?.slice;
  const verify = attempt > 1 && stage.role === 'review';
  const fix = attempt > 1 && stage.role === 'build';
  // Carry only the checklist that the immediately preceding builder addressed.
  const builder = verify
    ? (
        await tx.query<Task>(
          "select workspace,receipt from workflow_tasks where run_id=$1 and stage_id=$2 and status='completed' order by stage_attempt desc,finished_at desc limit 1",
          [run.id, stage.workspace.fromStageId ?? run.stages[index - 1]?.id]
        )
      ).rows[0]
    : undefined;
  const blockers = rework?.blockers ?? builder?.workspace?.pass?.blockers ?? [];
  const count = blockers.length + (blockers.length === 1 ? ' blocker' : ' blockers');
  const ids =
    blockers
      .slice(0, 3)
      .map((f) => f.id)
      .join(', ') + (blockers.length > 3 ? ' and ' + (blockers.length - 3) + ' more' : '');
  const priorStage = source.stages[source.current_stage_index];
  const reviewer =
    fix && ids && priorStage.role === 'review' && priorStage.workers.length === 1
      ? (await face(tx, source, priorStage.workers[0].id, priorStage.name)).name
      : undefined;
  const credit = reviewer ? ' from ' + reviewer : '';
  const goal = fix
    ? (
        'Rework pass ' +
        attempt +
        ': ' +
        (ids ? 'fix ' + count + credit + ' (' + ids + ')' : 'apply requested changes')
      ).slice(0, 220)
    : verify
      ? 'Verification pass ' +
        attempt +
        ': ' +
        (ids ? 'verify fixes for ' + count + ' and ' : '') +
        'check rework changes'
      : stage.goal;
  const list = blockers
    .map((f, i) => {
      const resolution = builder?.receipt?.findings?.find((r) => r.id === f.id)?.resolution;
      return [
        String(i + 1) + '. ' + f.id,
        f.file && f.file + (f.line ? ':' + f.line : ''),
        f.summary,
        resolution && [resolution.status, resolution.note].filter(Boolean).join(' ')
      ]
        .filter(Boolean)
        .join(' · ');
    })
    .join('\n');
  const focus = [
    fix &&
      (ids
        ? 'Rework pass ' +
          attempt +
          '. Fix these open blockers' +
          credit +
          '. Report each exact ID as fixed or deferred in report_handoff.'
        : goal),
    verify && goal,
    verify && builder?.receipt?.summary,
    list,
    !builder?.receipt && extra
  ]
    .filter(Boolean)
    .join('\n\n');
  for (const worker of workers) {
    const task = randomUUID();
    const brief = [
      (fix || verify) && focus,
      (fix || verify) && 'Original stage brief (reference)',
      worker.instructions,
      stage.goal,
      stage.briefTemplate,
      stage.item && 'Your assignment only: ' + JSON.stringify(stage.item),
      stage.issues && 'Fix these assigned blockers: ' + JSON.stringify(stage.issues),
      ...Object.values(run.artifacts).map((a) => a.title + '\n' + a.content),
      !fix && !verify && focus,
      scope &&
        'This branch covers only the following part of the approved spec. Implement or review only this scope and verify its acceptance criteria.\n' +
          sliceText(scope)
    ]
      .filter(Boolean)
      .join('\n\n');
    const pass =
      fix || verify
        ? { blockers, focusLength: focus.length, originalLength: brief.length }
        : undefined;
    await tx.query(
      `insert into workflow_tasks(id,run_id,stage_id,agent_id,title,brief,goal,target,workspace,
       status,stage_attempt,loop_count) values($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued',$10,$11)`,
      [
        task,
        run.id,
        stage.id,
        worker.id,
        run.title,
        brief,
        goal,
        JSON.stringify(worker.target),
        JSON.stringify({ ...workspace, pass }),
        attempt,
        attempt - 1
      ]
    );
    if (stage.dependsOn) {
      for (const id of stage.dependsOn) {
        const prior = { ...run, current_stage_index: run.stages.findIndex((s) => s.id === id) };
        await sendHandoff(tx, prior, run, stage, task, worker.id, attempt, blockers);
      }
    } else await sendHandoff(tx, source, run, stage, task, worker.id, attempt, blockers);
    if (fix && blockers.length)
      await event(tx, run.id, 'rework_checklist', { required: blockers.map((f) => f.id) }, task);
  }
}

// One explicit request authorizes one revision, even if the approved plan
// has no automatic rounds left. Never rewind a parallel run by array index.
export async function returnToBuilders(
  db: Db,
  id: string,
  version: number,
  task: string,
  chat: string,
  ids: string[],
  note: string
) {
  return db.transaction(async (tx) => {
    const run = await locked(tx, id);
    if (
      !run ||
      run.version !== version ||
      run.status !== 'needs_user' ||
      !ids.length ||
      new Set(ids).size !== ids.length ||
      (await stageFileInputPending(tx, run, task))
    )
      return false;
    const review = run.stages[run.current_stage_index];
    const {
      rows: [paused]
    } = await tx.query<Pick<Task, 'receipt' | 'agent_id'>>(
      `select receipt,agent_id from workflow_tasks where id=$1 and run_id=$2 and stage_id=$3 and status='waiting_user'`,
      [task, id, review.id]
    );
    if (!paused?.receipt) return false;
    const builders = await reviewBuilders(tx, run, paused.receipt);
    const selected = builders.filter((b) => ids.includes(b.id));
    if (selected.length !== ids.length) return false;
    const names = selected.map((b) => b.worker + ' · ' + b.name).join(', ');
    if (
      !(await recordInput(tx, run, {
        task,
        chat,
        text: 'You sent changes back to ' + names + '.' + (note ? ' ' + note : '')
      }))
    )
      return false;

    // The review delivered findings. Its original receipt stays intact and
    // the run cannot finish until the new integration passes a fresh review.
    await tx.query("update workflow_tasks set status='completed' where id=$1", [task]);
    await event(tx, id, 'path_approved', { builders: ids }, task);
    revise(run, review, {
      ...paused.receipt,
      findings: assignments(paused.receipt, paused.agent_id, selected, note)
    });
    await persistStages(tx, run, 'revising');
    await schedulePaths(tx, run);
    return true;
  });
}

// The run lock serializes completion, approval and admission. A task row is a
// durable claim on a stage. Retrying changes that row, never its siblings.
async function schedulePaths(tx: Tx, run: Run) {
  const { rows } = await tx.query<Task & { approved: boolean }>(
    `select t.*,exists(select 1 from workflow_events e where e.run_id=t.run_id
      and e.task_id=t.id and e.kind='path_approved') as approved
      from workflow_tasks t where run_id=$1`,
    [run.id]
  );
  const tasks = new Map(rows.map((t) => [t.stage_id, t]));
  const ready = new Map<string, string>();
  let active = -1;
  let waiting = -1;
  let gate = -1;
  for (const [index, step] of run.stages.entries()) {
    const task = tasks.get(step.id);
    if (!task) {
      const inputs = step.dependsOn!;
      if (!inputs.every((id) => ready.has(id))) continue;
      const context = new Set(inputs);
      // Preserve the original brief and acceptance criteria across the join.
      if (step.integrate || step.role === 'review') {
        context.add(run.stages[0].id);
        for (const input of integrationInputs(run, step)) context.add(input.id);
      }
      const previous = step.revisionOf && tasks.get(step.revisionOf)?.receipt;
      const brief = [
        ...[...context].map((id) => ready.get(id)),
        previous &&
          (step.integrate
            ? 'This is a fresh integration. Reapply any necessary integration work from the previous pass and rerun its checks.'
            : 'Verify the previous review findings and failed checks against the new combined files.'),
        previous &&
          JSON.stringify({
            summary: previous.summary,
            guidance: previous.guidance,
            checks: previous.checks.map(({ name, passed }) => ({ name, passed })),
            findings: previous.findings
          })
      ]
        .filter(Boolean)
        .join('\n\n');
      await queueStep(tx, run, index, brief, undefined, run);
      if (active < 0) active = index;
      if (inputs.length > 1) record('team.paths', { outcome: 'joined' });
      continue;
    }
    if (task.status === 'queued' || task.status === 'running') {
      if (active < 0) active = index;
    } else if (task.status !== 'completed') {
      if (waiting < 0) waiting = index;
    } else if (step.gate === 'pause' && !task.approved) {
      if (gate < 0) gate = index;
    } else {
      const result = task.receipt!;
      const agent = await face(tx, run, task.agent_id, step.name, task.target);
      ready.set(
        step.id,
        JSON.stringify({
          step: index + 1,
          id: step.id,
          ...(step.group && { files: result.changedFiles?.slice(0, 100).map((f) => f.path) }),
          name: step.name,
          agent: agent.name,
          summary: result.summary,
          checks: result.checks.map(({ name, passed }) => ({ name, passed })),
          findings: result.findings
        })
      );
    }
  }
  // Let independent workers finish. Present one blocked task or gate at a
  // time so a reply can never reach a sibling or override a failed check.
  if (active >= 0) return transition(tx, run, 'running', active);
  if (waiting >= 0) {
    const status = tasks.get(run.stages[waiting].id)!.status;
    return transition(
      tx,
      run,
      status === 'paused_quota' || status === 'interrupted' ? status : 'needs_user',
      waiting
    );
  }
  if (gate >= 0) return transition(tx, run, 'waiting_gate', gate);
  if (ready.size !== run.stages.length) throw Error('Missing workflow dependency');
  await transition(tx, run, 'completed', run.stages.length - 1);
}

// Report and settlement share the same rules. Re-evaluate under the run lock
// at settlement because other reviewers may still be working.
export function reportState(stage: Step, result: HandoffReceipt, reported: boolean): TaskStatus {
  if (result.outcome === 'failed' || result.outcome === 'blocked') return 'waiting_user';
  if (stage.dependsOn && (!result.summary.trim() || result.findings?.some(activeBlocker)))
    return 'waiting_user';
  const fixable = stage.role === 'review' && result.findings?.some(activeBlocker);
  if (!fixable && result.checks.some((c) => !c.passed)) return 'waiting_user';
  if (stage.interaction === 'collaborate') return 'waiting_alignment';
  if (
    (stage.role === 'review' && !reported) ||
    (result.outcome === 'findings' && !result.findings?.length)
  )
    return 'waiting_user';
  return 'completed';
}

async function unresolved(tx: Tx, stage: Step, task: Task, result: HandoffReceipt) {
  if (
    stage.issues?.some(
      (issue) =>
        !result.findings?.some((f) => f.id === issue.id && f.resolution?.status === 'fixed')
    )
  )
    return 'Resolve each assigned finding and report its ID as fixed.';
  if (stage.role !== 'build' || task.stage_attempt <= 1) return;
  const checklist = await tx.query<{ payload: { required: string[] } }>(
    "select payload from workflow_events where run_id=$1 and task_id=$2 and kind='rework_checklist'",
    [task.run_id, task.id]
  );
  const ids = checklist.rows[0]?.payload.required ?? [];
  const missing = ids.filter(
    (id) => !result.findings?.some((f) => f.id === id && f.resolution?.status === 'fixed')
  );
  if (
    result.findings?.some((f) => f.resolution?.status === 'deferred' && f.severity === 'blocking')
  )
    return 'A rework blocker was deferred.';
  if (missing.length) return 'Awaiting resolution for ' + missing.join(', ') + '.';
}

// undefined means clear, null means blocked without a safe loop.
async function reworkTarget(tx: Tx, run: Run, task: Task, findings: ReturnType<typeof reconcile>) {
  const stage = run.stages[run.current_stage_index];
  if (stage.role !== 'review' || !(findings.agreed.length || findings.single.length)) return;
  const loop = stage.loop;
  if (!loop || task.stage_attempt > (loop.maxLoops ?? 3)) return null;
  const index = run.stages.findIndex((s) => s.id === loop.backToStageId && s.role === 'build');
  if (index < 0 || index >= run.current_stage_index) return null;
  const eligible = await tx.query(
    `select 1 from workflow_tasks where run_id=$1 and stage_id=$2 and status='completed'
       and not exists (select 1 from workflow_events where run_id=$1 and kind='review'
       and payload->>'signature'=$3 and payload->>'stage'=$4) limit 1`,
    [run.id, loop.backToStageId, findings.signature, stage.id]
  );
  return eligible.rows.length ? index : null;
}

export async function handoffPreview(tx: Tx, run: Run, task: Task, result: HandoffReceipt) {
  const stage = run.stages[run.current_stage_index];
  const state = reportState(stage, result, true);
  const pause = (reason = '') =>
    (reason ? reason + ' ' : '') +
    'Finishing this turn will pause for user input.' +
    (result.guidance
      ? ''
      : ' Report again with guidance asking one specific question. Give your recommendation in summary.');
  const issue = listProblem(run, stage.id, result);
  if (issue) return pause(issue);
  if (canRevise(run, stage, result))
    return 'The assigned builders will revise their work before a fresh integration and review.';
  if (state === 'waiting_alignment') return 'Finishing this turn will wait for user alignment.';
  if (state === 'waiting_user') return pause();
  const reason = await unresolved(tx, stage, task, result);
  if (reason) return pause(reason);
  const reviews = [{ reviewer: task.agent_id, receipt: result }];
  if (stage.workers?.length > 1 && stage.role !== 'build') {
    const peers = await tx.query<Task>(
      'select * from workflow_tasks where run_id=$1 and stage_id=$2 and stage_attempt=$3 and id<>$4',
      [run.id, stage.id, task.stage_attempt, task.id]
    );
    for (const peer of peers.rows) {
      if (!peer.receipt || peer.status !== 'completed')
        return 'The stage must wait for the other workers before it can advance.';
      reviews.push({ reviewer: peer.agent_id, receipt: peer.receipt });
    }
  }
  const index = await reworkTarget(tx, run, task, reconcile(reviews));
  if (index === null) return pause('Blocking findings remain.');
  if (index !== undefined)
    return (
      'Finishing this turn will send the blockers back to ' +
      run.stages[index].name +
      ' for rework.'
    );
  if (stage.gate === 'pause') return 'Finishing this turn will pause for user review.';
  if (stage.dependsOn) {
    const next = run.stages.filter((s) => s.dependsOn?.includes(stage.id));
    return next.length
      ? 'Each following step waits for all its inputs: ' + next.map((s) => s.name).join(', ') + '.'
      : 'Finishing this turn will complete the run.';
  }
  const next = run.stages[run.current_stage_index + 1];
  return next
    ? 'Finishing this turn will hand off to ' + next.name + '.'
    : 'Finishing this turn will complete the run.';
}

export async function settle(
  db: Db,
  task: Task,
  result: HandoffReceipt,
  state: TaskStatus,
  pairs: unknown = []
) {
  let paused = false;
  const queued = await db.transaction(async (tx) => {
    const run = await locked(tx, task.run_id);
    if (!run || !['running', 'aligning'].includes(run.status)) return false;
    const paths = run.stages[0]?.dependsOn !== undefined;
    const stage = paths
      ? run.stages.find((s) => s.id === task.stage_id)
      : run.stages[run.current_stage_index];
    if (!stage || stage.id !== task.stage_id) return false;
    if (
      paths &&
      (state === 'failed' ||
        (state === 'completed' && reportState(stage, result, true) !== 'completed'))
    )
      state = 'waiting_user';
    const revisions =
      paths && ['waiting_user', 'completed'].includes(state) && canRevise(run, stage, result);
    if (revisions) state = 'completed';
    if (state === 'completed') {
      const reason =
        listProblem(run, stage.id, result) || (await unresolved(tx, stage, task, result));
      if (reason) {
        state = 'waiting_user';
        result = { ...result, summary: result.summary + '\n' + reason };
      }
    }
    const done = await tx.query(
      `update workflow_tasks set status=$2,receipt=$3,finished_at=now()
       where id=$1 and run_id=$4 and status in ('running','aligning')
       and (workspace->>'claim') is not distinct from $5::text returning id`,
      [task.id, state, JSON.stringify(result), run.id, task.workspace?.claim ?? null]
    );
    if (!done.rows.length) return false;
    if (paths && task.workspace.seal && state === 'completed')
      await tx.query('update workflow_tasks set workspace=workspace||$2::jsonb where id=$1', [
        task.id,
        JSON.stringify({ seal: task.workspace.seal })
      ]);
    await event(tx, run.id, state, { attempt: task.stage_attempt }, task.id);
    if (paths) {
      if (state === 'cancelled') {
        await cancelTasks(tx, [run.id]);
        await transition(tx, run, 'cancelled');
        return false;
      }
      if (state === 'completed') {
        if (revisions) {
          revise(run, stage, result);
          await persistStages(tx, run, 'revising');
        } else if (expand(run, stage, result)) await persistStages(tx, run, 'expanded');
      }
      if (state !== 'completed') record('team.paths', { outcome: 'blocked' });
      await schedulePaths(tx, run);
      paused = true;
      return true;
    }
    const peers = (
      await tx.query<Task>(
        'select * from workflow_tasks where run_id=$1 and stage_id=$2 and stage_attempt=$3 order by id',
        [run.id, stage.id, task.stage_attempt]
      )
    ).rows;
    if (peers.some((p) => ['queued', 'running', 'aligning'].includes(p.status))) return false;
    const stopped =
      peers.find((p) => p.status === 'failed' || p.status === 'cancelled') ??
      peers.find((p) => p.status === 'waiting_user' || p.status === 'interrupted') ??
      peers.find((p) => p.status !== 'completed');
    if (stopped) {
      const s = stopped.status;
      paused = s === 'waiting_user';
      await transition(
        tx,
        run,
        s === 'waiting_alignment' ||
          s === 'paused_quota' ||
          s === 'interrupted' ||
          s === 'failed' ||
          s === 'cancelled'
          ? s
          : 'needs_user'
      );
      return false;
    }
    const findings = reconcile(
      peers.map((p) => ({ reviewer: p.agent_id, receipt: p.receipt! })),
      pairs
    );
    if (stage.role === 'review') {
      const index = await reworkTarget(tx, run, task, findings);
      await event(tx, run.id, 'review', {
        ...findings,
        stage: stage.id,
        attempt: task.stage_attempt
      });
      if (index !== undefined) {
        if (index === null) {
          await tx.query(
            "update workflow_tasks set status='waiting_user' where run_id=$1 and stage_id=$2 and stage_attempt=$3",
            [run.id, stage.id, task.stage_attempt]
          );
          paused = true;
          await transition(tx, run, 'needs_user');
          return false;
        }
        await enqueue(tx, run, index, '', { blockers: [...findings.agreed, ...findings.single] });
        return true;
      }
    }
    if (stage.gate === 'pause') {
      await transition(tx, run, 'waiting_gate');
      return false;
    }
    await enqueue(
      tx,
      run,
      run.current_stage_index + 1,
      stage.role === 'review'
        ? JSON.stringify({
            agreed: findings.agreed,
            single: findings.single,
            suggestions: findings.suggestions,
            reviews: peers.map((p) => p.receipt?.summary)
          })
        : peers
            .map((p) =>
              p.receipt?.findings?.length
                ? JSON.stringify({ summary: p.receipt.summary, findings: p.receipt.findings })
                : p.receipt?.summary
            )
            .join('\n')
    );
    return true;
  });
  if (paused) await restoreWorkflowInputs(db, task.run_id);
  return queued;
}

export type BuilderChoice = Step['workers'][number] & { choice?: string };

export async function decide(
  db: Db,
  id: string,
  version: number,
  action: 'align' | 'refine' | 'advance',
  content: string,
  input: (BuildSlice | string)[] = [],
  alternatives: BuilderChoice[] = []
) {
  const ok = await db.transaction(async (tx) => {
    const run = await locked(tx, id);
    if (!run || version !== run.version) return false;
    const stage = run.stages[run.current_stage_index];
    if (
      !stage.workers &&
      !(action === 'advance' && run.current_stage_index === run.stages.length - 1)
    )
      return false;
    if (stage.dependsOn) {
      if (action !== 'advance' || run.status !== 'waiting_gate' || input.length) return false;
      const { rows } = await tx.query<Task>(
        "select id from workflow_tasks where run_id=$1 and stage_id=$2 and status='completed'",
        [id, stage.id]
      );
      if (rows.length !== 1 || stage.gate !== 'pause') return false;
      await event(tx, id, 'path_approved', {}, rows[0].id);
      await schedulePaths(tx, run);
      return true;
    }
    const nextStage = run.stages[run.current_stage_index + 1];
    const builds = parseBuilds(input);
    if (
      !builds ||
      (builds.length &&
        (action !== 'align' ||
          nextStage?.role !== 'build' ||
          nextStage.workspace.mode !== 'new_worktree' ||
          !!nextStage.pull ||
          !nextStage.workers?.length))
    )
      return false;
    const assigned = builds.map((b) =>
      b.agentId
        ? (nextStage.workers.find((w) => w.id === b.agentId) ??
          alternatives.find((w) => (w.choice ?? w.id) === b.agentId))
        : nextStage.workers[0]
    );
    if (assigned.some((w) => !w)) return false;
    if (action === 'advance') {
      if (run.status === 'needs_user' && nextStage && stage.interaction !== 'collaborate') {
        if (await stageFileInputPending(tx, run)) return false;
        const accepted = await tx.query(
          `update workflow_tasks set status='completed' where run_id=$1 and stage_id=$2
           and status='waiting_user' and stage_attempt=(select max(stage_attempt) from workflow_tasks where run_id=$1 and stage_id=$2) returning id`,
          [run.id, stage.id]
        );
        if (!accepted.rows.length) return false;
        await event(tx, run.id, 'stage_accepted', { stage: stage.id, next: nextStage.id });
      } else if (run.status !== 'waiting_gate') return false;
    } else {
      if (run.status !== 'waiting_alignment') return false;
      if (action === 'align' && !content.trim()) return false;
      if (action === 'refine' && !content.trim()) return false;
      const next = action === 'align' ? 'completed' : 'queued';
      const changed = await tx.query(
        `update workflow_tasks set status=$3,brief=case when $3='queued' then brief||$4 else brief end
        where run_id=$1 and stage_id=$2 and status='waiting_alignment' returning id`,
        [
          id,
          stage.id,
          next,
          '\n\nRefinement requested. This draft has not been approved.\n' + content
        ]
      );
      if (changed.rows.length !== 1) throw Error('Alignment changed');
      if (action === 'refine') {
        await transition(tx, run, 'aligning');
        return true;
      }
      const name = stage.artifactName ?? stage.id;
      if (Object.hasOwn(run.artifacts, name)) throw Error('Already aligned');
      run.artifacts[name] = {
        name,
        stageId: stage.id,
        title: stage.name,
        content,
        alignedByUser: true,
        approvedAt: new Date().toISOString()
      };
      if (stage.gate === 'pause' && !builds.length) {
        await transition(tx, run, 'waiting_gate');
        return true;
      }
    }
    if (builds.length) {
      // A branch owns its review, rework loop and sign-off. Preserve the same parent,
      // source and batch, and copy only the approved immutable stage snapshot.
      const index = run.current_stage_index + 1;
      const ids = [run.id, ...builds.slice(1).map(() => randomUUID())];
      const initiative = randomUUID();
      for (const [i, slice] of builds.entries()) {
        const branch = structuredClone(run);
        branch.id = ids[i];
        branch.title = slice.title;
        const builder = assigned[i]!;
        const build = branch.stages[index];
        build.slice = slice;
        build.workers = [
          { id: builder.id, target: builder.target, instructions: builder.instructions }
        ];
        build.agentId = builder.id;
        build.parallelism = 'single';
        delete build.agentIds;
        if (slice.agentId && !nextStage.workers.some((w) => w.id === slice.agentId))
          delete build.targetOverride;
        const wave = slice.wave ?? 1;
        if (i === 0) {
          await tx.query(
            `update workflow_runs set title=$2,stages=$3,batch_id=coalesce(batch_id,$4),
            initiative_id=$4,initiative_title=$5,build_wave=$6 where id=$1`,
            [run.id, branch.title, JSON.stringify(branch.stages), initiative, run.title, wave]
          );
        } else {
          await tx.query(
            `insert into workflow_runs(id,batch_id,folder_id,parent_chat_id,workflow_id,title,source_ref,status,stages,artifacts,soft_token_alert,initiative_id,initiative_title,build_wave)
 select $2,batch_id,folder_id,parent_chat_id,workflow_id,$3,source_ref,'draft',$4,$5,soft_token_alert,initiative_id,initiative_title,$6 from workflow_runs where id=$1`,
            [
              run.id,
              branch.id,
              branch.title,
              JSON.stringify(branch.stages),
              JSON.stringify(run.artifacts),
              wave
            ]
          );
          branch.version = 1;
        }
        await event(tx, branch.id, 'build_split', {
          source: run.id,
          ids,
          index: i,
          initiative,
          wave,
          sliceId: slice.id
        });
        await enqueue(tx, branch, index, '', undefined, run);
      }
      return true;
    }
    const prior =
      action === 'advance' && stage.interaction !== 'collaborate'
        ? (
            await tx.query<{ receipt: HandoffReceipt }>(
              `select receipt from workflow_tasks where run_id=$1 and stage_id=$2 and status='completed'
       and stage_attempt=(select max(stage_attempt) from workflow_tasks where run_id=$1 and stage_id=$2) order by id`,
              [run.id, stage.id]
            )
          ).rows
            .map((p) =>
              JSON.stringify({ summary: p.receipt?.summary, findings: p.receipt?.findings })
            )
            .join('\n')
        : '';
    await enqueue(tx, run, run.current_stage_index + 1, prior);
    return true;
  });
  if (ok && action === 'advance') await restoreWorkflowInputs(db, id);
  return ok;
}

export async function recover(db: Db, live: string[]) {
  await db.transaction(async (tx) => {
    // Never replay a claimed launch. A restart can interrupt setup before the first worker.
    await tx.query("update workflow_proposals set status='interrupted' where status='launching'");
    // A new process cannot confirm that a previous provider session is still resumable.
    await tx.query("update workflow_tasks set escalation=null where status='paused_quota'");
    const rows = await tx.query<{ run_id: string }>(
      `update workflow_tasks set status='interrupted' where status in ('running','queued','aligning')
       and (child_chat_id is null or not (child_chat_id=any($1::text[]))) returning run_id`,
      [live]
    );
    for (const id of new Set(rows.rows.map((r) => r.run_id))) {
      const run = await locked(tx, id);
      if (run && ['running', 'aligning'].includes(run.status)) {
        if (run.stages[0]?.dependsOn) await schedulePaths(tx, run);
        else await transition(tx, run, 'interrupted');
      }
    }
  });
  await restoreWorkflowInputs(db);
}

// Only a positive confirmation for the exact PR approved in the final drawer
// can stand in for Finish task. Saving the dependency and finishing are atomic.
export async function finishMergedWave(
  db: Db,
  id: string,
  version: number,
  expected: Pick<import('../live/pull-watch.ts').Job, 'repo' | 'number' | 'sha' | 'base'>,
  job: import('../live/pull-watch.ts').Job | null | undefined
) {
  const sha = job?.mergeSha;
  if (
    !job ||
    !job.merge ||
    job.state !== 'merged' ||
    !sha ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    job.repo !== expected.repo ||
    job.number !== expected.number ||
    job.sha !== expected.sha ||
    job.base !== expected.base
  )
    return false;
  return db.transaction(async (tx) => {
    const run = await locked(tx, id);
    if (
      !run ||
      run.version !== version ||
      run.status !== 'waiting_gate' ||
      run.current_stage_index !== run.stages.length - 1
    )
      return false;
    const dependent = await tx.query(
      `select 1 from workflow_runs r join workflow_runs later on
      r.initiative_id=later.initiative_id and r.build_wave<later.build_wave where r.id=$1`,
      [id]
    );
    if (!dependent.rows.length) return false;
    await event(tx, id, 'wave_merge', { repo: job.repo, sha, account: job.account });
    await transition(tx, run, 'completed');
    return true;
  });
}
