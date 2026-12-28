import type { HandoffFinding, HandoffReceipt } from '@uuli/contract';
import type { Tx } from '@uuli/memory';
import { activeBlocker } from '../../chats/review-findings.ts';
import { face } from './cards.ts';
import type { Run, Task } from './engine.ts';
import { integrationInputs } from './expansion.ts';

// The final review can return work only to the current integration's inputs.
// Several of them can be the same agent. The stage identifies the checkout.
export async function reviewBuilders(tx: Tx, run: Run, result: HandoffReceipt | null) {
  const review = run.stages[run.current_stage_index];
  // Older paused tasks can lack workspace and receipt metadata. Keep their
  // ordinary question cards available when restoring the whole stream.
  const source = review.workspace?.fromStageId;
  if (
    !result ||
    run.current_stage_index !== run.stages.length - 1 ||
    review.role !== 'review' ||
    review.workspace?.mode !== 'shared_worktree' ||
    !source ||
    !review.dependsOn?.includes(source) ||
    !(
      result.guidance?.trim() ||
      (result.outcome === 'blocked' && result.summary?.trim()) ||
      result.findings?.some(activeBlocker) ||
      result.checks?.some((c) => !c.passed)
    )
  )
    return [];
  const inputs = integrationInputs(run, review);
  if (!inputs.length) return [];
  const { rows } = await tx.query<Pick<Task, 'stage_id' | 'agent_id' | 'target' | 'receipt'>>(
    `select t.stage_id,t.agent_id,t.target,t.receipt from workflow_tasks t
     join chats c on c.id=t.child_chat_id
     where t.run_id=$1 and t.stage_id=any($2::text[]) and t.status='completed'
     and t.workspace->>'seal' is not null and t.workspace->>'checkout' is not null
     and c.archived_at is null and c.context=$3 and c.folder_id is not distinct from $4`,
    [run.id, inputs.map((s) => s.id), 'handoff:' + run.parent_chat_id, run.folder_id]
  );
  // Even untouched inputs must still be available for the next integration.
  const tasks = new Map(rows.map((t) => [t.stage_id, t]));
  if (tasks.size !== inputs.length || rows.length !== inputs.length) return [];
  const blockers = result.findings?.filter(activeBlocker) ?? [];
  const mentioned = new Set(
    [result.guidance, result.summary, ...blockers.map((f) => f.summary)]
      .join(' ')
      .split(/[\s"'\x60()[\]{},:;!?]+/)
      .map((s) => s.replace(/^\.\//, '').replace(/\.$/, ''))
  );
  const owners = new Map<string, Set<string>>();
  for (const task of rows)
    for (const file of task.receipt?.changedFiles ?? []) {
      const ids = owners.get(file.path) ?? new Set<string>();
      ids.add(task.stage_id);
      owners.set(file.path, ids);
    }
  const builders = [];
  for (const step of inputs) {
    const task = tasks.get(step.id)!;
    if (
      step.role !== 'build' ||
      step.integrate ||
      step.resultsOnly ||
      task.target.mode === 'plan' ||
      step.workers.length !== 1 ||
      task.agent_id !== step.workers[0].id
    )
      continue;
    const agent = await face(tx, run, task.agent_id, 'Builder', task.target);
    const files = (task.receipt?.changedFiles ?? []).map((f) => f.path);
    const matches = files.filter(
      (path) =>
        owners.get(path)?.size === 1 &&
        (mentioned.has(path) || blockers.some((f) => f.file === path))
    );
    builders.push({
      id: step.id,
      name: step.item?.title ?? step.name,
      worker: agent.name,
      suggested: !!matches.length || blockers.some((f) => f.owner === step.id),
      files: matches.length ? matches : files
    });
  }
  return builders;
}

// Preserve issue IDs for the resolution check. A question without structured
// findings still needs a concrete assignment that must be reported fixed.
export function assignments(
  result: HandoffReceipt,
  reviewer: string,
  selected: { id: string; files: string[] }[],
  note: string
) {
  const blockers = result.findings?.filter(activeBlocker) ?? [];
  const context = [
    result.guidance,
    result.summary,
    ...result.checks.filter((c) => !c.passed).map((c) => c.name)
  ]
    .filter(Boolean)
    .join('\n');
  return selected.flatMap(({ id: owner }): HandoffFinding[] => {
    const assigned = blockers.filter((f) => {
      if (selected.some((b) => b.id === f.owner)) return f.owner === owner;
      const path = f.file;
      const matches = path ? selected.filter((b) => b.files.includes(path)) : [];
      // Never drop an unowned issue. The user explicitly picked these builders.
      return matches.length !== 1 || matches[0].id === owner;
    });
    if (assigned.length)
      return assigned.map((f) => ({
        ...f,
        owner,
        summary: [f.summary, note].filter(Boolean).join('\n')
      }));
    return [
      {
        id: 'review-request',
        owner,
        severity: 'blocking',
        raisedBy: [reviewer],
        summary: [context || blockers.map((f) => f.summary).join('\n'), note]
          .filter(Boolean)
          .join('\n')
      }
    ];
  });
}
