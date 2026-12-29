import { randomUUID } from 'node:crypto';
import type { HandoffReceipt } from '@uuli/contract';
import type { Tx } from '@uuli/memory';
import { activeBlocker } from '../../chats/review-findings.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { record } from '../diagnostics.ts';
import type { Run, Step } from './engine.ts';

export function listLimit(run: Run, id: string) {
  const limits = run.stages.flatMap((s) =>
    s.forEach && s.dependsOn?.includes(id) ? [s.forEach.max] : []
  );
  return limits.length ? Math.min(...limits) : 0;
}
export function listProblem(run: Run, id: string, result: HandoffReceipt) {
  const max = listLimit(run, id);
  if (!max) return '';
  const items = result.items;
  return !items?.length ||
    items.length > max ||
    items.some((i) => !i.title.trim() || !i.brief.trim() || hasToken(i.title + i.brief)) ||
    new Set(items.map((i) => i.title.trim().toLowerCase())).size !== items.length
    ? 'Report between 1 and ' + max + ' distinct items with a title and a brief for each.'
    : '';
}

// Only data comes from the producer. Agents, grants and limits come from the reviewed template.
export function expand(run: Run, source: Step, result: HandoffReceipt) {
  if (!listLimit(run, source.id) || listProblem(run, source.id, result)) return false;
  const replacements = new Map<string, string[]>();
  const next: Step[] = [];
  for (const s of run.stages) {
    if (s.forEach && s.dependsOn?.includes(source.id)) {
      const group = { id: s.id, concurrency: s.forEach.concurrency, max: s.forEach.max };
      const copies = result.items!.map((item, i): Step => ({
        ...s,
        id: 'item-' + randomUUID(),
        group,
        forEach: undefined,
        name: s.name + ' · ' + item.title,
        item: { ...item, index: i + 1, count: result.items!.length }
      }));
      replacements.set(
        s.id,
        copies.map((c) => c.id)
      );
      next.push(...copies);
    } else
      next.push({ ...s, dependsOn: s.dependsOn?.flatMap((id) => replacements.get(id) ?? [id]) });
  }
  run.stages = next;
  return true;
}

export function integrationInputs(run: Run, step: Step) {
  const join = run.stages.find((s) => s.integrate && s.id === step.workspace.fromStageId);
  return run.stages.filter((s) => join?.dependsOn?.includes(s.id));
}
export function canRevise(run: Run, step: Step, result: HandoffReceipt) {
  if (
    step.role !== 'review' ||
    !step.revisions ||
    result.outcome !== 'findings' ||
    !result.summary.trim() ||
    result.checks.some((c) => !c.passed)
  )
    return false;
  const builders = integrationInputs(run, step);
  const blockers = result.findings?.filter(activeBlocker) ?? [];
  return (
    !!blockers.length &&
    blockers.every((f) => builders.some((b) => b.id === f.owner && b.role === 'build'))
  );
}

// A fresh integration and review follow only the builders with assigned blockers.
// Keep earlier attempts immutable and reuse each responsible builder's own checkout.
export function revise(run: Run, review: Step, result: HandoffReceipt) {
  const join = run.stages.find((s) => s.id === review.workspace.fromStageId)!;
  const next: Step[] = [];
  const ids = join.dependsOn!.map((id) => {
    const input = run.stages.find((s) => s.id === id)!;
    const issues = result.findings!.filter((f) => activeBlocker(f) && f.owner === id);
    if (!issues.length) return id;
    const fix: Step = {
      ...input,
      id: 'fix-' + randomUUID(),
      name: 'Revise · ' + input.name,
      dependsOn: [id, review.id],
      workspace: { mode: 'shared_worktree', fromStageId: id },
      issues
    };
    next.push(fix);
    return fix.id;
  });
  const combined = { ...join, id: 'combine-' + randomUUID(), dependsOn: ids };
  const followUp: Step = {
    ...review,
    id: 'review-' + randomUUID(),
    revisions: review.revisions! - 1,
    workspace: { mode: 'shared_worktree', fromStageId: combined.id },
    dependsOn: review.dependsOn!.map((id) => (id === join.id ? combined.id : id))
  };
  // Keep downstream steps on the latest review, including its actual checkout.
  const position = run.stages.indexOf(review) + 1;
  for (const stage of run.stages.slice(position)) {
    if (stage.seedFrom === join.id) stage.seedFrom = combined.id;
    if (!stage.dependsOn?.includes(review.id)) continue;
    stage.dependsOn = stage.dependsOn.map((id) => (id === review.id ? followUp.id : id));
    if (stage.workspace.fromStageId === review.id)
      stage.workspace = { ...stage.workspace, fromStageId: followUp.id };
  }
  run.stages.splice(position, 0, ...next, combined, followUp);
}
export async function persistStages(tx: Tx, run: Run, outcome: 'expanded' | 'revising') {
  await tx.query('update workflow_runs set stages=$2 where id=$1', [
    run.id,
    JSON.stringify(run.stages)
  ]);
  record('team.paths', { outcome });
}
