import type { AccessChoice } from '@uuli/contract';
import type { Tx } from '@uuli/memory';
import { join } from 'node:path';
import { treeKey } from '../folder-defaults.ts';
import { getSet } from '../live/changes.ts';
import { hashOf, steps } from '../live/journal.ts';
import { sessionOf } from '../live/session.ts';
import { inspectProjectGit, linked, type Worktree } from '../live/worktree.ts';
import type { Run, Step, Task } from './engine.ts';
import { capture } from './integration.ts';

// Follow only explicit checkout handoffs, never the previous position in a plan.
export function sharedLineage(stages: Step[], step: Step): Step[] {
  const path = [step];
  let at = stages.indexOf(step);
  while (at >= 0 && step.project && step.workspace.mode === 'shared_worktree') {
    const from = step.workspace.fromStageId;
    if (!from || !step.dependsOn?.includes(from)) break;
    const index = stages.findIndex((s) => s.id === from);
    if (index < 0 || index >= at || stages[index].project !== step.project) break;
    at = index;
    step = stages[at];
    path.push(step);
    if (step.integrate && step.workspace.mode === 'new_worktree') return path;
  }
  return [];
}

export function sharedOrigin(stages: Step[], step: Step) {
  return sharedLineage(stages, step).at(-1);
}

type Scope = { chat: string; session: string; tree: Worktree; signal: AbortSignal };
type Source = Scope & { owner: string; seal: string };
export type Continuation = Source & { next: string };

async function source(tx: Tx, run: Run, task: Task, scope: Scope, status: 'running' | 'completed') {
  const stage = run.stages.find((s) => s.id === task.stage_id);
  if (!stage || stage.resultsOnly || task.target.mode === 'plan') return;
  const path = sharedLineage(run.stages, stage);
  const origin = path.at(-1);
  const { tree, chat, session } = scope;
  if (
    !origin ||
    scope.signal.aborted ||
    !tree.initial ||
    sessionOf(chat)?.id !== session ||
    !linked(tree)
  )
    return;
  const consumers = run.stages.filter((s) => s.seedFrom === origin.id).map((s) => s.id);
  const { rows } = await tx.query<Task>(
    `select t.* from workflow_tasks t join chats c on c.id=t.child_chat_id
     where t.run_id=$1 and t.stage_id=any($2::text[]) and c.archived_at is null
       and c.context=$3 and c.folder_id is not distinct from $4
       and not exists(select 1 from workflow_tasks where run_id=$1 and stage_id=any($5::text[]))`,
    [run.id, path.map((s) => s.id), 'handoff:' + run.parent_chat_id, run.folder_id, consumers]
  );
  if (rows.length !== path.length) return;
  for (const step of path) {
    const row = rows.find((r) => r.stage_id === step.id);
    if (
      !row ||
      row.workspace.checkout !== tree.folder ||
      row.workspace.mode !== step.workspace.mode ||
      row.workspace.fromStageId !== step.workspace.fromStageId ||
      (step === stage
        ? row.id !== task.id ||
          row.child_chat_id !== chat ||
          row.status !== status ||
          row.target.mode === 'plan' ||
          row.workspace.claim !== task.workspace.claim
        : row.status !== 'completed')
    )
      return;
  }
  const input = rows.find((r) => r.stage_id === origin.id)!;
  if (!input.workspace.integrated || !input.workspace.seal || !input.child_chat_id) return;
  const saved = (
    await tx.query<{ value: Worktree }>('select value from settings where key=$1', [
      treeKey(input.child_chat_id)
    ])
  ).rows[0]?.value;
  if (
    !saved ||
    saved.folder !== tree.folder ||
    saved.branch !== tree.branch ||
    saved.common !== tree.common ||
    saved.source !== tree.source ||
    saved.initial !== tree.initial ||
    !linked(saved)
  )
    return;
  return {
    ...scope,
    owner: input.id,
    seal: input.workspace.continuationSeal ?? input.workspace.seal
  };
}

function allowed(access: AccessChoice) {
  return (
    access.liveReads && access.liveWrites && !access.privateMode && access.aiReadsText !== false
  );
}

export async function startContinuation(
  tx: Tx,
  run: Run,
  task: Task,
  scope: Scope,
  access: AccessChoice
) {
  if (!allowed(access)) return;
  const prior = await source(tx, run, task, scope, 'running');
  if (!prior) return;
  const before = await capture(scope.tree, access);
  if (before.seal !== prior.seal) return;
  const cursor = steps().at(-1)?.id;
  return async (current: AccessChoice): Promise<Continuation | undefined> => {
    if (!allowed(current) || scope.signal.aborted) return;
    const after = await capture(scope.tree, current);
    if (after.seal === prior.seal) return;
    const journal = steps();
    const index = cursor ? journal.findIndex((s) => s.id === cursor) : -1;
    if (cursor && index === -1) return;
    const writes = journal
      .slice(index + 1)
      .filter(
        (s) =>
          s.chat === scope.chat &&
          s.done &&
          s.ok &&
          !s.undone &&
          ['write', 'create', 'edit'].includes(s.kind) &&
          s.after &&
          s.after !== s.before
      );
    // Each new version must come from this turn's file tools. Never
    // carry a native or unrelated edit into another worker's checkout.
    for (const name of new Set([...before.files.keys(), ...after.files.keys()])) {
      const old = before.files.get(name);
      const text = after.files.get(name);
      if (old === text) continue;
      if (text === undefined) return;
      let hash = old === undefined ? undefined : hashOf(old);
      for (const write of writes) {
        if (write.path !== join(scope.tree.folder, name)) continue;
        if (hash === undefined && write.before !== null) {
          // A clean tracked file was absent from the earlier diff.
          const { folder, common, initial } = scope.tree;
          const original = await inspectProjectGit(folder, common, [
            '--no-replace-objects',
            'cat-file',
            'blob',
            initial + ':' + name
          ]);
          if (original === null) return;
          hash = hashOf(original);
        }
        const set = getSet(write.set);
        if (
          set?.workerTask !== task.id ||
          set.sessionId !== scope.session ||
          set.chat !== scope.chat ||
          set.folder !== scope.tree.folder ||
          (hash ?? null) !== write.before
        )
          return;
        hash = write.after!;
      }
      if (hash !== hashOf(text)) return;
    }
    return { ...prior, next: after.seal };
  };
}

// The run is locked. A live plan change or another consumer can invalidate this update.
export async function advanceContinuation(tx: Tx, run: Run, task: Task, change: Continuation) {
  const current = await source(tx, run, task, change, 'completed');
  if (!current || current.owner !== change.owner || current.seal !== change.seal) return;
  const updated = await tx.query(
    `update workflow_tasks set workspace=workspace||$2::jsonb
     where id=$1 and status='completed' and coalesce(workspace->>'continuationSeal',workspace->>'seal')=$3 returning id`,
    [current.owner, JSON.stringify({ continuationSeal: change.next }), current.seal]
  );
  return updated.rows.length === 1;
}
