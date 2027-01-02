import type { RunStatus, TaskStatus } from '@uuli/contract';
import type { HandoffCardMeta } from './progress.ts';
import type { WaitReason } from './workflow-activity.ts';
import { agentsLink } from './team.ts';
import { teamNotice, reviewLabel } from './workflow-ui.ts';
import { displaySteps } from './workflow-paths.ts';

export type StageAttempt = {
  taskId: string;
  attempt: number;
  child?: string;
  agent: string;
  spec?: import('../permits/types.ts').WorkerSpec;
  status: TaskStatus;
  started?: number;
  firstStarted?: number | null;
  firstFinished?: number | null;
  finished?: number;
  lastHandoff?: string;
};
export function handoffId(taskId: string) {
  return 'handoff-' + taskId;
}

// A resume writes a new internal prompt for the same task. Keep one navigation
// anchor and all the inspectable versions, without changing provider history.
export function groupHandoffs(
  lines: { id: string; blocked?: boolean; trail?: { handoff?: HandoffCardMeta } | null }[]
) {
  const first = new Map<string, string>();
  const repeated = new Set<string>();
  const updates = new Map<string, HandoffCardMeta[]>();
  let recipient: HandoffCardMeta['toAgent'] | undefined;
  for (const line of lines) {
    const card = line.trail?.handoff;
    if (line.blocked || card?.direction !== 'incoming') continue;
    recipient = card.toAgent;
    const key = JSON.stringify([card.runId, card.taskId, card.attempt]);
    const anchor = first.get(key);
    if (!anchor) {
      first.set(key, line.id);
      continue;
    }
    repeated.add(line.id);
    const versions = updates.get(anchor) ?? [];
    versions.push(card);
    updates.set(anchor, versions);
  }
  return { repeated, updates, spec: recipient?.spec, recipient };
}

type AttemptTarget = Pick<StageAttempt, 'taskId' | 'child'>;

// Older runs have a separate chat per pass and no handoff anchors.
export function attemptLink(item: AttemptTarget, attempts: AttemptTarget[]) {
  if (!item.child) return;
  const shared = attempts.some((a) => a.child === item.child && a.taskId !== item.taskId);
  return (
    '/chats/' +
    encodeURIComponent(item.child) +
    (shared ? '#' + encodeURIComponent(handoffId(item.taskId)) : '')
  );
}

export const attemptStatus: Record<TaskStatus, string> = {
  queued: 'Waiting for a worker slot',
  running: 'Working',
  aligning: 'Working',
  waiting_alignment: 'Needs approval',
  waiting_user: 'Needs input',
  waiting_orchestrator: 'Waiting for review',
  paused_quota: 'Waiting for usage reset',
  completed: 'Complete',
  failed: 'Failed',
  cancelled: 'Stopped',
  interrupted: 'Interrupted'
};

export type SidebarRun = {
  orchestrated?: boolean;
  previewRunning?: boolean;
  parentState?: import('./workflow-activity.ts').ParentState;
  parentAgent?: { id: string; name: string; icon: string };
  id: string;
  parent: string;
  title: string;
  folder: string | null;
  runstate: RunStatus;
  status: TaskStatus;
  idx: number;
  started: number;
  finished?: number;
  waitReason?: WaitReason;
  child?: string;
  stages: {
    name: string;
    role?: string;
    after?: number[];
    agent: string;
    icon?: string;
    spec?: import('../permits/types.ts').WorkerSpec;
    children: string[];
    attempts: StageAttempt[];
  }[];
};

export function workerSteps(run: SidebarRun) {
  return displaySteps(
    run.stages.map((stage, i) => ({
      stage,
      id: String(i + 1),
      dependsOn: stage.after?.map(String),
      i
    })),
    !!run.orchestrated,
    run.stages.map((s) => s.attempts[0])
  );
}

// A launch can create its parent and finish a step between activity polls.
export function missingRunChat(
  runs: readonly Pick<SidebarRun, 'parent' | 'stages'>[],
  chats: readonly { id: string }[]
) {
  if (!runs.length) return false;
  const ids = new Set(chats.map((chat) => chat.id));
  return runs.some(
    (r) => !ids.has(r.parent) || r.stages.some((s) => s.children.some((id) => !ids.has(id)))
  );
}

// A posted team summary belongs to the run already listed in the sidebar.
export function isListedSummary(
  runs: readonly { id: string }[],
  summary?: readonly { id: string }[]
) {
  return !!summary?.length && summary.every((s) => runs.some((r) => r.id === s.id));
}

export function groupRuns(runs: SidebarRun[]) {
  const parents = new Map<string, SidebarRun[]>();
  const children = new Map<string, SidebarRun>();
  for (const run of runs) {
    const siblings = parents.get(run.parent) ?? [];
    siblings.push(run);
    parents.set(run.parent, siblings);
    for (const stage of run.stages) for (const id of stage.children) children.set(id, run);
  }
  return { parents, children };
}

export function folderItemCount(
  chats: { id: string }[],
  runsByParent: (id: string) => SidebarRun[],
  runForChat: (id: string) => SidebarRun | undefined
) {
  const runs = new Set<string>();
  let standalone = 0;
  for (const { id } of chats) {
    const run = runForChat(id);
    if (run) runs.add(run.id);
    else standalone++;
    // A queued run can appear before its first worker chat exists.
    for (const child of runsByParent(id)) runs.add(child.id);
  }
  return standalone + runs.size;
}

export function runActivityLink({ folder, id }: Pick<SidebarRun, 'folder' | 'id'>) {
  return agentsLink(folder ?? '', 'activity') + '&run=' + encodeURIComponent(id);
}

export function teamReviews(
  runs: Pick<SidebarRun, 'id' | 'title' | 'runstate' | 'folder' | 'stages'>[],
  pending: ReadonlySet<string>
) {
  return runs.flatMap((run) => {
    const notice = teamNotice(run.runstate);
    if (!notice && run.runstate !== 'running') return [];
    const child = run.stages.flatMap((stage) => stage.children).find((id) => pending.has(id));
    if (child)
      return [
        {
          id: run.id,
          title: run.title,
          notice: 'A worker needs your decision in chat.',
          label: 'Review in chat',
          href: '/chats/' + encodeURIComponent(child)
        }
      ];
    if (!notice) return [];
    return [
      {
        id: run.id,
        title: run.title,
        notice,
        label: reviewLabel(run.runstate),
        href: runActivityLink(run) + '&review=1'
      }
    ];
  });
}

export function runLink(run: SidebarRun) {
  return run.child ? '/chats/' + encodeURIComponent(run.child) : runActivityLink(run);
}

export function runBadge(
  run: { runstate: string; status: string; idx: number; stages?: unknown[]; chain?: string[] },
  pending = false
) {
  const state = run.runstate;
  const intermediate =
    state === 'waiting_gate' && run.idx + 1 !== (run.stages ?? run.chain)?.length;
  if (
    pending ||
    intermediate ||
    ['needs_user', 'waiting_alignment', 'interrupted'].includes(state) ||
    run.status === 'waiting_user'
  )
    return { label: 'Needs input', tone: 'text-status-caution-label', mark: '●' };
  if (state === 'waiting_gate' || state === 'completed')
    return {
      label: state === 'completed' ? 'Completed' : 'Ready',
      tone: 'text-status-success-label',
      mark: '✓'
    };
  if (state === 'failed' || state === 'cancelled')
    return { label: 'Stopped', tone: 'text-content-secondary', mark: '■' };
  if (run.status === 'queued' || state === 'paused_quota')
    return { label: 'Waiting', tone: 'text-content-secondary', mark: '○' };
  return { label: 'Running', tone: 'text-accent-label', mark: '●' };
}

// Parallel paths finish out of order. Count a step once all workers in its
// latest attempt finish, even when the workflow is waiting at a gate.
export function runProgress({ stages }: Pick<SidebarRun, 'stages'>) {
  const done = stages.filter(({ attempts }) => {
    const latest = attempts.at(-1)?.attempt;
    return (
      latest !== undefined &&
      attempts.every((a) => a.attempt !== latest || a.status === 'completed')
    );
  }).length;
  return { done, total: stages.length };
}

export function layers(run: SidebarRun, badge = runBadge(run)) {
  return run.stages.map((stage, i) => {
    const current = i === run.idx;
    if (stage.after && !current) {
      const status = stage.attempts.at(-1)?.status;
      const state = status
        ? attemptStatus[status]
        : ['cancelled', 'failed'].includes(run.runstate)
          ? 'Skipped'
          : 'Waiting for inputs';
      return {
        ...stage,
        title: [stage.agent, stage.name, state].join(' · '),
        mark: status === 'completed' ? '✓' : status === 'running' ? '●' : '○',
        tone:
          status === 'completed'
            ? 'text-status-success-label'
            : status === 'running'
              ? 'text-accent-label'
              : 'text-content-muted'
      };
    }
    const done = i < run.idx && stage.children.length > 0;
    const skipped = i < run.idx || ['failed', 'cancelled'].includes(run.runstate);
    const label = current ? badge.label : done ? 'Completed' : skipped ? 'Skipped' : 'Upcoming';
    return {
      ...stage,
      title: [...new Set([stage.agent, stage.name, label])].join(' · '),
      mark: current ? badge.mark : done ? '✓' : '○',
      tone: current ? badge.tone : done ? 'text-status-success-label' : 'text-content-muted'
    };
  });
}

// Stable partition keeps the order within each group across HUD refreshes.
export function inputFirst<T extends Parameters<typeof runBadge>[0]>(
  items: T[],
  pending: (item: T) => boolean
) {
  const input: T[] = [],
    rest: T[] = [];
  for (const item of items) {
    if (runBadge(item, pending(item)).label === 'Needs input') input.push(item);
    else rest.push(item);
  }
  return input.concat(rest);
}
