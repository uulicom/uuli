import { join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import type { Tx } from '@uuli/memory';
import { visibleRun } from './autonomy.ts';
import { sharedOrigin } from './continuation.ts';
import type { Run, Task } from './engine.ts';
import { hashOf, image, steps, type StepState } from '../live/journal.ts';
import { integrationPaths, type Worktree } from '../live/worktree.ts';
import { NEW_TEXT_MAX, secondLook } from '../live/write-scope.ts';
import { treeKey } from '../folder-defaults.ts';

type FileReview = { name: string; text: string; before: string | null; why: string | null };
type Recovery = {
  source: string;
  sourceChat?: string;
  count: number;
  tasks: string[];
  problem?: string;
};
export type Review = { task: string; files: FileReview[]; digest: string; recovery?: Recovery };
export type RecoveryGrant = {
  source: string;
  expected: string;
  next: string;
  tasks: string[];
  scope: string;
};

// Rewind in memory only. A complete match to the saved snapshot is required
// before any earlier text can be shown, even on a manual recovery.
export function reviewedEdits(
  tree: Pick<Worktree, 'folder' | 'initial'>,
  current: Map<string, string>,
  expected: string,
  chats: Set<string>,
  journal: StepState[] = steps(),
  read: typeof image = image
): FileReview[] | undefined {
  const names = new Map([...current.keys()].map((name) => [join(tree.folder, name), name]));
  const previous = new Map(current);
  const touched = new Set<string>();
  let bytes = 0;
  for (let i = journal.length - 1; i >= 0; i--) {
    const step = journal[i];
    if (!chats.has(step.chat) || !step.done || !step.ok || step.undone) continue;
    if (!['create', 'write', 'edit'].includes(step.kind)) continue;
    const name = names.get(step.path);
    if (!name) continue;
    const text = previous.get(name);
    if (text === undefined || hashOf(text) !== step.after) return;
    if (step.before === null) previous.delete(name);
    else {
      const before = read(step.before);
      if (
        !before ||
        before.length > NEW_TEXT_MAX ||
        (bytes += before.length) > 8_000_000 ||
        hashOf(before) !== step.before ||
        /[\0\ufffd]/.test(before.toString())
      )
        return;
      previous.set(name, before.toString());
    }
    touched.add(name);
    if (hashOf(JSON.stringify([tree.initial, [...previous]])) !== expected) continue;
    return [...touched].sort().flatMap((name) => {
      const before = previous.get(name) ?? null;
      const text = current.get(name)!;
      return text === before
        ? []
        : [{ name, before, text, why: secondLook(name, before, text, false) }];
    });
  }
}

// Bind approval to the exact waiting tasks, including their stored worktrees.
// Never change the baseline under a builder that has already copied it.
async function scopeFor(tx: Tx, run: Run, owner: string) {
  const stage = run.stages[run.current_stage_index];
  const source = run.stages.find((s) => s.id === stage.seedFrom);
  if (
    !source?.integrate ||
    !source.project ||
    !stage.group ||
    stage.integrate ||
    stage.issues ||
    !(await visibleRun(tx, run))
  )
    return;
  const { rows } = await tx.query<Task>(
    'select * from workflow_tasks where run_id=$1 order by id',
    [run.id]
  );
  const input = rows.find((t) => t.id === owner && t.stage_id === source.id);
  if (
    !input?.child_chat_id ||
    !input.workspace.checkout ||
    !input.workspace.integrated ||
    input.status !== 'completed' ||
    !input.workspace.seal
  )
    return;
  const consumers = run.stages.filter((s) => s.seedFrom === source.id);
  const group = consumers.filter((s) => s.group?.id === stage.group!.id);
  const targets = rows.filter((t) => consumers.some((s) => s.id === t.stage_id));
  if (
    !group.length ||
    targets.length !== group.length ||
    group.some(
      (s) =>
        s.integrate ||
        s.issues ||
        s.project !== source.project ||
        s.workspace.mode !== 'new_worktree' ||
        targets.filter((t) => t.stage_id === s.id).length !== 1
    )
  )
    return;
  const chats = new Set<string>();
  for (const step of run.stages) {
    if (sharedOrigin(run.stages, step) !== source) continue;
    const task = rows.find((t) => t.stage_id === step.id);
    if (
      task?.status === 'completed' &&
      task.child_chat_id &&
      task.target.mode !== 'plan' &&
      task.workspace.mode === 'shared_worktree' &&
      task.workspace.fromStageId === step.workspace.fromStageId &&
      task.workspace.checkout === input.workspace.checkout
    )
      chats.add(task.child_chat_id);
  }
  const keys = [treeKey(input.child_chat_id)];
  for (const task of targets) {
    if (
      !task.child_chat_id ||
      task.status !== 'interrupted' ||
      task.workspace.integrated ||
      task.workspace.mode !== 'new_worktree' ||
      !task.workspace.checkout ||
      task.target.mode === 'plan'
    )
      return;
    keys.push(treeKey(task.child_chat_id));
  }
  const saved = await tx.query<{ key: string; value: Worktree }>(
    'select key,value from settings where key=any($1::text[])',
    [keys]
  );
  const trees = keys.map((key) => saved.rows.find((r) => r.key === key)?.value);
  const root = trees[0];
  if (
    !root ||
    root.folder !== input.workspace.checkout ||
    new Set(trees.map((t) => t?.folder)).size !== keys.length
  )
    return;
  const destinations: Worktree[] = [];
  for (const [i, task] of targets.entries()) {
    const dest = trees[i + 1];
    if (
      !dest ||
      dest.folder !== task.workspace.checkout ||
      dest.initial !== root.initial ||
      dest.source !== root.source ||
      dest.common !== root.common
    )
      return;
    destinations.push(dest);
  }
  const tasks = targets.map((t) => t.id);
  const scope = hashOf(
    JSON.stringify([
      run.id,
      run.version,
      stage.id,
      group,
      owner,
      trees,
      targets.map((t) => [
        t.id,
        t.stage_id,
        t.stage_attempt,
        t.child_chat_id,
        t.workspace,
        t.target
      ]),
      [...chats]
    ])
  );
  return { chats, tasks, destinations, scope };
}

export async function recoveryReview(
  tx: Tx,
  run: Run,
  task: Task,
  input: Task,
  tree: Worktree,
  expected: string,
  snapshot?: { files: Map<string, string>; seal: string }
): Promise<{ review: Review; grant?: RecoveryGrant }> {
  const source = run.stages.find((s) => s.id === input.stage_id)!.name;
  const scope = await scopeFor(tx, run, input.id);
  const tasks = scope?.tasks ?? [task.id];
  const recovery = {
    source,
    sourceChat: input.child_chat_id ?? undefined,
    count: tasks.length,
    tasks
  };
  const blocked = (problem: string) => ({
    review: { task: task.id, files: [], digest: '', recovery: { ...recovery, problem } }
  });
  if (!scope || !tasks.includes(task.id))
    return blocked(
      'Some steps may already have used a different copy. Check their chats before starting a new run.'
    );
  if (!snapshot)
    return blocked(
      'Check the earlier copy for missing or unsupported files. Uuli hasn’t copied anything.'
    );
  const { files, seal: next } = snapshot;
  try {
    for (const dest of scope.destinations) {
      if ((await integrationPaths(dest)).length)
        return blocked('A destination already has changes. Check those files before continuing.');
    }
    const edits = reviewedEdits(tree, files, expected, scope.chats);
    if (edits?.length) {
      const grant = { source: input.id, expected, next, tasks, scope: scope.scope };
      return {
        review: {
          task: task.id,
          files: edits,
          digest: hashOf(JSON.stringify([grant, edits])),
          recovery
        },
        grant
      };
    }
  } catch {
    // A missing checkout or incomplete local history cannot confer approval.
  }
  return blocked(
    'Uuli couldn’t verify every change against the earlier copy. Inspect the work in its chat or stop this run. Your files are untouched.'
  );
}

// Called under the run lock after reconstructing the exact review. Each task
// still verifies the new seal and its own write permissions before any copy.
export async function acceptRecovery(tx: Tx, run: Run, grant: RecoveryGrant) {
  const access = (
    await tx.query<{ value: AccessChoice }>("select value from settings where key='access'")
  ).rows[0]?.value;
  if (
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false ||
    (await scopeFor(tx, run, grant.source))?.scope !== grant.scope
  )
    return false;
  const updated = await tx.query(
    `update workflow_tasks set workspace=workspace||$1::jsonb where id=$2 and run_id=$3 and status='completed'
     and coalesce(workspace->>'continuationSeal',workspace->>'seal')=$4 returning id`,
    [JSON.stringify({ continuationSeal: grant.next }), grant.source, run.id, grant.expected]
  );
  if (!updated.rows.length) return false;
  const queued = await tx.query(
    `update workflow_tasks set status='queued', finished_at=null, escalation=null,
     workspace=workspace-'integrationApproval' where run_id=$1 and id=any($2::text[]) and status='interrupted' returning id`,
    [run.id, grant.tasks]
  );
  if (queued.rows.length !== grant.tasks.length) throw Error('The waiting steps changed');
  return true;
}
