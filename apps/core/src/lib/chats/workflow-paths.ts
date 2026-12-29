import type { StageDefinition } from '@uuli/contract';

// Require topological order, a single start and one final result. Only a
// direct dependency can lend its checkout. Live runs can also have locked
// read-only siblings and completed integrations with later rework.
export function pathProblem(stages: StageDefinition[]) {
  return livePathProblem(stages);
}

export function livePathProblem(
  stages: StageDefinition[],
  live?: {
    readers: Set<string>;
    integrated: Set<string>;
  }
) {
  if (!stages.some((s) => s.dependsOn !== undefined))
    return stages.some((s) => s.forEach || s.integrate || s.revisions)
      ? 'Enable parallel paths for this plan.'
      : '';
  if (stages.reduce((n, s) => n + (s.forEach?.max ?? 1), 0) > 64)
    return 'Limit the expanded plan to 64 steps.';
  const seen = new Set<string>();
  const ends = new Set<string>();
  const shared = new Map<string, string>();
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
    if (
      stage.forEach &&
      ![stage.forEach.max, stage.forEach.concurrency].every(
        (n) => Number.isInteger(n) && n > 0 && n <= 16
      )
    )
      return 'Choose item and worker limits from 1 to 16.';
    if (
      stage.revisions !== undefined &&
      (!Number.isInteger(stage.revisions) || stage.revisions < 0 || stage.revisions > 5)
    )
      return 'Choose 0 to 5 revision rounds.';
    const parents = stages.filter((s) => inputs.includes(s.id));
    if (
      stage.forEach &&
      (inputs.length !== 1 ||
        parents[0].forEach ||
        workspace.mode !== 'new_worktree' ||
        stage.integrate ||
        stage.forEach.concurrency > stage.forEach.max ||
        !stages.some((s) => s.dependsOn?.includes(id)))
    )
      return 'For each needs one list source, a new worktree per item, a valid worker limit and a following step.';
    if (
      stage.integrate &&
      (!inputs.length ||
        workspace.mode !== 'new_worktree' ||
        (!live?.integrated.has(id) &&
          parents.some((s) => stages.some((next) => next.workspace.fromStageId === s.id))))
    )
      return 'Combine files in a new worktree. Each input must have its own finished checkout.';
    if (
      stage.revisions &&
      (stage.role !== 'review' ||
        !parents.some((s) => s.integrate && workspace.fromStageId === s.id))
    )
      return 'Revision rounds need a review using the combined worktree.';
    if (workspace.mode === 'shared_worktree') {
      if (parents.some((s) => s.forEach && s.id === workspace.fromStageId))
        return 'Combine the item worktrees or choose a fresh copy.';
      const from = workspace.fromStageId;
      if (!from || !inputs.includes(from)) return 'Choose which input supplies the worktree.';
      if (shared.has(from) && !(live?.readers.has(id) && live.readers.has(shared.get(from)!)))
        return 'Only one step can continue in each worktree. Choose a new worktree for the other path.';
      shared.set(from, id);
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

type Turn = {
  attempt: number;
  status?: string;
  started?: string | number;
  finished?: string | number;
  firstStarted?: string | number | null;
  firstFinished?: string | number | null;
};

function time(value?: string | number) {
  return typeof value === 'number' ? value : value ? Date.parse(value) : NaN;
}

// A coordinator can assign successive workers without passing files between them.
// Keep the original indexes and inputs. Only the display order uses first turns.
export function displaySteps<T extends Pick<StageDefinition, 'id' | 'dependsOn'>>(
  stages: T[],
  orchestrated: boolean,
  firstTurns: (Turn | undefined)[]
) {
  // Older, fully declared plans have no event history. Keep their path layout.
  const observed =
    orchestrated &&
    (firstTurns.some((t) => t && ('firstStarted' in t || 'firstFinished' in t)) ||
      stages.some((s, i) => i > 0 && !s.dependsOn?.length));
  const rows = stages.map((stage) => ({
    ...stage,
    dependsOn: stage.dependsOn ?? (observed ? [] : undefined),
    observedLevel: undefined as number | undefined
  }));
  if (!observed) return rows;

  const waiting = rows
    .map((row, i) => {
      const turn = firstTurns[i];
      const original = turn && turn.attempt <= 1 && turn.status !== 'queued' ? turn : undefined;
      const start = time(turn?.firstStarted ?? original?.started);
      const finish = time(turn?.firstFinished ?? original?.finished);
      const active = original?.status === 'running' || original?.status === 'aligning';
      return {
        row,
        start: Number.isFinite(start) ? start : Infinity,
        end: Number.isFinite(finish) ? finish : active ? Infinity : -Infinity
      };
    })
    .sort((a, b) => a.start - b.start);
  const byId = new Map(rows.map((row) => [row.id, row]));
  let level = -1;
  let start = -Infinity;
  let end = -Infinity;
  while (waiting.length) {
    // Preserve explicit inputs even if event timestamps are incomplete or tied.
    const ready = waiting.findIndex(({ row }) =>
      row.dependsOn?.every((id) => !byId.has(id) || byId.get(id)!.observedLevel !== undefined)
    );
    const [next] = waiting.splice(Math.max(0, ready), 1);
    const usesPeer = next.row.dependsOn?.some((id) => byId.get(id)?.observedLevel === level);
    // A whole parallel group must share an instant. Touching endpoints,
    // pending starts and unknown completion times do not prove overlap.
    if (usesPeer || Math.max(start, next.start) >= Math.min(end, next.end)) {
      level++;
      start = next.start;
      end = next.end;
    } else {
      start = Math.max(start, next.start);
      end = Math.min(end, next.end);
    }
    next.row.observedLevel = level;
  }
  return rows;
}

export function stepNumber(
  stages: Pick<StageDefinition, 'id' | 'dependsOn' | 'forEach'>[],
  index: number
) {
  if (!stages[0]?.dependsOn) return String(index + 1);
  const layers = pathLayers(stages);
  for (const [level, layer] of layers.entries()) {
    const column = layer.indexOf(stages[index]);
    if (column < 0) continue;
    let suffix = '';
    for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26))
      suffix = String.fromCharCode(97 + ((n - 1) % 26)) + suffix;
    return String(level + 1) + (layer.length > 1 ? suffix : stages[index].forEach ? 'a…' : '');
  }
  return String(index + 1);
}
export function pathOptions(step: Pick<StageDefinition, 'forEach' | 'integrate' | 'revisions'>) {
  const list = step.forEach;
  return [
    list && 'One worker per item · ' + list.max + ' item limit · ' + list.concurrency + ' at once',
    step.integrate && 'Combine input files in a new worktree',
    step.revisions && 'Up to ' + step.revisions + ' revision rounds'
  ]
    .filter(Boolean)
    .join(' · ');
}

// Group independent steps for display. Scheduling always follows the actual edges.
export function pathLayers<
  T extends Pick<StageDefinition, 'id' | 'dependsOn'> & { observedLevel?: number }
>(stages: T[]) {
  const depth = new Map<string, number>();
  const layers: T[][] = [];
  for (const stage of stages) {
    const level =
      stage.observedLevel ??
      Math.max(0, ...(stage.dependsOn ?? []).map((id) => (depth.get(id) ?? -1) + 1));
    depth.set(stage.id, level);
    (layers[level] ??= []).push(stage);
  }
  return layers;
}

// Siblings may read the same checkout only if every later writer waits for
// both readers. Follow the whole checkout lineage, including nested forks.
export function concurrentReaders(stages: StageDefinition[]) {
  const roots = new Map<string, string>();
  const ancestors = new Map<string, Set<string>>();
  const readers = new Set<string>();
  for (const s of stages) {
    const prior = new Set(s.dependsOn ?? []);
    for (const id of s.dependsOn ?? []) for (const dep of ancestors.get(id) ?? []) prior.add(dep);
    ancestors.set(s.id, prior);
    const root = roots.get(s.workspace.fromStageId ?? '') ?? s.id;
    for (const [id, origin] of roots)
      if (origin === root && !prior.has(id)) {
        readers.add(s.id);
        readers.add(id);
      }
    roots.set(s.id, root);
  }
  return readers;
}
