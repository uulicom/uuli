import { concurrentReaders } from '../../chats/workflow-paths.ts';
import { error } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory, type Tx } from '@uuli/memory';
import { z } from 'zod';
import { faster, supportsAuto, type ChatChoice, type ChatMode } from '../../chats/models.ts';
import { chatChoiceKey } from '../chat-models.ts';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { developerIdentityMatches, resolvedFolder } from '../folder-defaults.ts';
import { addable } from '../live/write-scope.ts';
import { installsOn } from '../live/installs.ts';
import { revokeWorkerPermissions } from '../live/worker-grants.ts';
import { sessionOf, setPreset } from '../live/session.ts';
import { logPreset } from '../live/mode.ts';
import { logApproval } from '../approval-history.ts';
import { event, type Run, type Step, type Task } from './engine.ts';
import { workers, type Worker } from './active.ts';
import { restoreWorkflowInputs } from './input.ts';

const key = z.string().min(1).max(100);
const request = z
  .object({
    runId: key.optional(),
    batchId: key.optional(),
    version: z.number().int().optional(),
    stageRole: z.enum(['build', 'all']).default('build'),
    mode: z.enum(['plan', 'ask', 'edits', 'approve', 'auto']),
    restart: z.boolean().optional()
  })
  .refine((v) => !!v.runId !== !!v.batchId && (!v.restart || (!!v.runId && v.mode === 'auto')));

// Check the same folder identity again at admission. A saved agent is never a grant.
export async function approvedProject(
  tx: Tx,
  folder: string,
  stage: Step,
  access: AccessChoice | null
) {
  if (
    !folder ||
    !access?.agent ||
    !access.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false ||
    !stage.project
  )
    error(409);
  const { id, defaults } = await resolvedFolder(tx, folder);
  const grant = defaults.developer;
  const root = addable(stage.project, access);
  const direct = stage.handoff?.developer?.isolated === false;
  if (
    !root.ok ||
    (!direct && root.kind !== 'code') ||
    defaults.project !== stage.project ||
    defaults.isolated !== !direct ||
    grant?.scope !== 'folder' ||
    !grant.identity ||
    !developerIdentityMatches(grant.identity, id, root.path, undefined, direct) ||
    (stage.handoff &&
      (!developerIdentityMatches(
        stage.handoff.developer?.identity,
        id,
        root.path,
        undefined,
        direct
      ) ||
        stage.handoff.path !== root.path)) ||
    stage.workers.some((w) => !w.target.profileId || !supportsAuto(w.target.cli))
  )
    error(409);
  return root.path;
}

function choiceInMode(choice: ChatChoice, mode: ChatMode, project?: string): ChatChoice {
  const next = { ...choice, mode };
  if (mode === 'auto') next.autoProject = project;
  else delete next.autoProject;
  return next;
}

type Change = {
  chat: string;
  choice: ChatChoice;
  session?: string;
  worker?: Worker;
  pause: boolean;
};

// A chat picker changes only its own active task. The run picker can also change future steps.
export async function setRunMode(
  input: unknown,
  current?: { task: string; session?: string; profile: string },
  reviewed?: { parent: string; runs: Run[] }
) {
  const parsed = request.safeParse(input);
  if (!parsed.success) error(400);
  const { runId, batchId, mode, stageRole, restart, version } = parsed.data;
  const { db } = await memory();
  const changes: Change[] = [];
  const { count, downloads } = await db.transaction(async (tx) => {
    const runs = reviewed
      ? await tx.query<Run>(
          "select * from workflow_runs where parent_chat_id=$1 and id=any($2::text[]) and status not in ('completed','cancelled','failed') order by id for update",
          [reviewed.parent, reviewed.runs.map((r) => r.id)]
        )
      : await tx.query<Run>(
          `select * from workflow_runs
      where ${runId ? 'id' : 'batch_id'}=$1 and status not in ('completed','cancelled','failed')
      order by id for update`,
          [runId ?? batchId]
        );
    if (
      reviewed &&
      (runs.rows.length !== reviewed.runs.length ||
        runs.rows.some(
          (run) =>
            !reviewed.runs.some(
              (r) => r.id === run.id && r.version === run.version && run.folder_id === r.folder_id
            )
        ))
    )
      error(409);
    const access =
      (await tx.query<{ value: AccessChoice }>("select value from settings where key='access'"))
        .rows[0]?.value ?? null;
    let count = 0;
    for (const run of runs.rows) {
      if (!reviewed && version !== undefined && run.version !== version) error(409);
      // A single index cannot describe which parallel workers have been
      // reviewed. Keep mid-run changes scoped to the selected worker chat.
      if (run.stages[0]?.dependsOn) {
        if (!current) error(409);
        const { rows } = await tx.query<Task>(
          "select stage_id from workflow_tasks where run_id=$1 and id=$2 and status='running'",
          [run.id, current.task]
        );
        run.current_stage_index = run.stages.findIndex((s) => s.id === rows[0]?.stage_id);
        if (mode !== 'plan' && concurrentReaders(run.stages).has(rows[0]?.stage_id))
          error(409, 'Parallel readers of the same checkout must stay in Plan mode.');
      }
      const stage = run.stages[run.current_stage_index];
      if (!stage?.workers) error(409);
      const affected = run.stages
        .slice(run.current_stage_index)
        .filter((s) => (current ? s === stage : stageRole === 'all' || s.role === 'build'));
      if (!affected.length) continue;
      if (affected.some((s) => s.resultsOnly && mode !== 'plan'))
        error(409, 'This plan only shares results.');
      if (
        reviewed &&
        faster(mode) &&
        affected.some(
          (step) =>
            step.handoff?.developer?.isolated === false ||
            !['new_worktree', 'shared_worktree'].includes(step.workspace.mode)
        )
      )
        error(409);
      const tasks = (
        await tx.query<Task & { checkout?: string }>(
          `select *, workspace->>'checkout' as checkout from workflow_tasks where run_id=$1 and stage_id=$2
        and stage_attempt=(select max(stage_attempt) from workflow_tasks where run_id=$1 and stage_id=$2)
        and status not in ('completed','failed','cancelled') for update`,
          [run.id, stage.id]
        )
      ).rows;
      const ids = [
        run.parent_chat_id,
        ...tasks.flatMap((t) => (t.child_chat_id ? [t.child_chat_id] : []))
      ];
      const chats = await tx.query<TitledChat>(
        `select id,title,title_private,created_at from chats where
        id=any($1::text[]) and archived_at is null and folder_id is not distinct from $2
        and (id=$3 or context='handoff:'||$3)`,
        [ids, run.folder_id, run.parent_chat_id]
      );
      if (chats.rows.length !== ids.length || (await markedPrivate(chats.rows, tx)).size)
        error(409);
      let source: string | undefined;
      for (const step of affected) {
        delete step.permissions;
        if (faster(mode)) {
          const path = await approvedProject(tx, run.folder_id, step, access);
          if (step === stage) source = path;
        }
        for (const w of step.workers) {
          if (current && w.id !== tasks.find((t) => t.id === current.task)?.agent_id) continue;
          w.target.mode = mode;
        }
        if (step.handoff)
          step.handoff.choice = choiceInMode(step.handoff.choice, mode, step.project);
      }
      if (affected.includes(stage))
        for (const task of tasks) {
          if (current && current.task !== task.id) continue;
          if (
            !supportsAuto(task.target.cli) ||
            !task.target.profileId ||
            (current && current.profile !== task.target.profileId)
          )
            error(409);
          await tx.query(
            "update workflow_tasks set target=jsonb_set(target,'{mode}',to_jsonb($2::text)) where id=$1",
            [task.id, mode]
          );
          const chat = task.child_chat_id;
          const active = task.status === 'running';
          const worker = active && chat ? workers.get(chat) : undefined;
          // Do not race a checkout that has been claimed but has not opened the turn yet.
          if (active && (!worker?.turnSession || worker.task.id !== task.id || worker.modeChange))
            error(409);
          if (!chat) continue;
          const session = sessionOf(chat);
          if (
            (worker && worker.turnSession !== session?.id) ||
            (current && current.session !== session?.id) ||
            (source &&
              session &&
              ((session.worktree?.source ?? session.folder) !== source ||
                (task.checkout && session.folder !== task.checkout) ||
                (!session.worktree && !session.directDeveloper)))
          )
            error(409);
          const key = chatChoiceKey(chat);
          const old = (
            await tx.query<{ value: ChatChoice }>(
              'select value from settings where key=$1 for update',
              [key]
            )
          ).rows[0]?.value;
          if (!old && !active && !stage.handoff) continue;
          if (!old || old.profile !== task.target.profileId) error(409);
          const choice = choiceInMode(old, mode, stage.project);
          await tx.query('update settings set value=$2 where key=$1', [
            key,
            JSON.stringify(choice)
          ]);
          if (restart && worker && session?.preset?.native) error(409);
          changes.push({
            chat,
            choice,
            worker,
            session: session?.id,
            pause:
              (mode === 'plan' && old.mode !== 'plan') ||
              (!!session?.preset?.native && mode !== 'auto')
          });
        }
      await tx.query(
        'update workflow_runs set stages=$2,version=version+1,updated_at=now() where id=$1',
        [run.id, JSON.stringify(run.stages)]
      );
      await event(tx, run.id, 'mode_changed', { mode, scope: current ? 'task' : stageRole });
      count++;
    }
    if (!count || ((current || restart) && !changes.some((c) => c.worker))) error(409);
    return { count, downloads: mode === 'auto' && installsOn(access) };
  });
  // Never interrupt the previous turn until the replacement target is durable.
  for (const { chat, session, worker, choice, pause } of changes) {
    revokeWorkerPermissions([chat]);
    const live = sessionOf(chat);
    if (!session || live?.id !== session) continue;
    if (worker && (restart || pause)) {
      worker.modeChange = restart ? 'restart' : 'pause';
      if (restart) worker.restartSession = session;
    }
    if (!(mode === 'auto' && live.preset?.native) && (faster(mode) || live.preset))
      setPreset(chat, session, choice.profile, mode, downloads);
    if (worker?.modeChange) worker.controller?.abort();
  }
  for (const { chat, choice, session } of changes) {
    await logApproval(chat, 'chat-mode', faster(mode) ? 'allowed' : 'revoked', 'chat');
    if (session && faster(mode)) await logPreset(chat, choice, downloads);
  }
  if (reviewed) {
    for (const run of reviewed.runs) await restoreWorkflowInputs(db, run.id);
  } else await restoreWorkflowInputs(db, runId);
  return { count };
}
