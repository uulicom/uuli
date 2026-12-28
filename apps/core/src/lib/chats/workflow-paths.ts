import type { StageDefinition } from '@uuli/contract';

// Require topological order, a single start and one final result. Only a
// direct dependency can lend its checkout, and only along a single path.
export function pathProblem(stages: StageDefinition[]) {
  if (!stages.some((s) => s.dependsOn !== undefined)) return '';
  const seen = new Set<string>();
  const ends = new Set<string>();
  const shared = new Set<string>();
  for (const [i, stage] of stages.entries()) {
    const { id, dependsOn: inputs, workspace } = stage;
    if (
      !inputs ||
      !id ||
      id === 'parent' ||
      seen.has(id) ||
      (i === 0 ? inputs.length !== 0 : !inputs.length) ||
      inputs.some((key) => !seen.has(key)) ||
      new Set(inputs).size !== inputs.length
    )
      return 'Start with one step. Each later step needs a result from an earlier step.';
    if (
      stage.loop ||
      stage.agentIds ||
      stage.parallelism !== 'single' ||
      stage.interaction !== 'autonomous'
    )
      return 'Use one agent per step on parallel paths. Choose Run autonomously and return blockers to yourself.';
    if (workspace.mode === 'shared_worktree') {
      const from = workspace.fromStageId;
      if (!from || !inputs.includes(from)) return 'Choose which input supplies the worktree.';
      if (shared.has(from))
        return 'Only one step can continue in each worktree. Choose a new worktree for the other path.';
      shared.add(from);
    } else if (workspace.fromStageId)
      return 'A separate worktree cannot reuse another step’s files.';
    for (const key of inputs) ends.delete(key);
    seen.add(id);
    ends.add(id);
  }
  if (ends.size !== 1) return 'Join the open paths. Choose all their results in a later step.';
  return '';
}

export function pathLabel(
  stages: Pick<StageDefinition, 'id' | 'name'>[],
  step: Pick<StageDefinition, 'dependsOn'>
) {
  const inputs = step.dependsOn ?? [];
  const name = (id: string) => stages.find((s) => s.id === id)?.name || 'Untitled step';
  return inputs.length > 1
    ? 'Join ' + inputs.map(name).join(' + ')
    : inputs.length
      ? 'After ' + name(inputs[0])
      : 'Start';
}

// Group independent steps for display. Scheduling always follows the actual edges.
export function pathLayers<T extends Pick<StageDefinition, 'id' | 'dependsOn'>>(stages: T[]) {
  const depth = new Map<string, number>();
  const layers: T[][] = [];
  for (const stage of stages) {
    const level = Math.max(0, ...(stage.dependsOn ?? []).map((id) => (depth.get(id) ?? -1) + 1));
    depth.set(stage.id, level);
    (layers[level] ??= []).push(stage);
  }
  return layers;
}
