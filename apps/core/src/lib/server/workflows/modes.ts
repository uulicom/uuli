import { error } from '@sveltejs/kit';
import { memory, type Tx } from '@uuli/memory';
import { z } from 'zod';
import { workers } from './active.ts';
import { visibleRun } from './autonomy.ts';
import { event, locked, type Run, type Task } from './store-types.ts';
import { allows, modes, requireScope, ceiling, type Mode } from './envelope.ts';
import { WorkflowError } from './errors.ts';
import {
  updateWorkerMode,
  workerPermissionsCurrent,
  envelopePermissions
} from '../live/worker-grants.ts';
import { sessionOf } from '../live/session.ts';
import { developerIdentityMatches, resolvedFolder } from '../folder-defaults.ts';
import { addable } from '../live/write-scope.ts';
import type { AccessChoice } from '@uuli/contract';

export async function canElevate(tx: Tx, folder?: string, path?: string) {
  if (!folder || !path) return false;
  const { id, defaults } = await resolvedFolder(tx, folder);
  if (!defaults.project || !defaults.isolated || defaults.developer?.scope !== 'folder')
    return false;
  const access = (
    await tx.query<{ value: AccessChoice }>("select value from settings where key='access'")
  ).rows[0]?.value;
  if (
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false
  )
    return false;
  const root = addable(defaults.project, access);
  return (
    root.ok &&
    root.kind === 'code' &&
    root.path === path &&
    developerIdentityMatches(defaults.developer.identity, id, path)
  );
}
import { tasksFor, publish } from './runner.ts';

export async function changeModes(tx: Tx, run: Run, tasks: Task[], mode: Mode) {
  const scope = run.stages[0].envelope;
  for (const task of tasks) {
    const step = run.stages.find((s) => s.id === task.stage_id);
    if (!step || ((step.resultsOnly || step.mergeIds) && mode !== 'plan'))
      throw new WorkflowError('permission_denied');
    requireScope(scope, { ...task.target, mode }, 0, Date.now());
    task.target.mode = mode;
    step.workers[0].target.mode = mode;
    await tx.query('update workflow_tasks set target=$2 where id=$1', [
      task.id,
      JSON.stringify(task.target)
    ]);
  }
  await event(tx, run.id, 'worker_mode', { ids: tasks.map((t) => t.id), mode });
}
export function applyLiveModes(run: Run) {
  for (const [chat, w] of workers) {
    // A committed update carries the pre-transition version. A worker that
    // just refreshed under the run lock may already have seen a newer one.
    if (w.run.id !== run.id || w.run.version > run.version) continue;
    const step = run.stages.find((s) => s.id === w.task.stage_id);
    if (!step) continue;
    const scope = run.stages[0].envelope;
    const requested = step.workers[0].target.mode as Mode;
    const mode =
      !scope ||
      !allows(scope, w.task.target) ||
      step.resultsOnly ||
      modes.indexOf(requested) > modes.indexOf(ceiling(scope))
        ? 'plan'
        : requested;
    w.task.target.mode = mode;
    w.run.stages = run.stages;
    w.run.version = run.version + 1;
    if (!updateWorkerMode(chat, mode, step.permissions) && w.turnSession) {
      // Keep a revoked slot closed even if its worker has not settled yet.
      updateWorkerMode(chat, 'plan');
    }
  }
}
export async function setRunMode(
  input: unknown,
  current?: { task: string; session?: string; profile: string }
) {
  const parsed = z
    .object({
      runId: z.string(),
      version: z.number().int().optional(),
      mode: z.enum(modes),
      allowPackageInstalls: z.boolean().optional()
    })
    .safeParse(input);
  if (!parsed.success) error(400);
  const { runId, version, mode } = parsed.data;
  const { db } = await memory();
  const { run, count } = await db.transaction(async (tx) => {
    const run = await locked(tx, runId);
    const scope = run?.stages[0]?.envelope;
    const p = run?.stages[0]?.permissions;
    if (
      !run ||
      !scope ||
      !p ||
      (!current && version !== run.version) ||
      !workerPermissionsCurrent(p, run.parent_chat_id) ||
      !(await visibleRun(tx, run)) ||
      !['running', 'needs_user', 'paused_quota'].includes(run.status)
    )
      error(409);
    const tasks = (await tasksFor(tx, run.id)).filter((t) => {
      const s = run.stages.find((s) => s.id === t.stage_id);
      return (
        !s?.resultsOnly &&
        (!s?.mergeIds || mode === 'plan') &&
        (!current || t.id === current.task) &&
        !['cancelled', 'completed', 'failed'].includes(t.status)
      );
    });
    if (
      !tasks.length ||
      (current &&
        tasks.some(
          (t) =>
            !t.child_chat_id ||
            sessionOf(t.child_chat_id)?.id !== current.session ||
            t.target.profileId !== current.profile
        ))
    )
      error(409);
    if (!current || modes.indexOf(mode) > modes.indexOf(ceiling(scope))) {
      if (mode !== 'plan' && !scope.project) error(409);
      if (mode === 'auto' && scope.posture !== 'auto_worktree') {
        // Validate the same durable developer choice as the launch card. Never create one here.
        if (!(await canElevate(tx, run.folder_id, scope.project?.path))) error(409);
      }
      if (mode !== 'auto') {
        delete scope.autoForAll;
        delete scope.allowDependencySetup;
        delete scope.allowPackageInstalls;
        if (mode === 'plan') scope.allowLocalPreviews = false;
      } else if (
        scope.posture !== 'auto_worktree' ||
        (!current && parsed.data.allowPackageInstalls !== undefined)
      ) {
        delete scope.allowDependencySetup;
        scope.allowPackageInstalls = !current && parsed.data.allowPackageInstalls === true;
      }
      scope.posture = mode === 'auto' ? 'auto_worktree' : mode;
      scope.version++;
      const grant = envelopePermissions(run.parent_chat_id, p.folders, scope);
      // A mode change is not a renewal. Keep child revocations and inherited limits.
      grant.revision = p.revision;
      grant.generation = p.generation;
      if (p.parentSession) grant.parentSession = p.parentSession;
      if (scope.allowPackageInstalls && !grant.autoCommands) error(409);
      if (!workerPermissionsCurrent(grant, run.parent_chat_id)) error(409);
      for (const stage of run.stages) stage.permissions = grant;
    }
    await changeModes(tx, run, tasks, mode);
    await publish(tx, run);
    return { run, count: tasks.length };
  });
  applyLiveModes(run);
  return { count };
}
