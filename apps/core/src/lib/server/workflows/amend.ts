import { randomUUID } from 'node:crypto';
import type { Tx } from '@uuli/memory';
import { z } from 'zod';
import { concurrentReaders, livePathProblem } from '../../chats/workflow-paths.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { supersedeSummary } from './posted.ts';
import { schedulePaths, type Run, type Step } from './engine.ts';

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !hasToken(s) && !/[\p{Cf}\x00-\x08\x0b-\x1f\x7f]/u.test(s));
const key = text(100);
export const changeSchema = z.strictObject({
  op: z.enum(['extend', 'append', 'insert', 'parallel', 'replace', 'remove', 'rewire']),
  batch: z
    .strictObject({
      build: text(2000),
      combine: text(2000),
      review: text(2000),
      max: z.number().int().min(1).max(16),
      concurrency: z.number().int().min(1).max(16),
      builderStepId: key.optional()
    })
    .optional()
    .describe(
      'Only for extend. Give each assignment, the maximum items and simultaneous workers. Reuses the latest integration and review team.'
    ),
  stepId: key
    .optional()
    .describe(
      'Target step ID. Insert before it or work in parallel alongside it. Omit for append and extend.'
    ),
  name: text(100).optional(),
  goal: text(3000).optional(),
  agentId: key.optional().describe('An agent already approved for this run.'),
  role: z.enum(['pm', 'plan', 'build', 'review', 'verify', 'research', 'custom']).optional(),
  after: z
    .array(key)
    .min(1)
    .max(63)
    .optional()
    .describe('Direct input step IDs. Required for rewire.'),
  filesFrom: key.optional().describe('Continue the checkout of this direct dependency.')
});
export type Change = z.infer<typeof changeSchema>;
type Worker = Step['workers'][number];
type Proposal = { stages: Step[]; stepId: string } | { error: string };
const reject = (error: string) => ({ error });
const targeted = 'Choose an upcoming step. Started and queued work stays in place.';
const rank = ['plan', 'ask', 'edits', 'approve', 'auto'];
const guard = 'Keep the approved checks, worktree sources, revision loops and pauses in place.';

function assignment(
  stages: Step[],
  agent: string | undefined,
  role: Step['role'],
  specialist?: Worker
) {
  // Use a single reviewed snapshot. Never combine one step's command access
  // with another's editing mode, even for the same person.
  const matches = stages.flatMap((s) =>
    s.workers.filter((w) => w.id === agent).map((w) => ({ step: s, worker: w }))
  );
  matches.sort((a, b) => rank.indexOf(a.worker.target.mode) - rank.indexOf(b.worker.target.mode));
  const source = matches[0];
  const selected = specialist ?? source?.worker;
  if (!selected || (specialist && agent && specialist.id !== agent)) return;
  const worker = structuredClone(selected);
  if (
    !specialist &&
    !worker.standIn &&
    ['build', 'verify'].includes(role) &&
    source.step.role === role &&
    !source.step.resultsOnly &&
    !source.step.integrate &&
    matches.every(
      (m) => JSON.stringify(m.step.permissions) === JSON.stringify(source.step.permissions)
    )
  ) {
    return { workers: [worker], agentId: worker.id, permissions: source.step.permissions };
  }
  worker.target.mode = 'plan';
  return { workers: [worker], agentId: worker.id, permissions: undefined };
}

function addedStep(
  root: Step,
  name: string,
  goal: string,
  role: Step['role'],
  owner: NonNullable<ReturnType<typeof assignment>>,
  inputs?: string[],
  from?: string
): Step {
  return {
    id: 'added-' + randomUUID(),
    name,
    goal,
    role,
    gate: 'auto',
    interaction: 'autonomous',
    parallelism: 'single',
    dependsOn: inputs,
    workspace: from ? { mode: 'shared_worktree', fromStageId: from } : { mode: 'new_worktree' },
    project: root.project,
    chatProject: root.chatProject,
    coordinate: root.coordinate,
    resultsOnly: root.resultsOnly,
    briefTemplate: '',
    ...owner
  };
}

// Conversion is only safe before any loop, alignment or skipped step. Keep
// sequential semantics whenever the operation doesn't require a graph.
function graph(stages: Step[], claimed: Set<string>, current: number) {
  if (
    stages.some(
      (s, i) =>
        s.loop ||
        s.agentIds ||
        s.workers.length !== 1 ||
        s.interaction !== 'autonomous' ||
        (i < current && (!claimed.has(s.id) || s.gate === 'pause'))
    )
  )
    return false;
  for (const [i, s] of stages.entries()) {
    s.dependsOn = i ? [stages[i - 1].id] : [];
    if (s.workspace.mode === 'shared_worktree') s.workspace.fromStageId ??= s.dependsOn[0];
  }
  return true;
}

function prerequisites(stages: Step[], inputs: string[]) {
  const set = new Set(inputs);
  for (const s of stages.toReversed())
    if (set.has(s.id)) for (const id of s.dependsOn ?? []) set.add(id);
  return set;
}

function validChange(change: Change, specialist?: Worker) {
  const { op, stepId, name, goal, role, agentId, after, filesFrom } = change;
  if (op === 'extend')
    return !!(
      name &&
      goal &&
      (specialist || agentId) &&
      change.batch &&
      !stepId &&
      !after &&
      !filesFrom &&
      (!role || ['plan', 'pm', 'custom'].includes(role))
    );
  if (change.batch || (op === 'append') !== !stepId) return false;
  if (op === 'rewire' || op === 'remove')
    return (
      !name &&
      !role &&
      !goal &&
      !agentId &&
      !specialist &&
      (op === 'rewire' ? !!after : !after && !filesFrom)
    );
  if (op === 'replace')
    return !!(name || goal || agentId || specialist) && !after && !filesFrom && !role;
  return !!(name && goal && (agentId || specialist));
}

// A complete second batch is one decision. Reuse exact reviewed worker snapshots,
// never accept a workspace path, mode, provider or new grant from the model.
export function continuation(stages: Step[], id?: string) {
  const review = stages.at(-1);
  if (
    !review ||
    review.resultsOnly ||
    review.role !== 'review' ||
    !review.dependsOn ||
    review.workers.length !== 1
  )
    return;
  const join = stages.find((s) => s.id === review.workspace.fromStageId && s.integrate);
  if (
    !join ||
    !review.dependsOn.includes(join.id) ||
    join.workers.length !== 1 ||
    join.workers[0].target.mode === 'plan'
  )
    return;
  const candidates = stages.filter(
    (s) =>
      join.dependsOn?.includes(s.id) &&
      s.role === 'build' &&
      !s.integrate &&
      s.workers.length === 1 &&
      !s.workers[0].standIn &&
      s.workers[0].target.mode !== 'plan'
  );
  const builder = id ? candidates.find((s) => s.id === id) : candidates[0];
  if (
    !builder ||
    (!id &&
      candidates.some(
        (s) =>
          JSON.stringify([s.workers, s.permissions, s.gate]) !==
          JSON.stringify([builder.workers, builder.permissions, builder.gate])
      ))
  )
    return;
  const limit = builder.forEach ?? builder.group;
  return {
    builder,
    join,
    review,
    max: limit?.max ?? candidates.length,
    concurrency: limit?.concurrency ?? 1
  };
}

export async function previewAmend(
  tx: Tx,
  run: Run,
  input: Change,
  specialist?: Worker
): Promise<Proposal> {
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success || !validChange(parsed.data, specialist))
    return reject(
      'Provide a name, goal and teammate for new work. Target an existing ID for other edits. Change dependencies with rewire.'
    );
  const change = parsed.data;
  const { op, stepId, goal, name, agentId, after, filesFrom } = change;
  const stages = structuredClone(run.stages);
  const first = stages[0];
  if (
    !['running', 'aligning', 'needs_user', 'waiting_alignment', 'waiting_gate'].includes(
      run.status
    ) ||
    !first ||
    stages.some(
      (s) =>
        !s.workers?.length ||
        s.handoff ||
        s.slice ||
        s.pull ||
        s.project !== first.project ||
        !!s.resultsOnly !== !!first.resultsOnly
    )
  )
    return reject('Choose a current team plan with one approved project or a results-only plan.');
  const rows = await tx.query<{ stage_id: string; status: string }>(
    'select stage_id,status from workflow_tasks where run_id=$1',
    [run.id]
  );
  const claimed = new Set(rows.rows.map((t) => t.stage_id));
  const index = stepId ? stages.findIndex((s) => s.id === stepId) : stages.length;
  const target = stages[index];
  if (index < 0 || (target && op !== 'parallel' && claimed.has(target.id))) return reject(targeted);
  if (!first.dependsOn && op !== 'append' && index <= run.current_stage_index && op !== 'parallel')
    return reject(targeted);
  if (!first.dependsOn && (op === 'parallel' || op === 'rewire' || after)) {
    if (
      run.status !== 'running' ||
      claimed.size !== rows.rows.length ||
      !graph(stages, claimed, run.current_stage_index)
    )
      return reject(
        'This sequential plan needs its original order. Append a step or insert before an upcoming one.'
      );
  }
  const paths = !!first.dependsOn;
  const previous = stages[index - 1];
  const consumers = (id: string) => stages.filter((s) => s.dependsOn?.includes(id));
  let changedId = stepId!;
  if (op === 'extend') {
    const batch = change.batch!;
    const team = continuation(stages, batch.builderStepId);
    if (!team)
      return reject(
        'For another parallel build, finish the plan with review of an integration. Pick its builderStepId if more than one builder was approved. You can still append individual steps.'
      );
    const { builder, join, review } = team;
    if (
      rows.rows.some((t) => t.stage_id === join.id && t.status === 'completed') &&
      !(
        await tx.query(
          "select 1 from workflow_tasks where run_id=$1 and stage_id=$2 and status='completed' and workspace->>'seal' is not null and workspace->>'integrated'='true'",
          [run.id, join.id]
        )
      ).rows.length
    )
      return reject(
        'This earlier integration has no verified snapshot to copy. You can still append a read-only review.'
      );
    const planner = assignment(stages, agentId, 'plan', specialist);
    if (!planner) return reject('Choose a teammate or a temporary specialist to plan the items.');
    const list = addedStep(first, name!, goal!, 'plan', planner, [review.id], review.id);
    changedId = list.id;
    function reuse(template: Step, label: string, brief: string, input: string, shared = false) {
      const owner = {
        workers: structuredClone(template.workers),
        agentId: template.workers[0].id,
        permissions: template.permissions
      };
      return {
        ...addedStep(
          first,
          label,
          brief,
          template.role,
          owner,
          [input],
          shared ? input : undefined
        ),
        gate: template.gate
      };
    }
    const build = reuse(builder, 'Build each item', batch.build, list.id);
    build.forEach = { max: batch.max, concurrency: batch.concurrency };
    build.seedFrom = join.id;
    const combine = reuse(join, 'Combine changes', batch.combine, build.id);
    combine.integrate = true;
    combine.seedFrom = join.id;
    const check = reuse(review, 'Review changes', batch.review, combine.id, true);
    check.revisions = review.revisions;
    stages.push(list, build, combine, check);
  } else if (op === 'replace') {
    if (
      target.issues ||
      target.integrate ||
      target.interaction === 'collaborate' ||
      target.workers.length !== 1
    )
      return reject(guard);
    if ((target.role === 'review' || target.role === 'verify') && goal)
      return reject('Keep the existing verification goal. Add an extra check instead.');
    if (agentId || specialist) {
      const owner = assignment(stages, agentId, target.role, specialist);
      if (!owner) return reject('Choose a teammate approved for this run.');
      if (target.role === 'build' && owner.workers[0].target.mode === 'plan')
        return reject('Choose a teammate approved to build.');
      const nextMode = owner.workers[0].target.mode;
      if (
        rank.indexOf(nextMode) > rank.indexOf(target.workers[0].target.mode) ||
        (nextMode !== 'plan' &&
          JSON.stringify(owner.permissions) !== JSON.stringify(target.permissions))
      )
        return reject('Choose a teammate within the existing step’s permissions.');
      delete target.targetOverride;
      Object.assign(target, owner);
    }
    if (name) target.name = name;
    if (goal) target.goal = goal;
  } else if (op === 'remove') {
    const bridge =
      target.role !== 'build' && target.workers.every((w) => w.target.mode === 'plan')
        ? target.workspace.fromStageId
        : undefined;
    if (
      !previous ||
      target.role === 'review' ||
      target.role === 'verify' ||
      target.forEach ||
      target.integrate ||
      target.issues ||
      target.gate !== 'auto' ||
      target.interaction !== 'autonomous' ||
      target.loop ||
      stages.some(
        (s) =>
          s.loop?.backToStageId === target.id ||
          (!bridge && s.workspace.fromStageId === target.id) ||
          (s.dependsOn?.includes(target.id) && (s.integrate || s.forEach))
      ) ||
      (!paths && !bridge && stages[index + 1]?.workspace.mode === 'shared_worktree')
    )
      return reject(guard);
    if (bridge) {
      for (const s of stages) {
        if (s.workspace.fromStageId !== target.id) continue;
        if (claimed.has(s.id)) return reject(targeted);
        s.workspace.fromStageId = bridge;
      }
    }
    for (const step of consumers(target.id)) {
      if (claimed.has(step.id)) return reject(targeted);
      step.dependsOn = [
        ...new Set(step.dependsOn!.flatMap((id) => (id === target.id ? target.dependsOn! : id)))
      ];
    }
    stages.splice(index, 1);
  } else if (op === 'rewire') {
    if (
      target.integrate ||
      target.forEach ||
      target.issues ||
      target.revisions ||
      (target.workspace.fromStageId && filesFrom && target.workspace.fromStageId !== filesFrom)
    )
      return reject(guard);
    // A new route may add checkpoints, never skip the person's pauses or
    // take a previously approved review away from the work it verifies.
    const before = prerequisites(stages, target.dependsOn!);
    const next = prerequisites(stages, after!);
    if (
      stages.some(
        (s) =>
          before.has(s.id) &&
          !next.has(s.id) &&
          (s.gate === 'pause' ||
            s.role === 'review' ||
            s.role === 'verify' ||
            target.role === 'review' ||
            target.role === 'verify')
      )
    )
      return reject(guard);
    target.dependsOn = after!;
    if (filesFrom) target.workspace = { mode: 'shared_worktree', fromStageId: filesFrom };
  } else {
    const example = stages.find((s) => s.workers.some((w) => w.id === agentId));
    const role = change.role ?? example?.role ?? 'custom';
    const owner = assignment(stages, agentId, role, specialist);
    if (!owner) return reject('Choose an approved teammate or propose a specialist.');
    if (role === 'build' && owner.workers[0].target.mode === 'plan')
      return reject('Choose a teammate approved to build.');
    const beside = op === 'parallel';
    const adjacent = target?.dependsOn;
    const inputs = paths ? (after ?? (target ? adjacent! : [previous.id])) : undefined;
    if (!previous || (!inputs?.length && paths)) return reject('Keep the starting step in place.');
    let from = filesFrom;
    if (!first.resultsOnly) {
      if (op === 'append' && (!inputs || inputs.includes(previous.id))) from ??= previous.id;
      if (op === 'insert' && target.workspace.mode === 'shared_worktree')
        from ??= target.workspace.fromStageId ?? previous.id;
      if (
        beside &&
        target.workers.every((w) => w.target.mode === 'plan') &&
        owner.workers[0].target.mode === 'plan'
      )
        from ??= target.workspace.fromStageId;
    }
    if (!paths && from && from !== previous.id)
      return reject('Use the immediately preceding checkout for a sequential plan.');
    const step = addedStep(first, name!, goal!, role, owner, inputs, from);
    changedId = step.id;
    if (op === 'insert') {
      if (
        target.integrate ||
        target.forEach ||
        target.issues ||
        target.interaction === 'collaborate' ||
        previous.interaction === 'collaborate'
      )
        return reject(guard);
      if (paths) target.dependsOn = [...target.dependsOn!, step.id];
      if (target.workspace.mode === 'shared_worktree' && from) {
        if (from !== (target.workspace.fromStageId ?? previous.id)) return reject(guard);
        // Keep revision ownership on the integration or builder, even when
        // another check reads that checkout first.
        if (target.revisions || target.loop) {
          if (owner.workers[0].target.mode !== 'plan') return reject(guard);
          target.workspace.fromStageId = from;
        } else target.workspace.fromStageId = step.id;
      }
    }
    if (beside) {
      const successors = consumers(target.id);
      if (
        target.seedFrom ||
        successors.some(
          (s) =>
            claimed.has(s.id) ||
            s.forEach ||
            (s.integrate && (role !== 'build' || from || s.seedFrom)) ||
            s.issues
        )
      )
        return reject(guard);
      for (const s of successors) s.dependsOn!.push(step.id);
      if (!successors.length) {
        const reviewer = assignment(stages, target.workers[0].id, 'custom')!;
        stages.push(
          addedStep(
            first,
            'Team summary',
            'Combine both results into one handoff. Include outstanding concerns and next steps.',
            'custom',
            reviewer,
            [target.id, step.id],
            first.resultsOnly ? undefined : target.id
          )
        );
      }
    }
    stages.splice(index + Number(beside), 0, step);
  }
  if (stages.length > 64) return reject('Limit the plan to 64 steps.');
  if (
    first.resultsOnly &&
    stages.some(
      (s) =>
        s.workspace.mode !== 'new_worktree' ||
        s.integrate ||
        s.role === 'build' ||
        s.workers.some((w) => w.target.mode !== 'plan')
    )
  )
    return reject('Results-only plans cannot use a checkout or edit files.');
  if (paths) {
    for (const s of stages) {
      if (!s.seedFrom) continue;
      if (!prerequisites(stages, s.dependsOn ?? []).has(s.seedFrom)) return reject(guard);
    }
    const readers = concurrentReaders(stages);
    if (stages.some((s) => readers.has(s.id) && s.workers.some((w) => w.target.mode !== 'plan')))
      return reject('Parallel access to the same checkout requires Plan mode for every reader.');
    const integrated = new Set(
      rows.rows.filter((r) => r.status === 'completed').map((r) => r.stage_id)
    );
    const plan = new Set(
      stages.filter((s) => s.workers.every((w) => w.target.mode === 'plan')).map((s) => s.id)
    );
    const problem = livePathProblem(stages, { readers: plan, integrated });
    if (problem) return reject(problem);
  }
  return { stages, stepId: changedId };
}

// Caller holds the run lock and checks the reviewed version. A failed
// admission rolls back the plan, tasks and history in the same transaction.
export async function amend(
  tx: Tx,
  run: Run,
  change: Change,
  specialist?: Worker
): Promise<Proposal> {
  const result = await previewAmend(tx, run, change, specialist);
  if ('error' in result) return result;
  const paths = result.stages[0].dependsOn !== undefined;
  const current = run.stages[run.current_stage_index].id;
  const index = result.stages.findIndex((s) => s.id === current);
  const schedule = paths && run.status === 'running';
  const updated = await tx.query(
    'update workflow_runs set stages=$3,current_stage_index=$4,version=version+$5,updated_at=now() where id=$1 and version=$2 returning id',
    [run.id, run.version, JSON.stringify(result.stages), index, schedule ? 0 : 1]
  );
  if (!updated.rows.length)
    return reject('The plan changed. Read the latest version before applying this edit.');
  await supersedeSummary(tx, run);
  if (schedule)
    await schedulePaths(tx, { ...run, stages: result.stages, current_stage_index: index });
  return result;
}
