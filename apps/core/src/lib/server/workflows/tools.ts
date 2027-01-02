import { accessGap, reviewTeamAccess } from './access-review.ts';
import { toolOutcome } from '../live/tool-outcome.ts';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { available } from '@uuli/platform';
import { decideText, rulesFor } from '@uuli/funnel';
import { memory, type Tx } from '@uuli/memory';
import type { AgentDefinition, RunSourceRef } from '@uuli/contract';
import type { ChatSelection, ChatBatch } from '../../permits/types.ts';
import { agentInstructions } from '../../chats/agent-personality.ts';
import { AI_NAME } from '../../chats/progress.ts';
import { record } from '../diagnostics.ts';
import { permitAsks } from '../ai/permits.ts';
import { resolvedFolder } from '../folder-defaults.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { destination, availableAgents, type Proposal } from '../live/start-chats.ts';
import {
  envelopePermissions,
  workerPermissionsCurrent,
  type WorkerPermissions
} from '../live/worker-grants.ts';
import type { LiveTurn } from '../live/turn.ts';
import { said, type LiveRead } from '../live/lines.ts';
import {
  allows,
  assignmentMode,
  ceiling,
  modes,
  requireScope,
  envelopeSchema,
  reviewEnvelope,
  type RunEnvelope,
  type Mode
} from './envelope.ts';
import { starterName } from './sidebar.ts';
import { visibleRun } from './autonomy.ts';
import { workers } from './active.ts';
import { offerReferences, showReferences } from './references.ts';
import { cancelTasks } from './cancellation.ts';
import { WorkflowError, failure } from './errors.ts';
import { workerFields } from './chain-schema.ts';
import { standInWorker } from './stand-in.ts';
import { offered, requiredProfiles } from '../../permits/run-access.ts';
import { validChoice } from '../chat-models.ts';
import { resolveWorker, workerCatalog, workerSpec, workerTargets } from './spec.ts';
import { event, locked, transition, type Run, type Step, type Task } from './store-types.ts';
import { appendProposal, saveProposal, waiting } from './proposals.ts';
import {
  stopLocked,
  refreshInputs,
  publish,
  tasksFor,
  insertWorker,
  steer,
  drain,
  workerLimit,
  unique,
  signInFailure
} from './runner.ts';
import { assignRework } from './review-return.ts';
import { activeBlocker } from '../../chats/review-findings.ts';
import { enqueueNotice, clearQuestion, cancelWake, workerProgress } from './wakeups.ts';
import { selectRevision } from './git-handoff.ts';
import {
  revision,
  describeRevision,
  staleInputs,
  staleRevision,
  reviewStep,
  verifySelection
} from './revisions.ts';
export { staleInputs } from './revisions.ts';
import { changeModes, applyLiveModes } from './modes.ts';

const key = z.string().trim().min(1).max(160);
const body = z
  .string()
  .trim()
  .min(1)
  .max(24000)
  .refine((v) => !hasToken(v));
const mode = z.enum(modes).optional();
const ids = z.array(key).min(1).max(100).optional();
const runId = key.optional();
const reviewEarlierFiles = z
  .boolean()
  .optional()
  .describe(
    'If the user wants this team to use an earlier attachment, offer recent files from the parent chat for review. Only user-selected files are shared.'
  );
export const spawn = z.strictObject({
  runId,
  reviewEarlierFiles,
  projectName: key.optional(),
  who: z.union([
    key,
    z.strictObject({
      ...workerFields,
      provider: workerFields.provider
        .unwrap()
        .or(z.enum(['gemini', 'antigravity']))
        .optional(),
      mode,
      name: key.optional(),
      role: key
        .optional()
        .describe(
          'Stable function for a temporary specialist, e.g. Accessibility. Reuse it across tasks.'
        )
    })
  ]),
  task: body,
  label: key.optional(),
  mode,
  refreshWorkerId: key
    .optional()
    .describe(
      'Supersede an idle assignment in this run. Give a new revision or fromWorkerId. Always creates a separate chat and checkout.'
    ),
  replacesWorkerId: key
    .optional()
    .describe(
      'When taking over a failed or stopped assignment, give its worker ID so queued reviews follow the replacement. Omit for independent work.'
    ),
  afterWorkerIds: z
    .array(key)
    .max(100)
    .optional()
    .describe(
      'IDs of workers whose results this assignment uses, including finished workers. Omit for independent work.'
    ),
  worktree: z
    .union([
      z.enum(['none', 'new']),
      z.strictObject({ fromWorkerId: key }),
      z.strictObject({ sharedWithWorkerId: key }),
      z.strictObject({ revision })
    ])
    .optional()
});
export const message = z.strictObject({
  runId,
  workerId: key,
  message: body,
  mode,
  reviewEarlierFiles
});
export const accessReview = z.strictObject({ runId: key, operationId: z.uuid() });
export const check = z.object({
  runId,
  workerIds: ids,
  resultFor: key.optional(),
  evidence: z
    .enum([
      'artifacts',
      'file',
      'diff',
      'history',
      'preview',
      'logs',
      'images',
      'delivery',
      'compare'
    ])
    .optional(),
  paths: z.array(z.string().min(1).max(1024)).min(1).max(32).optional(),
  compareWith: key.optional(),
  sinceCommit: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .optional(),
  attempt: z.int().positive().optional(),
  port: z.int().min(1024).max(65535).optional(),
  show: z.boolean().optional(),
  offset: z.number().int().nonnegative().max(10000000).optional()
});
export const control = z.object({
  runId,
  action: z.enum(['stop', 'set_mode', 'merge_branches', 'rework', 'finish_run', 'post_update']),
  reviewerId: key.optional(),
  workerIds: ids,
  mode,
  mergeLabel: key.optional(),
  summary: body.optional()
});
type Spawn = z.infer<typeof spawn>;
type Roster = Awaited<ReturnType<typeof availableAgents>>;
type Where = Proposal['where'];

function requireTeamProject() {
  if (!available('team-git'))
    throw new WorkflowError(
      'worktree_create_failed',
      'Teams on this computer can plan without project files.',
      'Use worktree none and Plan, or move project work to a supported desktop.'
    );
}
const deny = () => new WorkflowError('permission_denied');
const active = (run: Run) => !['cancelled', 'failed', 'completed'].includes(run.status);
const compact = (scope: RunEnvelope) => ({
  ...scope,
  project: scope.project ? { baseBranch: scope.project.baseBranch } : undefined,
  approvedProviders: scope.approvedProviders.map((p) => p.cli)
});
function data(value: unknown, author = 'Uuli team'): LiveRead {
  return {
    heading: 'Team',
    notes: [],
    lines: [
      {
        cite: 'change:chats',
        text: '',
        passage: { passage: JSON.stringify(value), mine: false, file: true, head: author }
      }
    ]
  };
}
function pendingQuestion(t: Task) {
  const review = permitAsks().find((a) => a.local?.fileReview?.taskId === t.id);
  if (review) return review.local!.title;
  if (t.status === 'waiting_user')
    return t.receipt?.guidance ?? t.receipt?.summary ?? 'Waiting for a decision.';
  if (t.status !== 'running' || !t.child_chat_id) return null;
  const card = permitAsks().find((a) => a.chat === t.child_chat_id && !a.recovered);
  return (
    card?.questions?.[0]?.question ?? card?.local?.title ?? (card ? 'Waiting for approval.' : null)
  );
}

function summary(t: Task, run: Run, peers: Task[]) {
  const stale = staleInputs(t, peers);
  const question = pendingQuestion(t);
  const step = run.stages.find((s) => s.id === t.stage_id);
  return {
    workerId: t.id,
    replacesWorkerId: step?.replacesWorkerId,
    refreshWorkerId: step?.refreshWorkerId,
    ...workerProgress(t, !!question),
    recentTools:
      t.child_chat_id && t.status === 'running'
        ? workers
            .get(t.child_chat_id)
            ?.activity?.slice(-4)
            .map(({ tool, at, outcome }) => ({ tool, at, outcome }))
        : undefined,
    label: step?.name,
    specialty: step?.workers[0]?.standIn?.specialty,
    who: [
      step?.workers[0]?.standIn?.name ??
        step?.workers[0]?.label ??
        starterName(t.agent_id) ??
        t.agent_id,
      t.target.cli,
      t.target.model
    ]
      .filter(Boolean)
      .join(' · '),
    status: question ? 'waiting_user' : t.status === 'cancelled' ? 'stopped' : t.status,
    mode: t.target.mode,
    branch: t.workspace.snapshot?.branch,
    diff: t.receipt?.diff,
    lastMessage: t.receipt?.summary.slice(0, 3000),
    ...(t.receipt &&
      t.receipt.summary.length > 3000 && {
        readMore: 'Call check_workers with resultFor ' + t.id + '.'
      }),
    pendingQuestion: question,
    parentAction: t.receipt?.parentAction,
    error: t.receipt?.error ?? null,
    ...(stale.length && { staleInputs: stale, previewVerified: false }),
    conflictingFiles: t.workspace.conflicts
  };
}
async function team(tx: Tx, parent: string, id?: string) {
  const { rows } = await tx.query<Run>(
    `select * from workflow_runs where parent_chat_id=$1 and stages->0 ? 'envelope'
 and ${id ? 'id=$2' : "status not in ('completed','failed','cancelled')"} order by created_at desc limit 2`,
    id ? [parent, id] : [parent]
  );
  if (id && !rows.length) throw new WorkflowError('worker_not_found');
  if (rows.length > 1)
    throw new WorkflowError(
      'worker_busy',
      'Choose the team for this request.',
      'Pass the runId from the relevant team update.'
    );
  const current: Run | undefined = rows.at(0);
  if (current && !(await visibleRun(tx, current))) throw deny();
  return current;
}
class AccessReviewRequired extends WorkflowError {
  run: Run;
  constructor(run: Run) {
    super('permission_denied', 'Team access needs review.');
    this.run = run;
  }
}
function requireLive(run: Run, parent: string, where: Where, historicalRead = false) {
  const p = run.stages[0]?.permissions;
  const scope = run.stages[0]?.envelope;
  if (scope?.project) requireTeamProject();
  if (
    (!historicalRead && !active(run)) ||
    run.parent_chat_id !== parent ||
    !scope ||
    !p ||
    p.parent !== parent ||
    (run.folder_id ?? undefined) !== where.folder ||
    (scope.project && scope.project.path !== where.project?.path)
  )
    throw deny();
  if (!workerPermissionsCurrent(p, parent)) throw new AccessReviewRequired(run);
  return scope;
}
// Keep technical punctuation (C++ and C# are distinct). Assignment details belong in task.
function specialtyKey(role: string) {
  return role
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/[\s_-]+/g, ' ')
    .replace(/ (?:specialist|expert)$/, '');
}

function workerStep(
  input: Spawn,
  roster: Roster,
  current: Step[],
  posture: Mode,
  approved: Step[]
): {
  step: Step;
  agent: AgentDefinition;
  choices?: ChatBatch['tasks'][number]['profileChoices'];
  reviewProfile: boolean;
} {
  const requested = typeof input.who === 'string' ? { agentId: input.who } : input.who;
  const parent =
    !requested.agentId &&
    !requested.provider &&
    (roster.preferred || (requested.name && requested.role))
      ? (roster.preferred ?? roster.parent)
      : undefined;
  const spec = {
    ...requested,
    agentId: requested.agentId?.replace(/^@/, ''),
    provider:
      requested.provider === 'gemini'
        ? ('acp' as const)
        : requested.provider === 'antigravity'
          ? ('agy' as const)
          : (requested.provider ?? parent?.cli)
  };
  const profiles =
    requested.provider === 'gemini'
      ? roster.profiles.filter(
          (p) => p.cli === 'acp' && /^Gemini(?: CLI)?(?:$|[ ·])/i.test(p.label)
        )
      : parent
        ? [parent]
        : roster.profiles;
  const agents = [...roster.agents];
  const existing = agents.find(
    (a) =>
      a.id === spec.agentId ||
      a.slug === spec.agentId ||
      a.name.toLowerCase() === spec.agentId?.toLowerCase()
  );
  // A replacement can keep the role while using a different provider. Resolve
  // its model on that provider, leaving both the saved agent and old task alone.
  const replacement = existing && spec.provider && existing.target.cli !== spec.provider;
  const request = {
    ...spec,
    agentId: replacement ? undefined : (existing?.id ?? spec.agentId),
    provider: existing && !replacement ? undefined : spec.provider,
    mode: undefined
  };
  // A temporary role can use a different login of the same provider. Saved
  // agents keep their own configuration, even in a mixed proposal.
  const options =
    !existing && !spec.agentId
      ? workerTargets(
          request,
          requested.provider === 'gemini' ? profiles : roster.profiles,
          roster.workerDefaults
        )
      : [];
  const folderLogin = spec.provider && roster.teamLogins?.[spec.provider];
  const choices =
    options.length > 1 ||
    (options.length === 1 && folderLogin && options[0].profileId !== folderLogin)
      ? options.map(({ profileId, model, effort }) => ({ profileId: profileId!, model, effort }))
      : undefined;
  const used = new Set(
    approved.flatMap((step) =>
      step.workers
        .filter((w) => (w.id.startsWith('inline-') || w.standIn) && w.target.cli === spec.provider)
        .map((w) => w.target.profileId)
    )
  );
  // A login may have been picked for later work before this provider had
  // any assignments. Resolve only an unambiguous match from this run.
  const scope = approved[0]?.envelope;
  const reserved = spec.provider && scope?.workerLogins?.[spec.provider];
  const previous = choices?.filter((c) => {
    if (used.size) return used.has(c.profileId);
    if (reserved) return reserved === c.profileId;
    // A saved agent's own login does not decide which account an unnamed worker uses.
    if (
      approved.some((s) =>
        s.workers.some((w) => w.target.cli === spec.provider && w.target.profileId === c.profileId)
      )
    )
      return false;
    return scope?.approvedProviders.some(
      (p) => p.cli === spec.provider && p.profileId === c.profileId
    );
  });
  const picked =
    previous?.length === 1
      ? previous[0].profileId
      : choices?.find((c) => c.profileId === folderLogin)?.profileId;
  // A provisional target lets us build the proposal. It is never a vote for that login.
  const preferred = picked ?? profiles.find((p) => choices?.some((c) => c.profileId === p.id))?.id;
  const resolved = resolveWorker(
    request,
    preferred ? roster.profiles.filter((p) => p.id === preferred) : profiles,
    agents,
    true,
    !existing && !spec.agentId ? roster.workerDefaults : undefined
  );
  const assigned = agents.find((a) => a.id === resolved.agentId);
  const agent = replacement ? existing : assigned;
  if (
    !assigned ||
    !agent ||
    !roster.profiles.some(
      (p) => !p.limited && p.id === agent.target.profileId && p.cli === agent.target.cli
    )
  )
    throw new WorkflowError('provider_unavailable', resolved.problem);
  if (agent.id.startsWith('inline-')) agent.id = 'inline-' + randomUUID();
  const fromWorkerId =
    typeof input.worktree === 'object' && 'fromWorkerId' in input.worktree
      ? input.worktree.fromWorkerId
      : undefined;
  const sharedWithWorkerId =
    typeof input.worktree === 'object' && 'sharedWithWorkerId' in input.worktree
      ? input.worktree.sharedWithWorkerId
      : undefined;
  const dependsOn = unique([
    ...(input.afterWorkerIds ?? []),
    ...[fromWorkerId, sharedWithWorkerId].filter((v): v is string => !!v)
  ]);
  if (dependsOn.some((id) => !current.some((s) => s.id === id)))
    throw new WorkflowError('worker_not_found');
  const requestedMode = input.worktree === 'none' ? 'plan' : (input.mode ?? spec.mode);
  const target = { ...assigned.target, mode: requestedMode ?? posture };
  let worker: Step['workers'][number] = {
    id: agent.id,
    label: agent.name,
    instructions: agentInstructions(agent),
    target
  };
  if (!existing && spec.name && spec.role) {
    const specialty = specialtyKey(spec.role);
    const prior = current
      .flatMap((s) => s.workers)
      .find((w) => w.standIn && specialtyKey(w.standIn.specialty) === specialty);
    worker = prior
      ? { ...prior, target }
      : standInWorker(
          {
            name: spec.name,
            specialty: spec.role,
            responsibilities: spec.role,
            guardrails: 'Stay within the current assignment and the team’s approved access.'
          },
          target,
          [...agents, ...current.flatMap((s) => s.workers.flatMap((w) => w.standIn ?? []))]
        );
  }
  const name = (input.label ?? input.task.split(/\s+/).slice(0, 6).join(' '))
    .replace(/\s+/g, ' ')
    .slice(0, 100);
  if (hasToken(name)) throw deny();
  return {
    agent,
    choices,
    reviewProfile: !!choices && !picked,
    step: {
      id: randomUUID(),
      name,
      role: agent.role,
      workers: [worker],
      agentId: worker.id,
      briefTemplate: input.task,
      goal: name,
      interaction: 'autonomous',
      gate: 'auto',
      parallelism: 'single',
      workspace: sharedWithWorkerId
        ? { mode: 'shared_worktree', fromStageId: sharedWithWorkerId }
        : { mode: 'new_worktree', fromStageId: fromWorkerId },
      dependsOn,
      replacesWorkerId: input.replacesWorkerId,
      refreshWorkerId: input.refreshWorkerId,
      fromWorkerId,
      sharedWithWorkerId,
      requestedMode,
      resultsOnly: input.worktree === 'none'
    }
  };
}
function cardTask(step: Step) {
  const { id, target } = step.workers[0];
  return {
    title: step.name,
    brief: step.revision
      ? 'Start in a new copy at ' +
        describeRevision(step.revision.selection) +
        '\n' +
        step.briefTemplate
      : step.briefTemplate,
    agentId: id,
    cli: target.cli,
    profileId: target.profileId,
    mode: target.mode
  };
}
async function makeBatch(
  where: Where,
  roster: Roster,
  steps: Step[],
  agents: AgentDefinition[],
  previous?: RunEnvelope
): Promise<ChatBatch> {
  const project =
    previous?.project ??
    (where.base && where.project
      ? {
          path: where.project.shown,
          baseBranch:
            where.base === 'main' ? 'origin/main' : where.base === 'local' ? 'main' : 'HEAD'
        }
      : undefined);
  const auto = !!where.developer?.isolated;
  const providers = roster.profiles
    .filter((p) => !p.limited && !p.textLimit)
    .map((p) => ({ cli: p.cli, profileId: p.id, label: p.label }));
  const approvedProviders = (previous?.approvedProviders ?? []).filter((p) =>
    providers.some((q) => p.profileId === q.profileId && p.cli === q.cli)
  );
  for (const step of steps) {
    const { cli, profileId } = step.workers[0].target;
    if (!profileId || !providers.some((p) => p.profileId === profileId && p.cli === cli))
      throw new WorkflowError('provider_unavailable');
    if (!approvedProviders.some((p) => p.profileId === profileId && p.cli === cli))
      approvedProviders.push({ cli, profileId });
  }
  const posture = !project
    ? 'plan'
    : auto && steps.some((s) => s.workers[0].target.mode === 'auto')
      ? 'auto_worktree'
      : (previous?.posture ?? (steps.every((s) => s.resultsOnly) ? 'plan' : 'ask'));
  const envelope: RunEnvelope = {
    ...previous,
    project: project && { ...project, path: where.project!.shown },
    version: (previous?.version ?? 0) + 1,
    posture,
    approvedProviders,
    maxConcurrency: previous?.maxConcurrency ?? Math.max(1, Math.min(16, await workerLimit())),
    allowLocalPreviews: previous?.allowLocalPreviews ?? !!project
  };
  if (posture !== 'auto_worktree') {
    delete envelope.autoForAll;
    delete envelope.allowPackageInstalls;
  } else if (previous) {
    envelope.allowPackageInstalls = previous.allowPackageInstalls ?? false;
  }
  delete envelope.allowDependencySetup;
  if (envelope.workerLogins)
    envelope.workerLogins = Object.fromEntries(
      Object.entries(envelope.workerLogins).filter(([cli, profileId]) =>
        allows(envelope, { cli, profileId })
      )
    );
  return {
    title: steps[0].name,
    folder: where.folder,
    provider: AI_NAME[where.target.agent.cli],
    project: where.project?.shown,
    base: project?.baseBranch,
    developer: auto ? 'isolated' : undefined,
    previousEnvelope: previous && { ...previous, project: envelope.project },
    envelope,
    providers,
    teamLogins: roster.teamLogins,
    tasks: steps.map(cardTask),
    specialists: steps.map((s) => {
      const { id, instructions, standIn, target } = s.workers[0];
      const a = agents.find((a) => a.id === id);
      return {
        id,
        instructions,
        label: standIn?.name ?? a?.name ?? AI_NAME[target.cli],
        icon: standIn?.icon ?? a?.icon,
        specialty: standIn?.specialty,
        role: s.role,
        provider: AI_NAME[target.cli],
        spec: workerSpec(id, target),
        profile: id.startsWith('inline-')
      };
    })
  };
}

type Seed = {
  id: string;
  parent: string;
  folder?: string | null;
  title: string;
  steps: Step[];
  envelope: RunEnvelope;
  permissions: WorkerPermissions;
  playbook: string;
  workflowId?: string | null;
  sourceRef?: RunSourceRef & { sha?: string };
  batch?: string;
};
async function createRun(
  tx: Tx,
  seed: Pick<Seed, 'id' | 'title' | 'folder' | 'parent' | 'batch' | 'workflowId' | 'sourceRef'>,
  stages: Step[] = []
) {
  await tx.query(
    `insert into workflow_runs(id,batch_id,parent_chat_id,folder_id,title,status,stages,workflow_id,source_ref)
 values($1,$2,$3,$4,$5,'running',$6,$7,$8)`,
    [
      seed.id,
      seed.batch ?? seed.id,
      seed.parent,
      seed.folder ?? null,
      seed.title,
      JSON.stringify(stages),
      seed.workflowId ?? null,
      JSON.stringify(seed.sourceRef ?? {})
    ]
  );
}
export async function seedPreset(tx: Tx, seed: Seed) {
  const { id, parent, steps, envelope, permissions, playbook } = seed;
  if (!steps[0] || permissions.parent !== parent) throw deny();
  const stub = { ...steps[0], preset: true, dependsOn: [], envelope, permissions };
  await createRun(tx, seed, [stub]);
  await event(tx, id, 'preset', {
    playbook,
    roster: steps.map((s) => ({
      label: s.name,
      who: s.workers.map((w) => (w.id.startsWith('inline-') ? workerSpec(w.id, w.target) : w.id)),
      task: s.briefTemplate,
      mode: s.workers[0]?.target.mode
    })),
    envelope: compact(envelope)
  });
}
export async function startPreset(id: string) {
  const { db } = await memory();
  const { rows } = await db.query<{ parent: string; payload: unknown }>(
    "select parent_chat_id as parent,payload from workflow_runs r join workflow_events e on e.run_id=r.id where e.kind='preset' and r.id=$1 and r.status='running'",
    [id]
  );
  if (rows.length)
    await enqueueNotice(
      rows[0].parent,
      id,
      'preset',
      JSON.stringify({ runId: id, preset: rows[0].payload }),
      0
    );
}

// Concurrent worker calls in one parent turn form a single review.
const proposals = new Map<string, Promise<void>>();
async function serial<T>(key: string, work: () => Promise<T>) {
  const before = proposals.get(key) ?? Promise.resolve();
  const result = before.then(work);
  const next = result.then(
    () => {},
    () => {}
  );
  proposals.set(key, next);
  try {
    return await result;
  } finally {
    if (proposals.get(key) === next) proposals.delete(key);
  }
}
async function pending(line: string) {
  const { db } = await memory();
  return (
    await db.query<{ id: string; proposal: Proposal; created_at: Date }>(
      "select id,proposal,created_at from workflow_proposals where source=$1 and status in ('waiting','draft') and proposal ? 'additions' order by created_at desc limit 1",
      [line]
    )
  ).rows.at(0);
}
async function add(tx: Tx, run: Run, steps: Step[], scope: RunEnvelope, p: WorkerPermissions) {
  if (run.stages[0]?.preset) run.stages = [];
  for (const s of steps) {
    const target = s.workers[0].target;
    target.mode = assignmentMode(scope, s.requestedMode, !s.resultsOnly && !s.mergeIds);
    requireScope(
      scope,
      target,
      run.stages.length + 1,
      new Date(run.created_at ?? Date.now()).getTime()
    );
    if (s.revision) {
      if (!scope.project || (s.revision.parent && s.revision.parent !== run.parent_chat_id))
        throw deny();
      await verifySelection(scope.project.path, s.revision);
    }
    s.permissions = p;
    s.project = scope.project?.path;
    if (!run.stages.length) s.envelope = scope;
    await insertWorker(tx, run, s);
  }
}

export async function proposePreview(line: string, proposal: Proposal) {
  const { parent, where, agents, batch, shared } = proposal;
  const roster = await availableAgents(where.folder, where.choice.profile);
  const task = batch.tasks[0];
  const step: Step = {
    id: randomUUID(),
    name: task.title,
    role: 'verify',
    agentId: agents[0].id,
    workers: [{ id: agents[0].id, instructions: '', target: { ...agents[0].target, mode: 'ask' } }],
    briefTemplate: task.brief,
    goal: task.title,
    interaction: 'autonomous',
    parallelism: 'single',
    gate: 'auto',
    workspace: { mode: 'shared_worktree' },
    dependsOn: [],
    handoff: { preview: true, shared, choice: where.choice, parentProfile: where.choice.profile }
  };
  const card = await makeBatch(where, roster, [step], agents);
  if (!card.envelope?.project) return 'unavailable';
  card.tasks[0] = {
    ...card.tasks[0],
    preview: true,
    sourceTask: task.sourceTask,
    sharedBranch: task.sharedBranch
  };
  await saveProposal(line, {
    parent,
    where,
    agents,
    shared,
    batch: card,
    runId: randomUUID(),
    additions: [step]
  });
  return 'waiting';
}

// A pick must match both the stored review and a currently usable login.
// The card cannot replace a saved agent or change a worker's permissions.
export function reviewedTargets(
  batch: ChatBatch,
  choice: ChatSelection,
  profiles: Roster['profiles'],
  additions: Step[],
  scope: RunEnvelope,
  retired: (p: RunEnvelope['approvedProviders'][number]) => boolean = () => false
) {
  if (
    requiredProfiles(batch, choice.taskProfiles, choice.taskTargets).some(
      (p) => !retired(p) && !allows(scope, p)
    )
  )
    return false;
  for (const [i, task] of batch.tasks.entries()) {
    const pick = choice.taskTargets?.[i];
    if (pick) {
      const worker = additions[i]?.workers[0];
      if (
        !task.workerChoice ||
        !batch.workerProfiles ||
        !offered(batch.workerProfiles, pick) ||
        !worker ||
        worker.id !== task.agentId ||
        (!worker.id.startsWith('inline-') && !worker.standIn) ||
        worker.target.cli !== task.cli ||
        worker.target.profileId !== task.profileId ||
        !allows(scope, pick)
      )
        return false;
      const [target] = workerTargets(
        { provider: pick.cli, model: pick.model, reasoning: pick.effort },
        profiles.filter((p) => p.id === pick.profileId)
      );
      if (!target || target.model !== pick.model || target.effort !== pick.effort) return false;
      worker.target = { ...target, mode: worker.target.mode };
      if (!worker.standIn) worker.label = AI_NAME[pick.cli];
      continue;
    }
    const profileId = choice.taskProfiles?.[i] ?? task.profileId;
    if (!task.cli || !profileId || !allows(scope, { cli: task.cli, profileId })) return false;
    if (!task.profileChoices) {
      if (profileId !== task.profileId) return false;
      continue;
    }
    const option = task.profileChoices.find((p) => p.profileId === profileId);
    const worker = additions[i]?.workers[0];
    const profile = profiles.find((p) => p.cli === task.cli && p.id === profileId);
    if (
      !worker ||
      (!worker.id.startsWith('inline-') && !worker.standIn) ||
      worker.id !== task.agentId ||
      worker.target.cli !== task.cli ||
      !option ||
      !profile ||
      profile.limited ||
      profile.signInId ||
      profile.chatOnly ||
      profile.textLimit ||
      !validChoice(profile, { model: option.model ?? '', effort: option.effort ?? '' })
    )
      return false;
    worker.target = { ...worker.target, profileId, model: option.model, effort: option.effort };
  }
  return true;
}

export async function prepareTeam(
  line: string,
  proposal: Proposal,
  choice: ChatSelection,
  inherited?: {
    turn: LiveTurn;
    session: NonNullable<WorkerPermissions['parentSession']>;
    downloads?: boolean;
  }
) {
  const { parent, where, additions, runId, batch, change, shared } = proposal;
  const { db } = await memory();
  if (!runId || !additions || !batch.envelope || !choice.envelope || !batch.providers) return;
  const stillValid = async () => {
    const current = await destination(parent, line);
    if (
      !current ||
      current.hidden ||
      !isDeepStrictEqual(JSON.parse(JSON.stringify(current)), where)
    )
      throw deny();
  };
  await stillValid();
  const roster = await availableAgents(where.folder, where.choice.profile);
  const profiles = batch.providers.filter((p) =>
    roster.profiles.some(
      (q) => !q.limited && !q.textLimit && p.cli === q.cli && p.profileId === q.id
    )
  );
  // A previously approved login can disappear while the card is open (or
  // before an older build created it). Retire only that exact grant. Neither
  // a new request nor a worker's actual target can be approved offline.
  const retired = (p: RunEnvelope['approvedProviders'][number]) =>
    !!batch.previousEnvelope &&
    allows(batch.previousEnvelope, p) &&
    !profiles.some((q) => p.profileId === q.profileId && p.cli === q.cli);
  const selected = envelopeSchema.parse(choice.envelope);
  selected.approvedProviders = selected.approvedProviders.filter((p) => !retired(p));
  const scope = reviewEnvelope(selected, batch.envelope, profiles, !!where.developer?.isolated);
  // Only the live parent preset can confer legacy dependency setup.
  if (inherited?.downloads) scope.allowDependencySetup = true;
  if (!reviewedTargets(batch, choice, roster.profiles, additions, scope, retired)) return;
  if (scope.project) {
    requireTeamProject();
    if (!where.project || where.project.shown !== scope.project.path) return;
    scope.project.path = where.project.path;
  }
  for (const { workers } of additions) {
    const w = workers[0];
    if (!allows(scope, w.target)) return;
    const original = proposal.agents.find((a) => a.id === w.id);
    if (
      !w.id.startsWith('inline-') &&
      !w.standIn &&
      !roster.agents.some(
        (a) =>
          a.id === w.id &&
          a.target.profileId === original?.target.profileId &&
          a.target.cli === original?.target.cli
      )
    )
      return;
  }
  const folders = where.folder ? (await resolvedFolder(db, where.folder)).path : [];
  const p = envelopePermissions(parent, folders, scope);
  if (inherited) p.parentSession = inherited.session;
  return async () => {
    await stillValid();
    if (shared) {
      const { shareableCheckout } = await import('./results.ts');
      const tree = await shareableCheckout(parent, shared.task, where.project!.path);
      if (!tree || tree.folder !== shared.folder || tree.branch !== shared.branch) throw deny();
      additions[0].previewChat = (
        await db.query<{ child_chat_id: string }>(
          'select child_chat_id from workflow_tasks where id=$1',
          [shared.task]
        )
      ).rows[0].child_chat_id;
    }
    const run = await db.transaction(async (tx) => {
      if (
        inherited &&
        (inherited.turn.closed ||
          inherited.turn.signal.aborted ||
          !workerPermissionsCurrent(p, parent) ||
          (await team(tx, parent)) ||
          (await tx.query('select 1 from workflow_proposals where source=$1 limit 1', [line])).rows
            .length)
      )
        throw deny();
      if (!batch.previousEnvelope)
        await createRun(tx, {
          id: runId,
          title: batch.title ?? batch.tasks[0].title,
          folder: where.folder,
          parent
        });
      const run = await locked(tx, runId);
      if (!run || !workerPermissionsCurrent(p, parent) || !(await visibleRun(tx, run)))
        throw deny();
      if (batch.previousEnvelope) {
        const old = requireLive(run, parent, where);
        if (
          old.version !== batch.previousEnvelope.version ||
          old.project?.baseBranch !== scope.project?.baseBranch
        )
          throw deny();
        run.stages[0].envelope = scope;
        for (const s of run.stages) s.permissions = p;
        const tasks = await tasksFor(tx, run.id);
        const tightened = tasks.filter(
          (t) =>
            allows(scope, t.target) &&
            modes.indexOf(t.target.mode as Mode) > modes.indexOf(ceiling(scope)) &&
            (ceiling(scope) === 'plan' || !run.stages.find((s) => s.id === t.stage_id)?.mergeIds)
        );
        if (tightened.length) await changeModes(tx, run, tightened, ceiling(scope));
        if (scope.autoForAll && !old.autoForAll) {
          const eligible = tasks.filter((t) => {
            const stage = run.stages.find((s) => s.id === t.stage_id);
            return (
              stage &&
              !stage.resultsOnly &&
              !stage.mergeIds &&
              !['cancelled', 'completed', 'failed'].includes(t.status) &&
              t.target.mode === 'ask' &&
              allows(scope, t.target)
            );
          });
          if (eligible.length) await changeModes(tx, run, eligible, 'auto');
        }
        if (change) {
          const selected = choose(tasks, change.ids);
          if (change.mode) await changeModes(tx, run, selected, assignmentMode(scope, change.mode));
          if (change.message) await steer(tx, run, selected[0], change.message);
          if (change.messages) {
            for (const task of selected) {
              const message = change.messages[task.id];
              if (!message && change.mode) continue;
              if (!message || pendingQuestion(task)) throw new WorkflowError('worker_busy');
              await steer(tx, run, task, message);
            }
          }
        }
      }
      await add(tx, run, additions, scope, p);
      if (choice.shareFiles?.length) {
        const approved = proposal.references?.filter((_, i) => choice.shareFiles!.includes(i));
        if (!approved || approved.length !== choice.shareFiles.length || !run.stages.length)
          throw deny();
        run.stages[0].teamFiles = [...(run.stages[0].teamFiles ?? []), ...approved];
      }
      await event(tx, run.id, 'access_reviewed', {
        version: scope.version,
        posture: scope.posture
      });
      await publish(tx, run);
      return run;
    });
    applyLiveModes(run);
    void drain();
    return 'started' as const;
  };
}

async function spawnOne(turn: LiveTurn, input: Spawn, where: Where) {
  const parent = turn.chat!,
    line = turn.list!.line!,
    db = (await memory()).db;
  if (
    turn.closed ||
    turn.signal.aborted ||
    (turn.teamRun && input.runId && input.runId !== turn.teamRun)
  )
    throw deny();
  if (
    input.projectName ||
    (input.worktree && input.worktree !== 'none') ||
    (input.mode && input.mode !== 'plan') ||
    (typeof input.who === 'object' && input.who.mode && input.who.mode !== 'plan')
  )
    requireTeamProject();
  const saved = await pending(line);
  const prior = saved?.proposal;
  if (turn.guest && (prior || input.who !== turn.guest.id || input.runId)) throw deny();
  if (
    prior &&
    (prior.parent !== parent ||
      prior.shared ||
      prior.change ||
      (input.runId && input.runId !== prior.runId))
  )
    throw deny();
  const run =
    turn.guest || (prior && !prior.batch.previousEnvelope)
      ? undefined
      : await team(db, parent, turn.teamRun ?? input.runId ?? prior?.runId);
  const scope = run && requireLive(run, parent, where);
  const roster = await availableAgents(where.folder, where.choice.profile);
  const current = [...(run?.stages ?? []), ...(prior?.additions ?? [])];
  const { step, agent, choices, reviewProfile } = workerStep(
    input,
    roster,
    current,
    scope ? ceiling(scope) : where.developer?.isolated ? 'auto' : where.base ? 'ask' : 'plan',
    run?.stages ?? []
  );
  const specialist = step.workers[0].standIn;
  const identity = specialist && { name: specialist.name, role: specialist.specialty };
  if (
    input.refreshWorkerId &&
    (!scope?.project ||
      input.replacesWorkerId ||
      step.sharedWithWorkerId ||
      step.resultsOnly ||
      !run?.stages.some((s) => s.id === input.refreshWorkerId && !s.mergeIds && !s.resultsOnly))
  )
    throw deny();
  if (typeof input.worktree === 'object' && 'revision' in input.worktree) {
    if (
      turn.guest ||
      !where.project ||
      !where.base ||
      (scope && !scope.project) ||
      input.projectName
    )
      throw deny();
    step.revision = await selectRevision(
      where.project.path,
      input.worktree.revision,
      parent,
      turn.signal
    );
  }
  if (input.refreshWorkerId) {
    if (!run || (!step.revision && !step.fromWorkerId)) throw deny();
    const old = (await tasksFor(db, run.id)).find((t) => t.id === input.refreshWorkerId);
    if (!old || old.workspace.supersededBy || !['completed', 'failed'].includes(old.status))
      throw new WorkflowError('worker_busy');
    step.refreshAttempt = old.stage_attempt;
  }
  const id = run?.id ?? prior?.runId ?? randomUUID();
  if (!turn.guest) turn.onTeam?.(id);
  const offer = await offerReferences(turn, run, input.reviewEarlierFiles || !!prior?.references);
  if (run && scope && !prior && !reviewProfile && !offer && allows(scope, step.workers[0].target)) {
    try {
      await db.transaction(async (tx) => {
        const lockedRun = await locked(tx, id);
        if (turn.closed || turn.signal.aborted || !lockedRun || !(await visibleRun(tx, lockedRun)))
          throw deny();
        const approved = requireLive(lockedRun, parent, where);
        requireScope(
          approved,
          step.workers[0].target,
          lockedRun.stages.filter((s) => !s.preset).length + 1,
          new Date(lockedRun.created_at!).getTime()
        );
        await add(tx, lockedRun, [step], approved, lockedRun.stages[0].permissions!);
        await publish(tx, lockedRun);
      });
      void drain();
      return data({
        ...toolOutcome('accepted', 'queued'),
        workerId: step.id,
        ...(identity && { specialist: identity }),
        runId: id,
        status: 'queued'
      });
    } catch (e) {
      if (!(e instanceof WorkflowError) || e.code !== 'envelope_exceeded') throw e;
    }
  }
  const additions = [...(prior?.additions ?? []), step];
  const agents = [...(prior?.agents ?? []), agent];
  const batch = await makeBatch(where, roster, additions, agents, scope);
  batch.tasks.forEach((task, i) => {
    const worker = additions[i].workers[0];
    if ((worker.id.startsWith('inline-') || worker.standIn) && agents[i].id.startsWith('inline-')) {
      batch.workerProfiles ??= workerCatalog(roster.profiles, roster.workerDefaults);
      task.workerChoice = { model: worker.target.model ?? '', effort: worker.target.effort ?? '' };
    }
    const options = i === batch.tasks.length - 1 ? choices : prior?.batch.tasks[i]?.profileChoices;
    // Include an explicit ID in the reviewed list only for the matching login.
    // Keep offered() strict so an edited approval cannot invent another choice.
    if (task.workerChoice && batch.workerProfiles) {
      for (const choice of options ?? [{ ...task.workerChoice, profileId: task.profileId }]) {
        const profile = batch.workerProfiles.find(
          (p) => p.profileId === choice.profileId && p.cli === task.cli
        );
        if (!profile || !choice.model || choice.effort === 'persistent') continue;
        const listed = profile.models.find((m) => m.id === choice.model);
        if (!listed)
          profile.models.push({
            id: choice.model,
            label: choice.model + ' (not listed)',
            efforts: choice.effort ? [choice.effort] : [],
            defaultEffort: choice.effort ?? ''
          });
        else if (choice.effort && !listed.efforts.includes(choice.effort))
          listed.efforts.push(choice.effort);
      }
    }
    if (options) {
      task.profileChoices = options;
      task.reviewedProfile =
        i === batch.tasks.length - 1
          ? reviewProfile
            ? undefined
            : task.profileId
          : prior?.batch.tasks[i]?.reviewedProfile;
    }
  });
  if (scope && batch.envelope?.softBudget) {
    const budget = { ...batch.envelope.softBudget };
    if (budget.maxWorkers) budget.maxWorkers = Math.max(budget.maxWorkers, current.length + 1);
    if (budget.maxMinutes)
      budget.maxMinutes = Math.max(
        budget.maxMinutes,
        Math.ceil((Date.now() - new Date(run!.created_at!).getTime()) / 60000) + 10
      );
    batch.envelope.softBudget = budget;
  }
  if (
    available('team-git') &&
    !scope &&
    !where.project &&
    !turn.guest &&
    (prior?.batch.offerProject || (input.worktree !== 'none' && input.projectName))
  ) {
    const projectName = input.projectName ?? prior?.batch.projectName;
    if (projectName && hasToken(projectName)) throw deny();
    Object.assign(batch, { offerProject: true, projectName, sourceLine: line });
  }
  showReferences(batch, run, offer);
  const proposal = {
    parent,
    batch,
    where,
    agents,
    runId: id,
    additions,
    references: offer?.references
  };
  // Inherit only this parent's live isolated session. Other accounts and shared files need review.
  if (
    !run &&
    !saved &&
    !turn.guest &&
    !turn.coordinating &&
    turn.mode === 'auto' &&
    !reviewProfile &&
    !offer &&
    !input.reviewEarlierFiles &&
    !input.projectName &&
    where.developer?.isolated &&
    where.project &&
    batch.envelope?.project &&
    step.workers[0].target.profileId === where.choice.profile &&
    step.workers[0].target.cli === where.target.agent.cli
  ) {
    const { effectiveSession } = await import('../live/mode.ts');
    const session: import('../live/session.ts').Session | null = await effectiveSession(parent);
    if (
      session?.worktree &&
      session.id === turn.write?.session?.id &&
      session.worktree.source === where.project.path &&
      session.preset?.mode === 'auto' &&
      session.preset.profile === where.choice.profile &&
      session.preset.commands &&
      session.preset.edits
    ) {
      const envelope: RunEnvelope = { ...batch.envelope, posture: 'auto_worktree' };

      const launch = await prepareTeam(
        line,
        { ...proposal, where: JSON.parse(JSON.stringify(where)) },
        { selected: [0], worktrees: true, commands: false, autoSave: false, envelope },
        {
          turn,
          session: { id: session.id, profile: session.preset.profile },
          downloads: !!session.preset.downloads
        }
      );
      if (!launch) throw deny();
      await launch();
      return data({
        ...toolOutcome('accepted', 'queued'),
        workerId: step.id,
        ...(identity && { specialist: identity }),
        runId: id,
        status: 'queued'
      });
    }
  }
  if (saved) {
    if (!(await appendProposal(saved, proposal, turn.proposalOwner ?? turn.signal)))
      throw new WorkflowError('worker_busy');
  } else {
    // A guest may only propose itself. Parent turns can issue several calls.
    turn.handoffProposal = await saveProposal(
      line,
      proposal,
      turn.guest ? undefined : (turn.proposalOwner ?? turn.signal)
    );
  }
  if (turn.guest) turn.canStartChats = false;
  return {
    ...data({
      ...toolOutcome('waiting', 'needs_approval', ['wait_for_user']),
      workerId: step.id,
      ...(identity && { specialist: identity }),
      runId: id,
      status: 'awaiting_approval'
    }),
    ...{ waiting: true as const, notes: [waiting] }
  };
}
function choose<T extends { id: string }>(tasks: T[], ids?: string[]) {
  if (!ids) return tasks;
  if (!ids.length) throw deny();
  return unique(ids).map((id) => {
    const task = tasks.find((t) => t.id === id);
    if (!task) throw new WorkflowError('worker_not_found');
    return task;
  });
}
// A shared checkout can have several contributors. Use the most recent finished
// snapshot on each branch, including a fix made in a different chat.
export function mergeInputs(tasks: Task[]) {
  const branches = new Map<string, Task>();
  for (const task of tasks) {
    const branch = task.workspace.snapshot?.branch;
    if (
      task.status !== 'completed' ||
      task.workspace.supersededBy ||
      !branch ||
      branch.endsWith('/integrated')
    )
      continue;
    const prior = branches.get(branch);
    if (!prior || Number(prior.finished_at ?? 0) <= Number(task.finished_at ?? 0))
      branches.set(branch, task);
  }
  return [...branches.values()];
}

async function integrate(tx: Tx, run: Run, tasks: Task[], targets: Task[], name: string) {
  const first = run.stages[0];
  if (!first.envelope?.project || ceiling(first.envelope) === 'plan' || hasToken(name))
    throw deny();
  if (!targets.length)
    throw new WorkflowError('worker_not_found', 'No finished branches are ready to combine.');
  const mergeIds = targets.map((t) => {
    if (
      t.status !== 'completed' ||
      t.workspace.supersededBy ||
      staleInputs(t, tasks).length ||
      !t.workspace.snapshot ||
      t.workspace.snapshot.branch.endsWith('/integrated')
    )
      throw new WorkflowError('worker_busy');
    return t.id;
  });
  // Append a node for every wave. Rewiring the original integration to wait for
  // a later fork of itself would create a cycle in the map and in the queue.
  const previous = run.stages.findLast((s) => s.mergeIds);
  const previousTask = tasks.find((t) => t.id === previous?.id);
  if (previous && (!previousTask || !['completed', 'failed'].includes(previousTask.status)))
    throw new WorkflowError('worker_busy');
  const owner = previousTask?.workspace.checkout ? previousTask.id : undefined;
  const s: Step = {
    id: randomUUID(),
    name,
    role: 'custom',
    briefTemplate: name,
    goal: name,
    interaction: 'autonomous',
    parallelism: 'single',
    gate: 'auto',
    workspace: owner ? { mode: 'shared_worktree', fromStageId: owner } : { mode: 'new_worktree' },
    sharedWithWorkerId: owner,
    dependsOn: owner ? [owner, ...mergeIds] : mergeIds,
    mergeIds,
    integrate: true,
    workers: [
      {
        id: 'inline-integration',
        instructions: '',
        // Local integration has no model call. The original worker's grant may have retired.
        target: {
          ...first.envelope.approvedProviders[0],
          mode: ceiling(first.envelope)
        } as Task['target']
      }
    ],
    permissions: first.permissions,
    project: first.project
  };
  await insertWorker(tx, run, s);
  return s.id;
}

export async function orchestration(turn: LiveTurn, tool: string, raw: unknown): Promise<LiveRead> {
  try {
    const parent = turn.chat,
      line = turn.list?.line;
    if (
      !parent ||
      !line ||
      turn.closed ||
      turn.signal.aborted ||
      (turn.guest && tool !== 'spawn_worker') ||
      (!turn.canStartChats && !turn.coordinating) ||
      workers.has(parent)
    )
      throw deny();
    const where = await destination(parent, line, turn);
    if (!where || where.hidden || where.context?.startsWith('handoff:')) throw deny();
    const { db } = await memory();
    if (tool === 'request_access_review') {
      const { runId, operationId } = accessReview.parse(raw);
      const result = await reviewTeamAccess(turn, runId, operationId);
      if (!result) throw deny();
      return {
        ...said(JSON.stringify(result)),
        refused: result.decision === 'approved' ? undefined : true
      };
    }
    if (tool === 'spawn_worker')
      return await serial(line, () => spawnOne(turn, spawn.parse(raw), where));
    const input =
      tool === 'check_workers'
        ? check.parse(raw)
        : tool === 'message_worker'
          ? message.parse(raw)
          : control.parse(raw);
    if (turn.teamRun && input.runId && input.runId !== turn.teamRun) throw deny();
    const requestedRun = turn.teamRun ?? input.runId;
    if (tool === 'check_workers') {
      // The first assignment has an ID before the run exists. Show the parent's
      // own pending card without treating its proposed access as a live grant.
      const card = (await pending(line))?.proposal;
      const pendingTeam =
        card?.parent === parent && !card.change && (!requestedRun || requestedRun === card.runId)
          ? card
          : undefined;
      const current =
        pendingTeam && !pendingTeam.batch.previousEnvelope
          ? undefined
          : await team(db, parent, requestedRun ?? pendingTeam?.runId);
      const tasks = current ? await tasksFor(db, current.id) : [];
      if (turn.closed || turn.signal.aborted || (current && !(await visibleRun(db, current))))
        throw deny();
      if (current && active(current)) {
        requireLive(current, parent, where);
        turn.onTeam?.(current.id);
      }
      if ('evidence' in input && input.evidence) {
        if (!current || !input.resultFor) throw deny();
        const scope = requireLive(current, parent, where, true);
        const { workerEvidence } = await import('./evidence.ts');
        const evidence = await workerEvidence(
          turn,
          current,
          tasks,
          input,
          scope.project?.path,
          async () => {
            if (turn.closed || turn.signal.aborted || !(await visibleRun(db, current)))
              return false;
            const latest = await team(db, parent, current.id);
            if (!latest || latest.status !== current.status) return false;
            requireLive(latest, parent, where, true);
            const rows = await tasksFor(db, current.id);
            return tasks
              .filter((t) => t.id === input.resultFor || t.id === input.compareWith)
              .every((t) =>
                rows.some(
                  (r) =>
                    r.id === t.id &&
                    r.stage_attempt === t.stage_attempt &&
                    r.child_chat_id === t.child_chat_id &&
                    r.workspace.checkout === t.workspace.checkout &&
                    r.workspace.snapshot?.commit === t.workspace.snapshot?.commit &&
                    r.workspace.supersededBy === t.workspace.supersededBy
                )
              );
          }
        );
        record('team.request', {
          action: 'evidence',
          outcome: evidence.refused || evidence.failed ? 'failed' : 'completed'
        });
        return evidence;
      }
      if ('resultFor' in input && input.resultFor) {
        const { resultPage } = await import('./team-context.ts');
        return resultPage(tasks, input.resultFor, input.offset, true);
      }
      const pendingWorkers = (pendingTeam?.additions ?? []).filter(
        (s) => !tasks.some((t) => t.id === s.id)
      );
      const rows = [
        ...tasks.map((t) => ({ id: t.id, info: summary(t, current!, tasks) })),
        ...pendingWorkers.map((s) => ({
          id: s.id,
          info: { workerId: s.id, label: s.name, status: 'awaiting_approval' }
        }))
      ];
      return data({
        runId: current?.id ?? pendingTeam?.runId,
        envelope: current ? compact(current.stages[0].envelope!) : undefined,
        sharedReferences: current?.stages[0]?.teamFiles?.map((f) => f.marker) ?? [],
        workers: choose(rows, check.parse(raw).workerIds).map((row) => row.info)
      });
    }
    const current = await team(db, parent, requestedRun);
    if (!current) throw new WorkflowError('worker_not_found');
    const id = current.id;
    const request = 'workerId' in input ? input : undefined;
    const operation = tool === 'control_workers' ? control.parse(raw) : undefined;
    const chosen = request ? [request.workerId] : operation?.workerIds;
    const requestedMode =
      request?.mode ?? (operation?.action === 'set_mode' ? operation.mode : undefined);
    const scope =
      operation?.action === 'stop'
        ? current.stages[0].envelope!
        : requireLive(current, parent, where);
    turn.onTeam?.(id);
    if (operation?.action === 'post_update') {
      const text = operation.summary;
      if (!text || text.length > 1200 || chosen || operation.mode || operation.mergeLabel)
        throw new WorkflowError(
          'permission_denied',
          'The team update needs a short message for the whole team.',
          'Send post_update with only runId, action and summary (up to 1200 characters). Omit workerIds. No permission change is needed.'
        );
      if (
        decideText({ text }, rulesFor('say', await (await memory()).guardrails())).action !== 'keep'
      )
        throw deny();
      await db.transaction(async (tx) => {
        const run = await locked(tx, id);
        if (!run || turn.closed || turn.signal.aborted || !(await visibleRun(tx, run)))
          throw deny();
        requireLive(run, parent, where);
        const last = await tx.query<{ text: string }>(
          `select payload->>'text' as text from workflow_events
          where run_id=$1 and kind='coordinator_update' order by created_at desc limit 1`,
          [id]
        );
        if (last.rows[0]?.text !== text) await event(tx, id, 'coordinator_update', { text });
      });
      return data({ runId: id, status: 'posted' });
    }
    if (request) {
      const [worker] = choose(await tasksFor(db, id), chosen);
      if (worker.status === 'failed') {
        const { catalog } = await import('../chat-models.ts');
        const profile = (await catalog()).profiles.find(
          (p) => p.id === worker.target.profileId && p.cli === worker.target.cli
        );
        if (profile?.signInId) throw signInFailure(profile.cli);
        if (!profile || profile.chatOnly || profile.limited || !allows(scope, worker.target))
          throw new WorkflowError('provider_unavailable');
      }
      const question = pendingQuestion(worker);
      if (question)
        return data({
          workerId: worker.id,
          question,
          hint: "Wait for the user's answer on the question card. Do not bypass approval."
        });
    }
    const offer = request
      ? await offerReferences(turn, current, request.reviewEarlierFiles)
      : undefined;
    const elevate = requestedMode && modes.indexOf(requestedMode) > modes.indexOf(ceiling(scope));
    if (offer || elevate) {
      const tasks = choose(await tasksFor(db, id), chosen).filter(
        (t) => !current.stages.find((s) => s.id === t.stage_id)?.mergeIds
      );
      const steps = tasks
        .map((t) => current.stages.find((s) => s.id === t.stage_id)!)
        .filter((s) => !elevate || !s.resultsOnly);
      if (
        !steps.length ||
        (elevate && (!scope.project || (requestedMode === 'auto' && !where.developer?.isolated)))
      )
        throw deny();
      // All changes to one envelope share a draft, with or without uploads.
      // Rebuild the batch from unique stages so overlaps remain one decision.
      await serial(line, async () => {
        if (turn.closed || turn.signal.aborted) throw deny();
        const saved = await pending(line);
        const previous = saved?.proposal;
        if (
          saved &&
          (!previous?.change ||
            previous.parent !== parent ||
            previous.runId !== id ||
            previous.change.mode !== requestedMode ||
            previous.batch.previousEnvelope?.version !== scope.version ||
            !isDeepStrictEqual(previous.references, offer?.references) ||
            !isDeepStrictEqual(previous.where, JSON.parse(JSON.stringify(where))))
        )
          throw new WorkflowError('worker_busy');
        const messages = { ...previous?.change?.messages };
        if (request) {
          const prior = messages[request.workerId];
          if (prior && prior !== request.message) throw new WorkflowError('worker_busy');
          messages[request.workerId] = request.message;
        }
        const ids = [...new Set([...(previous?.change?.ids ?? []), ...steps.map((s) => s.id)])];
        const combined = ids.map((id) => {
          const stage = current.stages.find((s) => s.id === id);
          if (!stage) throw new WorkflowError('worker_busy');
          return stage;
        });
        const roster = await availableAgents(where.folder, where.choice.profile);
        const batch = await makeBatch(where, roster, combined, roster.agents, scope);
        if (elevate && requestedMode) {
          batch.envelope!.posture = requestedMode === 'auto' ? 'auto_worktree' : requestedMode;
          batch.tasks.forEach((task) => (task.mode = requestedMode));
        } else batch.envelope!.posture = scope.posture;
        showReferences(batch, current, offer);
        const proposal: Proposal = {
          parent,
          where,
          batch,
          agents: [],
          additions: [],
          runId: id,
          references: offer?.references,
          change: { ids, mode: requestedMode, messages }
        };
        if (turn.closed || turn.signal.aborted) throw deny();
        if (saved) {
          if (!(await appendProposal(saved, proposal, turn.proposalOwner ?? turn.signal)))
            throw new WorkflowError('worker_busy');
        } else
          turn.handoffProposal = await saveProposal(
            line,
            proposal,
            turn.proposalOwner ?? turn.signal
          );
      });
      return {
        waiting: true,
        ...data({
          ...toolOutcome('waiting', 'needs_approval', ['wait_for_user']),
          status: 'awaiting_approval',
          runId: id
        }),
        notes: [waiting]
      };
    }
    const result = await db.transaction(async (tx) => {
      const run = await locked(tx, id);
      if (!run || turn.signal.aborted || !(await visibleRun(tx, run))) throw deny();
      if (!active(run) || run.parent_chat_id !== parent) throw deny();
      if (operation?.action !== 'stop') requireLive(run, parent, where);
      const all = await tasksFor(tx, id);
      const selected = choose(all, chosen);
      const live = selected.filter((t) => !['cancelled', 'completed', 'failed'].includes(t.status));
      let merged: string | undefined;
      if (request) {
        if (pendingQuestion(selected[0])) return { run, waiting: selected[0] };
        if (request.mode) await changeModes(tx, run, selected, request.mode);
        await steer(tx, run, selected[0], request.message);
      } else if (operation?.action === 'rework') {
        if (
          !operation.reviewerId ||
          !chosen ||
          !(await assignRework(tx, run, all, operation.reviewerId, chosen))
        )
          throw deny();
      } else if (operation?.action === 'set_mode' && requestedMode) {
        await changeModes(
          tx,
          run,
          (chosen?.length ? selected : live).filter(
            (t) =>
              requestedMode === 'plan' ||
              !run.stages.some((s) => s.id === t.stage_id && (s.mergeIds || s.resultsOnly))
          ),
          requestedMode
        );
      } else if (operation?.action === 'stop') {
        if (!chosen?.length) {
          await stopLocked(tx, run);
          return { run, ended: true };
        }
        await cancelTasks(
          tx,
          [id],
          selected.map((t) => t.id)
        );
        for (const t of selected) clearQuestion(id, t.id);
        for (const t of live) await event(tx, id, 'worker_stopped', {}, t.id);
      } else if (operation?.action === 'finish_run') {
        if (
          all.some((t) => ['running', 'queued', 'waiting_user'].includes(t.status)) ||
          !all.length
        )
          throw new WorkflowError('worker_busy', 'The team still has work or decisions pending.');
        for (const task of all) {
          if (task.workspace.supersededBy) continue;
          if (
            task.workspace.returnedTo ||
            (task.status === 'completed' && task.receipt?.findings?.some(activeBlocker))
          )
            throw new WorkflowError(
              'worker_busy',
              'A review still has open findings.',
              'Check resultFor ' +
                task.id +
                '. Coordinate fixes in Team chat and rerun or refresh that worker to verify the result before finishing.'
            );
          if (task.status !== 'completed') continue;
          const stage = run.stages.find((s) => s.id === task.stage_id);
          if (!stage) throw deny();
          if ((reviewStep(stage) || stage.revision) && staleInputs(task, all).length)
            throw staleRevision();
          if (stage.revision) {
            if (!scope.project) throw deny();
            await verifySelection(scope.project.path, stage.revision);
          }
        }
        const latest = run.stages.findLast((s) => s.mergeIds);
        const integration = all.find((t) => t.id === latest?.id);
        if (integration?.status === 'completed' && staleInputs(integration, all).length)
          throw new WorkflowError(
            'worker_busy',
            'The integration inputs changed.',
            'Check the worker revisions and merge the intended inputs again before sign-off.'
          );
        const done =
          all.some((t) => t.status === 'completed' && !t.workspace.supersededBy) &&
          (!latest || all.find((t) => t.id === latest.id)?.status === 'completed');
        await event(tx, id, 'team_finished', {
          summary: operation.summary,
          answer: turn.teamRun === id ? turn.teamAnswerId : undefined
        });
        await transition(tx, run, done ? 'completed' : 'failed', run.stages.length - 1);
        return { run, ended: true };
      } else if (operation?.action === 'merge_branches') {
        const targets = chosen?.length ? selected : mergeInputs(all);
        merged = await integrate(tx, run, all, targets, operation.mergeLabel ?? 'Combine changes');
      } else throw deny();
      await publish(tx, run);
      return { run, merged };
    });
    if (result.waiting)
      return data({
        workerId: result.waiting.id,
        question: pendingQuestion(result.waiting),
        hint: "Wait for the user's answer on the question card. Do not bypass approval."
      });
    if (operation?.action === 'stop') await refreshInputs(db, id);
    else if (result.ended) cancelWake(id);
    else applyLiveModes(result.run);
    void drain();
    if (result.merged) {
      const start = Date.now();
      do {
        const peers = await tasksFor(db, id);
        const task = peers.find((t) => t.id === result.merged);
        if (!task) throw new WorkflowError('worker_not_found');
        if (!['running', 'queued'].includes(task.status) || Date.now() - start > 15000)
          return data({ runId: id, ...summary(task, result.run, peers) });
        await sleep(100, undefined, { signal: turn.signal });
      } while (!turn.signal.aborted);
    }
    return data({
      runId: id,
      status: request
        ? 'queued'
        : operation?.action === 'stop'
          ? 'stopped'
          : operation?.action === 'finish_run'
            ? 'finished'
            : 'updated'
    });
  } catch (error) {
    if (error instanceof z.ZodError)
      return {
        ...said(JSON.stringify(toolOutcome('blocked', 'invalid_input', ['correct_input']))),
        refused: true
      };
    const problem = failure(error, 'permission_denied');
    const outcome =
      error instanceof AccessReviewRequired
        ? await accessGap(turn, error.run)
        : toolOutcome('blocked', problem.code);
    record('chat.workerError', { code: problem.code });
    return { ...said(JSON.stringify({ ...problem.toJSON(), ...outcome })), refused: true };
  }
}
