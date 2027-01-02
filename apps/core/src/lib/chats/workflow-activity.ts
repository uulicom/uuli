import type { HandoffFinding, HandoffReceipt } from '@uuli/contract';
import type { PullStatus } from './pull-status.ts';
import { activeReview } from './review-findings.ts';
import { reviewLabel } from './workflow-ui.ts';

export type ReviewSection = 'usage' | 'changes' | 'save' | 'diff';
export type Review = (t: Ticket, event: MouseEvent, section?: ReviewSection) => void;
export type WaitReason =
  | { kind: 'concurrency_global'; active: number; limit: number }
  | { kind: 'concurrency_folder'; active: number; limit: number; folderId: string }
  | { kind: 'wave'; waitingWave: number }
  | { kind: 'quota'; provider: string; resetsAt?: number }
  | { kind: 'starting' };

export type ParentState = 'coordinating' | 'busy' | 'idle';
export type Ticket = {
  parentAgent?: { id: string; name: string; icon: string };
  parentState?: ParentState;
  paths?: boolean;
  pathStates?: string[];
  teamMessages?: number;
  guidance?: { question: string; detail?: string; explicit: boolean };
  icon?: string;
  batchId?: string;
  folderName?: string;
  mode?: import('./models.ts').ChatMode;
  hasBuilder?: boolean;
  canRestart?: boolean;
  nextAgent?: string;
  waitReason?: WaitReason;
  source?: string;
  initiative?: string;
  initiativeTitle?: string;
  wave?: number;
  waitingWave?: number;
  hasDependents?: boolean;
  role?: string;
  reset?: number;
  built: boolean;
  task: string;
  version: number;
  stage: string;
  chain: string[];
  idx: number;
  managed: boolean;
  runstate: string;
  previewRunning?: boolean;
  goal: string;
  summary?: string;
  alert: boolean;
  private: boolean;
  id: string;
  title: string;
  child: string;
  parent: string;
  cli: string;
  agent?: string;
  specialist?: string;
  spec?: import('../permits/types.ts').WorkerSpec;
  model?: string;
  effort?: string;
  status: string;
  tokens: string;
  started: string;
  updated?: string;
  finished?: string;
  branch?: string;
};
export type BuildPlan = {
  options: { value: string; label: string }[];
  limit: number;
  revision: string;
};
export type TeamPost = {
  id: string;
  at: string;
  role: 'you' | 'uuli';
  delivery?: 'queued' | 'sending' | 'sent' | 'unknown' | 'answering';
  profileReply?: boolean;
  text: string;
  failed?: boolean;
};
export type TeamAccess = Pick<
  import('../server/workflows/envelope.ts').RunEnvelope,
  | 'posture'
  | 'allowLocalPreviews'
  | 'allowPackageInstalls'
  | 'allowDependencySetup'
  | 'maxConcurrency'
  | 'softBudget'
> & { project?: boolean; canElevate?: boolean };
export type ParentActivity = {
  /** Turn start and current step start in milliseconds since the epoch. */
  started: number;
  at: number;
  status: string;
  updates: TeamPost[];
};
// Activity shown to the reader only. This is not conversational input for other agents.
export type TeamUpdate = {
  id: string;
  task?: string;
  at: string;
  text: string;
  action?: true;
  attempt?: number;
};
export type Details = {
  teamHistory?: TeamUpdate[];
  parentActivity?: ParentActivity;
  renewal?: { project?: string; base?: string; profiles: string[] };
  teamPosts?: TeamPost[];
  coordinating?: boolean;
  parentState?: ParentState;
  autonomy?: import('./autonomy.ts').Autonomy;
  changes?: import('./autonomy.ts').PlanChange[];
  integration?: {
    recovery?: {
      source: string;
      sourceChat?: string;
      count: number;
      tasks: string[];
      problem?: string;
    };
    task: string;
    digest: string;
    files: { name: string; why: string | null; before: string | null; text: string }[];
  };
  template?: import('@uuli/contract').StageDefinition[];
  buildPlan?: BuildPlan;
  slice?: import('@uuli/contract').BuildSlice;
  profiles: { id: string; label: string }[];
  pull?: PullStatus;
  linked: boolean;
  availableChild?: string;
  previews: { name: string; url: string }[];
  stages: (import('@uuli/contract').StageDefinition & {
    envelope?: TeamAccess;
    standIn?: {
      id: string;
      name: string;
      icon: string;
      specialty: string;
      instructions?: string;
      provider?: string;
    };
    item?: { title: string; brief: string; index: number; count: number };
    spec?: import('../permits/types.ts').WorkerSpec;
    modelSpec?: import('../permits/types.ts').WorkerSpec;
  })[];
  folder?: string;
  version: number;
  receipt?: HandoffReceipt;
  steps: {
    task?: string;
    stage: string;
    child?: string;
    started?: string;
    firstStarted?: string | null;
    firstFinished?: string | null;
    finished?: string;
    status?: string;
    errorCode?: string;
    summary?: string;
    files?: number;
    specialist?: string;
    spec?: import('../permits/types.ts').WorkerSpec;
    modelSpec?: import('../permits/types.ts').WorkerSpec;
    agent: string;
    attempt: number;
    tokens: number;
    hasUsage?: boolean;
    liveUsage?: { tokens: number; context?: { used: number; limit: number } };
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    ms: number;
    checks?: HandoffReceipt['checks'];
    findings?: HandoffFinding[];
  }[];
  events: {
    id?: string;
    at?: string;
    kind: string;
    payload: {
      stage?: string;
      attempt?: number;
      quote?: string;
      from?: string;
      message?: string;
      to?: string;
      text?: string;
      criteriaMet?: string[];
      builds?: (string | import('@uuli/contract').BuildSlice)[];
      agreed?: HandoffFinding[];
      single?: HandoffFinding[];
      suggestions?: HandoffFinding[];
    };
  }[];
};
export const statusLabel = (s: string) =>
  (
    ({
      needs_user: 'Needs your input',
      waiting_gate: 'Ready for review',
      paused_quota: 'Waiting for quota',
      waiting_alignment: 'Plan ready',
      waiting_user: 'Needs your input',
      waiting_orchestrator: 'Checking the approved spec',
      waiting_parent: 'Waiting for Uuli',
      aligning: 'Preparing a proposal',
      interrupted: 'Interrupted',
      queued: 'Waiting',
      running: 'Running',
      cancelled: 'Stopped',
      failed: 'Failed',
      completed: 'Complete'
    }) as Record<string, string>
  )[s] ?? s.replaceAll('_', ' ');
export function ticketState(t: Ticket) {
  // A worker can finish, fail or stop before the parent decides what to do next.
  if (t.runstate === 'running' && ['completed', 'failed', 'cancelled'].includes(t.status)) {
    if (t.pathStates?.some((s) => s === 'running' || s === 'aligning')) return 'running';
    if (t.pathStates?.includes('queued')) return 'queued';
    return 'waiting_parent';
  }
  return (t.managed || t.runstate === 'waiting_gate') && t.runstate !== 'running'
    ? t.runstate
    : t.status;
}

export function canChangeRunMode(t: Ticket) {
  return (
    !t.paths &&
    t.managed &&
    !t.private &&
    !['completed', 'failed', 'cancelled'].includes(t.runstate) &&
    !(t.runstate === 'waiting_gate' && t.idx === t.chain.length - 1)
  );
}

export function activityGroups(runs: Ticket[], pending: ReadonlySet<string>) {
  const groups: Record<'waiting' | 'running' | 'completed' | 'stopped', Ticket[]> = {
    waiting: [],
    running: [],
    completed: [],
    stopped: []
  };
  for (const t of runs) {
    const status = ticketState(t);
    if (pending.has(t.child) || status === 'waiting_user') groups.waiting.push(t);
    else if (t.runstate === 'completed') groups.completed.push(t);
    else if (['cancelled', 'failed'].includes(status)) groups.stopped.push(t);
    else if (
      ['running', 'queued', 'aligning', 'waiting_orchestrator', 'waiting_parent'].includes(status)
    )
      groups.running.push(t);
    else groups.waiting.push(t);
  }
  return groups;
}

// Only an in-flight question belongs in the worker chat. A settled task can still
// say waiting_user, but the workflow needs a guidance decision before it resumes.
export function needsChat(t: Ticket, pending: ReadonlySet<string>) {
  return pending.has(t.child) || (t.status === 'waiting_user' && t.runstate === 'running');
}

export function actionLabel(t: Ticket, pending: ReadonlySet<string>) {
  if (t.private) return 'Open chat';
  if (needsChat(t, pending)) return 'Review in chat';
  if (t.runstate === 'waiting_alignment') return 'Review plan';
  if (t.runstate === 'waiting_gate' && t.idx === t.chain.length - 1) return 'Review task';
  return reviewAction(t);
}

export function reviewAction(t: Ticket) {
  if (t.runstate === 'needs_user' && pausedReview(t)) return 'Review findings';
  return reviewLabel(t.runstate);
}

export function workerFace(
  agents: import('@uuli/contract').AgentDefinition[],
  id?: string,
  name?: string
) {
  return (
    agents.find((a) => a.id === id) ?? {
      id: id ?? '',
      name: name || id?.replace('builtin-', '') || 'Agent',
      icon: ''
    }
  );
}

export function ticketLabel(t: Ticket) {
  if (ticketState(t) === 'waiting_parent') {
    const who = t.parentAgent?.name ?? 'Uuli';
    if (t.parentState === 'coordinating') return who + ' is coordinating';
    if (t.status === 'failed') return 'Needs attention';
    return 'Waiting for ' + who;
  }
  return t.waitingWave && t.status === 'queued'
    ? 'Queued (waiting for Wave ' + t.waitingWave + ')'
    : statusLabel(ticketState(t));
}

// A review can have several workers, but usage is the total for the run.
export function initiatives(tickets: Ticket[]) {
  const groups = new Map<string, Map<string, Ticket>>();
  for (const t of tickets) {
    const key = t.initiative ?? '';
    if (!groups.has(key)) groups.set(key, new Map());
    groups.get(key)!.set(t.id, t);
  }
  return [...groups].map(([id, group]) => {
    const branches = [...group.values()].sort((a, b) => (a.wave ?? 1) - (b.wave ?? 1));
    const counts = new Map<string, number>();
    let tokens = 0;
    for (const t of branches) {
      tokens += Number(t.tokens);
      const state =
        t.runstate === 'completed' ||
        (t.runstate === 'waiting_gate' && t.idx === t.chain.length - 1)
          ? 'ready'
          : t.status === 'queued'
            ? 'queued'
            : t.runstate !== 'running'
              ? ticketLabel(t).toLowerCase()
              : t.role === 'review'
                ? 'in review'
                : t.role === 'build'
                  ? 'building'
                  : t.stage.toLowerCase();
      counts.set(state, (counts.get(state) ?? 0) + 1);
    }
    return {
      id,
      title: branches[0].initiativeTitle,
      branches,
      tokens,
      summary: [
        branches.length + (branches.length === 1 ? ' branch' : ' parallel branches'),
        ...Array.from(counts, ([name, n]) => n + ' ' + name)
      ].join(' · ')
    };
  });
}

export function replyLabel(ticket: Ticket, peers: Ticket[]) {
  const waiting = peers.filter(
    (p) => p.id === ticket.id && p.status === 'waiting_user' && !p.private
  );
  const names = (waiting.length ? waiting : [ticket]).map((p) => p.specialist || 'the worker');
  // A handoff can name a stage after the worker, for example Scout.
  const stage = names.includes(ticket.stage)
    ? ticket.role || 'this step'
    : ticket.stage.toLowerCase();
  return 'Reply to ' + new Intl.ListFormat('en').format(names) + ' (re-runs ' + stage + ')';
}

export function pausedReview(ticket: Ticket) {
  return (
    !ticket.private &&
    ticket.built &&
    ticket.role === 'review' &&
    (ticket.runstate === 'needs_user' || ticket.runstate === 'waiting_gate')
  );
}

export function builderName(ticket: Ticket, details: Details) {
  const stage = details.stages.slice(0, ticket.idx + 1).findLast((s) => s.role === 'build');
  return (
    details.steps.findLast((step) => step.stage === stage?.id)?.specialist ||
    stage?.name ||
    'the builder'
  );
}

export function latestReview(ticket: Ticket, details: Details) {
  const stage = details.stages[ticket.idx];
  if (stage?.role !== 'review')
    return activeReview(details.events.findLast((e) => e.kind === 'review')?.payload);
  const attempt = details.steps.find((step) => step.task === ticket.task)?.attempt;
  const review = details.events.findLast(
    (event) => event.kind === 'review' && event.payload.stage === stage.id
  )?.payload;
  if (attempt && (review?.attempt === undefined || review.attempt === attempt))
    return activeReview(review);
}

export function reviewChanges(ticket: Ticket, details?: Details) {
  if (
    !pausedReview(ticket) ||
    details?.version !== ticket.version ||
    ticket.paths ||
    details.stages[ticket.idx]?.role !== 'review' ||
    !details.stages.slice(0, ticket.idx).some((s) => s.role === 'build')
  )
    return;
  const review = latestReview(ticket, details);
  if (!review) return;
  const names = new Map(details.steps.map((step) => [step.agent, step.specialist]));
  const blockers = [...(review.agreed ?? []), ...(review.single ?? [])].map((finding) => ({
    summary: finding.summary,
    reviewers: finding.raisedBy
      .map((id) => names.get(id))
      .filter(Boolean)
      .join(', ')
  }));
  if (blockers.length) return { builder: builderName(ticket, details), blockers };
}
