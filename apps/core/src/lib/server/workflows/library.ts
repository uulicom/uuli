import { available } from '@uuli/platform';
import { pathProblem } from '../../chats/workflow-paths.ts';
import { agentInstructions } from '../../chats/agent-personality.ts';
import type { ChatProfile } from '../../chats/models.ts';
import { branchChoices } from '../live/worktree.ts';
import { addable } from '../live/write-scope.ts';
import { envelopePermissions } from '../live/worker-grants.ts';
import { reviewEnvelope, allows, ceiling, envelopeSchema, type RunEnvelope } from './envelope.ts';
import { handoffStages } from '../../chats/handoff-plan.ts';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { selection, reviewedTicket, preparePull } from './sources.ts';
import { chatChoiceKey } from '../chat-models.ts';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { error } from '@sveltejs/kit';
import { memory, type Db } from '@uuli/memory';
import type { AccessChoice, AgentDefinition, StageDefinition, RunSourceRef } from '@uuli/contract';
import type { Step } from './store-types.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { developerIdentityMatches, resolvedFolder, folderDefaults } from '../folder-defaults.ts';

const key = z.string().regex(/^[a-z0-9-]{1,80}$/);
const words = z.string().trim().min(1).max(100);
const stageSchema = z.object({
  forEach: z
    .strictObject({
      max: z.number().int().min(1).max(16),
      concurrency: z.number().int().min(1).max(16)
    })
    .optional(),
  integrate: z.boolean().optional(),
  revisions: z.number().int().min(0).max(5).optional(),
  dependsOn: z.array(key).max(19).optional(),
  id: key,
  name: words,
  role: z.enum(['pm', 'plan', 'build', 'review', 'verify', 'research', 'custom']),
  targetOverride: z
    .object({
      profileId: z.string().optional(),
      cli: z.enum(['claude', 'codex', 'grok', 'agy', 'acp', 'ollama', 'lmstudio']),
      model: z.string().optional(),
      effort: z.string().optional(),
      mode: z.enum(['auto', 'approve', 'edits', 'ask', 'plan'])
    })
    .optional(),
  agentId: key.optional(),
  agentIds: z.array(key).min(1).max(6).optional(),
  interaction: z.enum(['collaborate', 'autonomous']),
  goal: z.string().trim().min(1).max(3000),
  artifactName: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,60}$/)
    .optional(),
  parallelism: z.enum(['single', 'fan_out']),
  gate: z.enum(['pause', 'auto']),
  workspace: z.object({
    mode: z.enum(['new_worktree', 'shared_worktree', 'attach_pr_or_branch']),
    base: z.enum(['auto', 'main', 'local', 'head', 'branch']).optional(),
    fromStageId: key.optional(),
    targetRef: z.string().max(500).optional()
  }),
  briefTemplate: z.string().max(8000),
  loop: z
    .object({
      on: z.literal('blocking_findings'),
      backToStageId: key,
      maxLoops: z.number().int().min(1).max(10).optional()
    })
    .optional()
});
export const definition = z.object({
  name: words,
  slug: key,
  stages: z.array(stageSchema).min(1).max(20),
  softTokenAlert: z.number().int().positive().optional()
});

export function starters() {
  function stage(
    name: string,
    agent: string,
    role: StageDefinition['role'],
    goal: string
  ): StageDefinition {
    return {
      id: role,
      name,
      agentId: 'builtin-' + agent,
      role,
      goal,
      interaction: 'autonomous',
      parallelism: 'single',
      workspace: { mode: 'shared_worktree' },
      gate: 'auto',
      briefTemplate: ''
    };
  }
  const build = stage(
    'Build',
    'builder',
    'build',
    'Implement the approved scope. Add and run regression tests.'
  );
  const review = stage(
    'Review',
    'reviewer',
    'review',
    'Verify the work. Report every blocker and suggestion separately.'
  );
  const verify = stage(
    'Verify',
    'builder',
    'verify',
    'Check the result and prepare a PR summary for human review. Do not publish.'
  );
  const architect = stage(
    'Plan',
    'architect',
    'plan',
    'Inspect existing code. Agree on a plan and acceptance criteria.'
  );
  const pm = stage(
    'Align',
    'pm',
    'pm',
    'Interview me about the user journey and edge cases. Agree on testable requirements.'
  );
  const sharedReview: StageDefinition = {
    ...review,
    loop: { on: 'blocking_findings', backToStageId: 'build' }
  };
  function flow(name: string, slug: string, stages: StageDefinition[]) {
    stages = structuredClone(stages);
    stages[0].workspace = { mode: 'new_worktree' };
    stages.at(-1)!.gate = 'pause';
    return { id: 'builtin-' + slug, name, slug, stages };
  }
  return [
    flow('Build from an idea', 'product-ship', [
      { ...pm, interaction: 'collaborate', artifactName: 'requirements_spec' },
      { ...build, workspace: { mode: 'new_worktree' } },
      sharedReview,
      verify
    ]),
    flow('Build from a spec', 'ship', [
      { ...architect, interaction: 'collaborate' },
      { ...build, workspace: { mode: 'new_worktree' } },
      sharedReview,
      verify
    ]),
    flow('Dual-Model PR Review', 'pr-review', [
      {
        ...review,
        agentId: undefined,
        agentIds: ['builtin-architect', 'builtin-reviewer'],
        parallelism: 'fan_out'
      },
      {
        ...verify,
        agentId: 'builtin-reviewer',
        name: 'Synthesize',
        goal: 'Summarize both reviews and separate blockers.'
      }
    ]),
    {
      id: 'builtin-parallel-fix',
      slug: 'parallel-fix',
      name: 'Run a team in parallel',
      stages: [
        {
          ...pm,
          name: 'Write the brief',
          dependsOn: [],
          workspace: { mode: 'new_worktree' as const },
          goal: 'Write one concise brief with the reproduction and acceptance criteria. Include it in your handoff summary. Do not change files.'
        },
        {
          ...architect,
          name: 'Design the regression test',
          dependsOn: ['pm'],
          workspace: { mode: 'new_worktree' as const },
          goal: 'Design a precise regression test from the brief. Include the complete test steps, expected results and edge cases in your handoff summary. Do not change files.'
        },
        {
          ...build,
          name: 'Implement the fix',
          dependsOn: ['pm'],
          workspace: { mode: 'new_worktree' as const },
          goal: 'Implement the smallest fix that satisfies the brief. Report the changes and any checks in your handoff summary.'
        },
        {
          ...review,
          name: 'Review the fix',
          dependsOn: ['plan', 'build'],
          workspace: { mode: 'shared_worktree' as const, fromStageId: 'build' },
          goal: 'Inspect the actual changes in the builder’s worktree against the proposed regression test. Return one review with evidence, any blockers and what remains untested. Use report_handoff.'
        }
      ]
    },
    {
      id: 'builtin-feature-team',
      slug: 'feature-team',
      name: 'Build and integrate features',
      stages: [
        {
          ...pm,
          name: 'Define features',
          dependsOn: [],
          workspace: { mode: 'new_worktree' },
          gate: 'pause',
          goal: 'Investigate the requested ticket or brief. Summarize the acceptance criteria. Return one self-contained item per independent feature, with clear file ownership. Ask for missing information. Do not edit files.'
        },
        {
          ...build,
          name: 'Build each feature',
          dependsOn: ['pm'],
          forEach: { max: 12, concurrency: 3 },
          workspace: { mode: 'new_worktree' },
          goal: 'Implement only the assigned feature. Check its acceptance criteria and report the changed files.'
        },
        {
          ...architect,
          name: 'Integrate changes',
          dependsOn: ['build'],
          integrate: true,
          workspace: { mode: 'new_worktree' },
          goal: 'Reconcile the combined changes, resolve conflicts and check how the features work together. Summarize the evidence and untested areas.'
        },
        {
          ...review,
          name: 'Review the implementation',
          dependsOn: ['plan'],
          workspace: { mode: 'shared_worktree', fromStageId: 'plan' },
          revisions: 2,
          goal: 'Review the combined implementation against the original acceptance criteria. Identify each fixable blocker by its responsible build step ID. Return a single final review.'
        }
      ] satisfies StageDefinition[]
    },
    flow('Bug Hunt & Fix', 'bugfix', [
      { ...architect, goal: 'Diagnose the bug and identify a reproduction.' },
      build,
      review
    ])
  ];
}

export async function library(db: Db, folder?: string) {
  const saved = await db.query<{
    id: string;
    name: string;
    slug: string;
    stages: StageDefinition[];
    softTokenAlert: number;
    folderId: string | null;
  }>(
    `select id,name,slug,stages,folder_id as "folderId",soft_token_alert::float8 as "softTokenAlert" from workflows
      where scope='global' or folder_id=$1 order by updated_at desc, name`,
    [folder ?? null]
  );
  return [
    ...starters().map((s) => {
      const existing = saved.rows.find((row) => row.id === s.id);
      if (!existing) return s;
      // First use persists starters. Keep personal names and steps intact.
      const original =
        s.slug === 'product-ship'
          ? 'Product to Ship'
          : s.slug === 'ship'
            ? 'Ship Feature'
            : undefined;
      return existing.name === original ? { ...existing, name: s.name } : existing;
    }),
    ...saved.rows.filter((f) => !f.id.startsWith('builtin-'))
  ];
}

export function compile(
  stages: StageDefinition[],
  agents: AgentDefinition[],
  notes: Record<string, string> = {}
): Step[] {
  const problem = pathProblem(stages);
  if (problem) error(400, problem);
  const seen = new Set<string>();
  const artifacts = new Set<string>();
  return stages.map((s) => {
    const ids =
      s.agentIds ??
      (s.agentId ? [s.agentId] : s.targetOverride?.profileId ? ['inline-' + s.id] : []);
    if (
      !ids.length ||
      new Set(ids).size !== ids.length ||
      seen.has(s.id) ||
      (ids.length > 1 &&
        (!['review', 'build'].includes(s.role) || s.interaction === 'collaborate')) ||
      (s.loop && !seen.has(s.loop.backToStageId)) ||
      (s.workspace.fromStageId && !seen.has(s.workspace.fromStageId))
    )
      error(400);
    if (s.interaction === 'collaborate') {
      const name = s.artifactName ?? s.id;
      if (artifacts.has(name)) error(400);
      artifacts.add(name);
    }
    seen.add(s.id);
    return {
      ...s,
      workers: ids.map((id) => {
        const agent = agents.find((a) => a.id === id);
        if (!agent && (s.agentId || s.agentIds)) error(409, 'Choose an available agent.');
        const inline = s.targetOverride;
        if (inline?.profileId && inline.cli && inline.mode) {
          if (
            !agents.some(
              (a) => a.target.profileId === inline.profileId && a.target.cli === inline.cli
            ) &&
            !id.startsWith('inline-')
          )
            error(409);
          return {
            id,
            target: {
              ...inline,
              cli: inline.cli,
              mode: inline.mode === 'plan' ? ('plan' as const) : ('ask' as const)
            },
            instructions: ''
          };
        }
        if (!agent?.target.profileId) error(409, 'Choose an available agent.');
        const mode =
          s.integrate || s.role === 'build' || s.role === 'verify'
            ? ('ask' as const)
            : ('plan' as const);
        return {
          id,
          target: { ...agent.target, mode },
          instructions: agentInstructions(agent, notes[id]),
          ...(id.startsWith('standin-') && {
            standIn: { id, name: agent.name, icon: agent.icon, specialty: agent.summary }
          })
        };
      })
    };
  });
}

export function sourceFor(title: string, id: string, task?: string): RunSourceRef {
  if (task) return { kind: 'uuli_task', label: title.slice(0, 80), id: task };
  const issue =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)(?:[/?#\s]|$)/i.exec(title);
  if (issue)
    return {
      kind: issue[2] === 'pull' ? 'github_pr' : 'github_issue',
      label: '#' + issue[3],
      id: issue[1] + '#' + issue[3],
      url: 'https://github.com/' + issue[1] + '/' + issue[2] + '/' + issue[3]
    };
  const linear = /^(?:https:\/\/linear\.app\/[\w-]+\/issue\/)?([A-Z][A-Z0-9]*-\d+)\b/i.exec(title);
  if (linear) return { kind: 'linear', label: linear[1], id: linear[1] };
  return { kind: 'manual', label: title.slice(0, 80), id };
}

export function launchRevision(
  stages: StageDefinition[],
  agents: AgentDefinition[],
  notes: Record<string, string> = {}
) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        stages,
        agents
          .map((a) => [
            a.id,
            a.target,
            a.instructions,
            a.personality,
            notes[a.id],
            a.name,
            a.role,
            a.summary,
            a.slug
          ])
          .sort(([a], [b]) => String(a).localeCompare(String(b)))
      ])
    )
    .digest('hex');
}
// A preset supplies suggestions to the parent, never extra authority. Re-check
// the folder grant, profile bindings, and signed local base at admission.
export async function presetScope(
  raw: RunEnvelope,
  folder: string,
  project: string,
  baseBranch: string,
  providers: RunEnvelope['approvedProviders'],
  access: AccessChoice
) {
  const { defaults, id, path } = await resolvedFolder((await memory()).db, folder);
  if (defaults.project !== project) error(409);
  const root = addable(project, access);
  if (!root.ok || root.kind !== 'code') error(409, 'Choose a Git project for this team.');
  const dev = defaults.developer;
  const auto = !!(
    defaults.isolated &&
    dev?.scope === 'folder' &&
    dev.identity &&
    developerIdentityMatches(dev.identity, id, root.path)
  );
  try {
    const envelope = reviewEnvelope(
      raw,
      { ...raw, version: 1, project: { path: project, baseBranch } },
      providers,
      auto
    );
    envelope.project!.path = root.path;
    return { envelope, folders: path };
  } catch {
    error(409, 'Review the project, team access and AI profiles again.');
  }
}

export const approvedProfiles = (profiles: ChatProfile[]) =>
  profiles
    .filter((p) => !p.limited && !p.textLimit && !p.chatOnly && !p.signInId)
    .map((p) => ({ profileId: p.id, cli: p.cli }));

export async function checkBases(project: string, bases: (string | undefined)[]) {
  const selected = bases.filter(Boolean);
  if (!selected.length) return;
  const choices = await branchChoices(project);
  if (selected.some((base) => !choices.some((b) => b.ref + '@' + b.sha === base)))
    error(409, 'Choose the starting branch again. Its history changed.');
}

export function playbook(name: string, steps: Step[], parallel = false) {
  return JSON.stringify({
    name,
    assignment: parallel
      ? 'Start the independent assignments in parallel.'
      : 'Use this playbook to organize the work. Honor checkpoints and adapt to results.',
    assignments: steps.map((s) => ({
      id: s.id,
      name: s.name,
      role: s.role,
      goal: s.goal,
      brief: s.briefTemplate,
      agents: s.workers.map((w) => ({ id: w.id, mode: w.target.mode })),
      after: s.dependsOn,
      filesFrom: s.workspace.fromStageId,
      integrate: s.integrate,
      interaction: s.interaction,
      checkpoint: s.gate === 'pause',
      repeat: s.loop,
      parallelism: s.parallelism
    }))
  });
}

const launch = z.object({
  envelope: envelopeSchema,
  controls: z
    .array(
      z.object({
        id: key,
        gate: z.enum(['pause', 'auto']),
        interaction: z.enum(['collaborate', 'autonomous']),
        mode: z.enum(['ask', 'plan', 'auto', 'approve', 'edits'])
      })
    )
    .max(20)
    .optional(),
  revision: z.string().optional(),
  workflowId: key,
  folder: key,
  project: z.string().min(1),
  items: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(3000),
        start: z.number().int().min(0),
        selection: selection.optional(),
        task: z.string().max(120).optional(),
        agentId: key.optional(),
        base: z.string().min(1).max(500).optional()
      })
    )
    .min(1)
    .max(16),
  agents: z.array(z.object({ id: key, profile: z.string() })),
  branch: z.string().max(500).optional()
});

const handoff = z.object({
  envelope: envelopeSchema,
  parent: key,
  folder: key,
  project: z.string().min(1),
  revision: z.string(),
  title: z.string().trim().min(1).max(3000),
  tasks: z
    .array(
      z.object({
        agentId: key,
        goal: z.string().trim().min(1).max(3000),
        mode: z.enum(['ask', 'plan', 'edits', 'approve', 'auto']).optional()
      })
    )
    .min(1)
    .max(20)
});

// Keep launch choices out of saved workflows. The server picks the workspace and final pause.
export async function launchHandoff(
  input: unknown,
  agents: AgentDefinition[],
  available: string[] | ChatProfile[]
) {
  const profiles = available.map((p) => (typeof p === 'string' ? p : p.id));
  const checked = handoff.safeParse(input);
  if (!checked.success) error(400);
  const { parent, folder, project, revision, title, tasks } = checked.data;
  if (
    tasks.some(
      (t) =>
        !agents.some(
          (a) => a.id === t.agentId && a.target.profileId && profiles.includes(a.target.profileId)
        )
    )
  )
    error(409);
  const stages = handoffStages(tasks, agents);
  return launchBatch(
    {
      folder,
      project,
      revision,
      workflowId: 'chat-plan',
      envelope: checked.data.envelope,
      controls: stages.map(({ id, gate, interaction, role }, i) => ({
        id,
        gate,
        interaction,
        mode: tasks[i].mode ?? (role === 'build' || role === 'verify' ? 'ask' : 'plan')
      })),
      items: [{ title, start: 0 }],
      agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId ?? '' }))
    },
    agents,
    { parent, stages, profiles },
    available.length && typeof available[0] !== 'string' ? (available as ChatProfile[]) : undefined
  );
}

export async function launchBatch(
  input: unknown,
  agents: AgentDefinition[],
  plan?: { parent: string; stages: StageDefinition[]; profiles: string[] },
  profiles?: ChatProfile[]
) {
  if (!available('team-git'))
    error(409, 'This computer supports Plan teams without project changes.');
  const parsed = launch.safeParse(input);
  if (!parsed.success) error(400);
  const { folder, workflowId, items, project, branch } = parsed.data;
  const mem = await memory();
  const db = mem.db;
  const access = await mem.getSetting<AccessChoice>('access');
  const flow = plan
    ? { id: workflowId, name: 'Hand off the plan', slug: 'chat-plan', stages: plan.stages }
    : (await library(db, folder)).find((w) => w.id === workflowId);
  if (
    !flow ||
    !access?.agent ||
    !access.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false ||
    (await resolvedFolder(db, folder)).defaults.project !== project
  )
    error(409);
  const notes = (await folderDefaults(folder)).agentNotes;
  if (
    parsed.data.revision !== undefined &&
    launchRevision(plan ? [] : flow.stages, agents, notes) !== parsed.data.revision
  )
    error(409);
  const controls = parsed.data.controls;
  if (
    controls &&
    (controls.length !== flow.stages.length || controls.some((c, i) => c.id !== flow.stages[i].id))
  )
    error(409);
  const reviewedStages = flow.stages.map((s, i) =>
    controls ? { ...s, gate: controls[i].gate, interaction: controls[i].interaction } : s
  );
  const steps = compile(reviewedStages, agents, notes);
  if (steps.some((s) => s.workers.some((w) => !w.target.profileId))) error(409);
  for (const stage of steps)
    for (const worker of stage.workers)
      if (
        !parsed.data.agents.some((a) => a.id === worker.id && a.profile === worker.target.profileId)
      )
        error(409);
  if (
    hasToken(
      JSON.stringify(
        steps.map((s) => [s.goal, s.briefTemplate, s.workers.map((w) => w.instructions)])
      )
    ) ||
    items.some((i) => !steps[i.start] || (steps[0].dependsOn && i.start !== 0) || hasToken(i.title))
  )
    error(400);
  const pins = new Map<(typeof items)[number], import('./sources.ts').Pin>();
  for (const item of items) {
    const selected = item.selection;
    if (selected) {
      if (item.task !== undefined) error(400);
      const pin = await reviewedTicket(
        { folder, project, kind: selected.kind },
        item.title,
        selected
      ).catch(() => error(409));
      if (pin) {
        if (flow.slug !== 'pr-review' || item.base) error(400);
        pins.set(item, pin);
      }
    }
    if (flow.slug === 'pr-review' && !pins.has(item) && !branch)
      error(400, 'Choose a pull request or local branch.');
  }
  const providers = profiles
    ? approvedProfiles(profiles)
    : agents.flatMap(({ target: t }) =>
        t.profileId && (!plan || plan.profiles.includes(t.profileId))
          ? [{ cli: t.cli, profileId: t.profileId }]
          : []
      );
  const { envelope, folders } = await presetScope(
    parsed.data.envelope,
    folder,
    project,
    branch || 'HEAD',
    providers,
    access
  );
  await checkBases(project, [branch, ...items.map((i) => i.base)]);
  for (const pin of pins.values())
    await preparePull(folder, project, pin).catch(() =>
      error(409, 'Select the pull request again. Its reviewed commit is unavailable.')
    );
  const { seedPreset, startPreset } = await import('./tools.ts');
  const batch = randomUUID();
  const launches: string[] = [];
  await db.transaction(async (tx) => {
    if (workflowId.startsWith('builtin-'))
      await tx.query(
        "insert into workflows(id,name,slug,scope,builtin,stages) values($1,$2,$3,'global',true,$4) on conflict(id) do nothing",
        [flow.id, flow.name, flow.slug, JSON.stringify(flow.stages)]
      );
    for (const item of items) {
      const { title, start, task, agentId, base } = item;
      const pin = pins.get(item);
      const parent = plan?.parent ?? randomUUID(),
        id = randomUUID();
      const snapshot = structuredClone(steps);
      if (agentId) {
        const original = flow.stages[start];
        if (original.agentIds || original.targetOverride) error(400);
        const replacement = compile(
          reviewedStages.map((s, i) => (i === start ? { ...s, agentId } : s)),
          agents,
          notes
        )[start];
        const worker = replacement.workers[0];
        if (
          hasToken(worker.instructions) ||
          !parsed.data.agents.some(
            (a) => a.id === worker.id && a.profile === worker.target.profileId
          )
        )
          error(409);
        snapshot[start] = replacement;
      }
      const active = snapshot.slice(start);
      for (const [i, step] of active.entries()) {
        step.project = envelope.project!.path;
        if (pin) step.pull = pin;
        for (const worker of step.workers) {
          if (!allows(envelope, worker.target)) error(409);
          const preferred = controls?.[start + i].mode ?? worker.target.mode;
          const max = ceiling(envelope);
          worker.target.mode =
            max === 'plan' || preferred === 'plan'
              ? 'plan'
              : max === 'auto' && preferred === 'auto'
                ? 'auto'
                : 'ask';
        }
      }
      const selected: RunEnvelope = {
        ...envelope,
        project: {
          path: envelope.project!.path,
          baseBranch: pin?.sha ?? base ?? envelope.project!.baseBranch
        }
      };
      if (plan) {
        const chats = await tx.query<TitledChat>(
          'select id,title,created_at,title_private from chats where id=$1 and folder_id=$2 and archived_at is null for update',
          [plan.parent, folder]
        );
        if (!chats.rows.length || (await markedPrivate(chats.rows, tx)).size) error(409);
      } else {
        await tx.query('insert into chats(id,title,folder_id) values($1,$2,$3)', [
          parent,
          title.slice(0, 80),
          folder
        ]);
        const lead = active[0].workers[0].target;
        await tx.query('insert into settings(key,value) values($1,$2)', [
          chatChoiceKey(parent),
          JSON.stringify({
            profile: lead.profileId,
            override: { model: lead.model ?? '', effort: lead.effort ?? '' }
          })
        ]);
      }
      await seedPreset(tx, {
        id,
        batch,
        parent,
        folder,
        title,
        steps: active,
        envelope: selected,
        permissions: envelopePermissions(parent, folders, selected),
        playbook: playbook(flow.name + ' · ' + title, active),
        workflowId: plan ? undefined : workflowId,
        sourceRef: { ...sourceFor(title, id, task), sha: pin?.sha }
      });
      launches.push(id);
    }
  });
  for (const id of launches) void startPreset(id);
  return batch;
}
