import { addStandIn, standInSchema } from '../workflows/stand-in.ts';
import { agentInstructions } from '../../chats/agent-personality.ts';
import { randomUUID } from 'node:crypto';
import { track, roster } from '../workflows/store.ts';
import { reviewWorkerPermissions, type WorkerPermissions } from './worker-grants.ts';
import { folderDefaults, isolateByDefault, resolvedFolder } from '../folder-defaults.ts';
import { catalog, checkedChoice, validChoice } from '../chat-models.ts';
import { supportsAuto } from '../../chats/models.ts';
import type { AgentDefinition, AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { ChatChoice } from '../../chats/models.ts';
import { type ChatBatch } from '../../permits/types.ts';
import { isDeepStrictEqual } from 'node:util';
import { saveProposal, waiting } from '../workflows/proposals.ts';
import { addProfile, resolveWorker, workerSpec, type RequestedWorker } from '../workflows/spec.ts';
import { chainStages } from '../../chats/handoff-plan.ts';
import { pathProblem } from '../../chats/workflow-paths.ts';
import type { Proposed } from '../workflows/chain-schema.ts';
import { AI_NAME } from '../../chats/progress.ts';
import { sameProfile } from '../chat-context.ts';
import { chatTarget, chatChoiceKey, idOf } from '../chat-models.ts';
import { aimedAtAi } from '../their-words.ts';
import { markedPrivate } from '../chat-privacy.ts';
import { createChat, type Chat } from '../chats.ts';
import { developerFolder, projectKey, isolationKey, connectorKey } from '../folder-defaults.ts';
import { hasToken } from '../gate/stand-ins.ts';
import { said, waitingFor } from './lines.ts';
import { sessionOf } from './session.ts';
import type { LiveTurn } from './turn.ts';
import { preferredBase, worktreeMissing } from './worktree.ts';
import { addable } from './write-scope.ts';

// Resolve the destination here. The model can supply only text, never a profile, path or grant.
export async function destination(
  parent: string,
  line: string,
  turn?: LiveTurn,
  requestedProject?: string
) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || access.privateMode || access.aiReadsText === false) return;
  // A large source conversation can have hundreds of review cards. Recheck only
  // the source row and request identity as each approved worker starts.
  const source = (
    await mem.db.query<Chat>(
      "select c.* from chats c join chat_messages m on m.chat_id=c.id where c.id=$1 and m.id=$2 and m.role='you' and c.archived_at is null",
      [parent, line]
    )
  ).rows[0];
  if (!source) return;
  const target = await chatTarget(parent);
  if (!target) return;
  if (turn?.guest) {
    // A different provider can propose work. The saved parent profile still owns dispatch.
    if (idOf(target.agent) !== turn.guest.parentProfile || source.context?.startsWith('handoff:'))
      return;
    await turn.guest.check();
  } else if (turn && !sameProfile(turn.agent, target.agent)) return;
  const choice = (await mem.getSetting<ChatChoice>(chatChoiceKey(parent))) ?? {
    profile: idOf(target.agent)
  };
  const hidden = (await markedPrivate([source])).has(parent);
  if (turn?.guest && hidden) return;
  const session = sessionOf(parent);
  const folderProject = source.folder_id
    ? (await resolvedFolder(mem.db, source.folder_id)).defaults.project
    : undefined;
  const path =
    session?.worktree?.source ??
    session?.folder ??
    requestedProject ??
    (await mem.getSetting<string>(projectKey(parent))) ??
    folderProject;
  const project = path ? addable(path, access) : undefined;
  if (project && !project.ok) return;
  const base =
    project?.kind === 'code' && access.liveWrites && access.liveReads && !worktreeMissing()
      ? await preferredBase(project.path, access)
      : undefined;
  const connectors = session?.connectors ?? (await mem.getSetting<boolean>(connectorKey(parent)));
  const developer =
    project && access.liveReads && access.liveWrites
      ? await developerFolder(parent, idOf(target.agent), project.path)
      : undefined;
  return {
    developer:
      developer?.saved?.scope === 'folder'
        ? {
            identity: developer.saved.identity,
            isolated: developer.defaults.isolated !== false
          }
        : undefined,
    context: source.context,
    connectors,
    folder: source.folder_id ?? undefined,
    folderProject,
    hidden,
    target: { ...target, mode: undefined, autoProject: undefined },
    choice: { profile: choice.profile, override: choice.override },
    project,
    base
  };
}
type Destination = NonNullable<Awaited<ReturnType<typeof destination>>>;

async function startOne(
  parent: string,
  where: Destination,
  task: ChatBatch['tasks'][number],
  choice: NonNullable<ChatBatch['choice']>,
  signal: AbortSignal,
  batch: string,
  specialist?: AgentDefinition,
  gate?: 'pause' | 'auto',
  shared?: import('../workflows/store.ts').Handoff['shared'],
  permissions?: WorkerPermissions
) {
  const mem = await memory();
  const child = await createChat(
    {
      folder: where.folder,
      context: 'handoff:' + parent,
      title: where.hidden ? 'Private chat' : task.title
    },
    false
  );
  const id = child.id;
  // Only a reviewed developer brief can start with the folder's saved access.
  // Never copy the parent session's permissions, overrides or checkout.
  async function note(text: string, reviewed = false) {
    await mem.db.query(
      "insert into chat_messages (id,chat_id,role,text,others_read) values ($1,$2,'uuli',$3,$4)",
      [randomUUID(), id, text, !reviewed]
    );
  }
  try {
    if (where.hidden)
      await mem.db.query('update chats set title_private=true,title=$2 where id=$1', [
        id,
        task.title
      ]);
    const pick = specialist?.target;
    const developer = choice.developer && where.developer;
    const project = where.project;
    if (
      developer &&
      (!project ||
        (await developerFolder(id, pick?.profileId ?? where.choice.profile, project.path))?.saved
          ?.identity !== developer.identity)
    )
      throw Error();
    const mode = developer && project ? { mode: 'ask' as const } : {};
    const requested = pick?.mode ?? 'ask';
    if (pick && !['ask', 'plan'].includes(requested) && !developer) throw Error();
    const selected = pick
      ? await checkedChoice(
          {
            profile: pick.profileId,
            override: { model: pick.model ?? '', effort: pick.effort ?? '' },
            mode: supportsAuto(pick.cli) || pick.cli === 'acp' ? requested : undefined
          },
          'worker'
        )
      : { ...where.choice, ...mode };
    if (pick && selected.mode === 'auto' && project)
      Object.assign(selected, { autoProject: project.shown });
    await mem.setSetting(chatChoiceKey(id), selected);
    const resolved = pick ? await chatTarget(id) : { ...where.target, ...mode };
    if (!resolved || (pick && pick.cli !== resolved.agent.cli)) throw Error();
    if (where.connectors === false) await mem.setSetting(connectorKey(id), false);
    if (where.project) {
      await mem.setSetting(projectKey(id), where.project.shown);
      if (developer || where.project.kind === 'code')
        await mem.setSetting(isolationKey(id), developer ? developer.isolated : true);
    } else await mem.db.query('delete from settings where key=$1', [projectKey(id)]);
    if (signal.aborted) throw Error();
    await note('Handoff from the source chat\n\n' + task.title + '\n\n' + task.brief, !!developer);
    const { scheduleHandoff } = await import('../workflows/runtime.ts');
    return await scheduleHandoff((taskId) =>
      track(
        mem.db,
        {
          parent,
          permissions,
          handoff: {
            choice: selected,
            shared,
            preview: task.preview && (!!(developer && developer.isolated) || choice.worktrees),
            parentProfile: where.choice.profile,
            path: project?.path,
            folderProject: where.folderProject,
            developer: developer || undefined,
            base: choice.worktrees ? where.base : undefined,

            connectors: where.connectors
          },
          child: id,
          batch,
          folder: where.folder,
          project: where.project?.shown,
          title: task.title,
          brief: task.brief,
          isolated: choice.worktrees || !!(developer && developer.isolated),
          gate,
          agentId: specialist?.id,
          target: {
            profileId: selected.profile,
            cli: resolved.agent.cli,
            model: resolved.model,
            effort: resolved.effort,
            mode: selected.mode ?? 'ask'
          }
        },
        taskId
      )
    );
  } catch {
    await note('The chat could not start. Check the project and AI settings before retrying.');
    return false;
  }
}

async function availableAgents(folder?: string) {
  const available = await catalog().catch(() => ({ profiles: [], primary: '' }));
  const profiles = available.profiles
    .filter((p) => !p.signInId && !p.chatOnly)
    .sort((a, b) => Number(b.id === available.primary) - Number(a.id === available.primary));
  const agents = await roster(
    (await memory()).db,
    folder,
    profiles.map((p) => ({ cli: p.cli, profileId: p.id, mode: 'plan' }))
  );
  return {
    profiles,
    agents: agents.filter((a) =>
      profiles.some((p) => p.id === a.target.profileId && p.cli === a.target.cli)
    )
  };
}

// Never expose profile names, instructions or other folders to a planning agent.
export async function handoffRoster(chat: string, question = '') {
  const { rows } = await (
    await memory()
  ).db.query<{ folder_id: string | null }>(
    'select folder_id from chats where id=$1 and archived_at is null',
    [chat]
  );
  if (!rows.length) return;
  const { agents } = await availableAgents(rows[0].folder_id ?? undefined);
  const { recipients } = await import('../../chats/mentions.ts');
  const safe = agents.filter((a) => !aimedAtAi(a.name));
  const refs = Array.from(new Set(recipients(question, safe).map((t) => t.agent))).map(
    ({ id, name, slug, role }) => ({ id, name, slug, role })
  );
  const roster = safe
    .map((a) => {
      const specialty =
        a.role === 'custom' &&
        a.summary &&
        a.summary !== a.instructions &&
        a.summary.length <= 100 &&
        !aimedAtAi(a.summary) &&
        !hasToken(a.summary) &&
        /^[\p{L}\p{M} .’'-]+$/u.test(a.summary)
          ? a.summary
          : a.role;
      return a.name.replace(/\s+/g, ' ') + ' (' + a.id + ', ' + specialty + ')';
    })
    .join(', ');
  const flows = await availablePlans(rows[0].folder_id ?? undefined);
  const list = flows
    .filter((f) => !aimedAtAi(f.name) && !hasToken(f.name))
    .slice(0, 40)
    .map((f) => ({ name: f.name, workflowSlug: f.slug }));
  return (
    roster +
    (refs.length ? '\nReferenced in this message: ' + JSON.stringify(refs) : '') +
    (list.length ? '\nAvailable path workflows: ' + JSON.stringify(list) : '')
  );
}
async function availablePlans(folder?: string) {
  const { library } = await import('../workflows/library.ts');
  return (await library((await memory()).db, folder)).filter(
    (f) =>
      f.stages[0]?.dependsOn &&
      f.stages.every(
        (s) =>
          s.agentId &&
          !s.targetOverride &&
          !s.briefTemplate &&
          s.workspace.mode !== 'attach_pr_or_branch'
      )
  );
}

// A dispatch freezes the reviewed assignment. Later profile or folder edits must
// not silently replace it. Keep it inside the full-text chat gate on follow-ups.
export async function handoffBrief(chat: string, parent: string) {
  const { rows } = await (
    await memory()
  ).db.query<{ brief: string }>(
    `
    select t.brief from workflow_tasks t join workflow_runs r on r.id=t.run_id
    join chats c on c.id=t.child_chat_id
    where t.child_chat_id=$1 and r.parent_chat_id=$2 and c.context=$3
      and c.folder_id is not distinct from r.folder_id and c.archived_at is null
      and t.agent_id is not null
      and (t.stage_id in ('parallel','handoff') or t.stage_id like 'chain-%') order by t.stage_attempt desc limit 1`,
    [chat, parent, 'handoff:' + parent]
  );
  return rows[0]?.brief;
}

type RequestTask = Omit<ChatBatch['tasks'][number], 'chain'> &
  RequestedWorker & { chain?: Proposed[]; workflowSlug?: string };
export type Proposal = {
  parent: string;
  where: Destination;
  batch: ChatBatch;
  agents: AgentDefinition[];
  notes?: Record<string, string>;
  shared?: import('../workflows/store.ts').Handoff['shared'];
};

export async function proposeAppPreview(parent: string, line: string, task: string) {
  const where = await destination(parent, line);
  if (!where || where.hidden || !where.project || !where.folder) return 'unavailable';
  if (!where.developer?.isolated) return 'developer';
  const { agent, model, effort } = where.target;
  if (!supportsAuto(agent.cli)) return 'profile';
  const { shareableCheckout } = await import('../workflows/handoff.ts');
  const tree = await shareableCheckout(parent, task, where.project.path);
  if (!tree || hasToken(tree.branch)) return 'unavailable';
  const agents: AgentDefinition[] = [];
  const agentId = addProfile(agents, {
    profileId: where.choice.profile,
    cli: agent.cli,
    model,
    effort,
    mode: 'approve'
  });
  const provider = AI_NAME[agent.cli];
  const spec = workerSpec(agentId, agents[0].target);
  const batch: ChatBatch = {
    folder: where.folder,
    project: where.project.shown,
    requiresCopy: true,
    developer: 'isolated',
    provider,
    providerSpec: spec,
    specialists: [
      {
        id: agentId,
        label: provider,
        provider,
        profile: true,
        spec,
        preferred: 'approve',
        instructions: ''
      }
    ],
    tasks: [
      {
        title: 'Troubleshoot app preview',
        agentId,
        preview: true,
        sourceTask: task,
        sharedBranch: tree.branch,
        brief:
          'Troubleshoot a local preview that could not start for the finished web app in this exact working copy. Do not edit files, install packages or deploy. Check dev_server status first. Use dev_server start for the local foreground server, with the project’s own dev command if available. Verify readiness and report the local URL. If blocked, explain the next action. Never show the HTML file alone.'
      }
    ]
  };
  if (
    !(await validWorkers(
      { where, agents, batch },
      { selected: [0], worktrees: false, commands: false, autoSave: false }
    ))
  )
    return 'profile';
  await saveProposal(line, {
    parent,
    where,
    agents,
    batch,
    shared: { task, folder: tree.folder, branch: tree.branch }
  });
  return 'waiting';
}

export async function startChats(
  turn: LiveTurn,
  requested: RequestTask[],
  projectName?: string,
  proposedPermissions?: ChatBatch['proposedPermissions'],
  resultsOnly = false
) {
  const parent = turn.chat;
  const line = turn.list?.line;
  if (!turn.canStartChats || !parent || !line || turn.closed || turn.signal.aborted)
    return said('Separate chats are unavailable in this turn.');
  if (
    new Set(requested.map((t) => t.title.toLowerCase())).size !== requested.length ||
    requested.some((t) => hasToken(t.title + t.brief) || /[\r\n]/.test(t.title))
  )
    return said('Use distinct titles and omit sensitive or withheld details from each handoff.');
  if (requested.some((t) => t.workflowSlug)) {
    const folder = (await destination(parent, line, turn))?.folder;
    const flows = await availablePlans(folder);
    const resolved: RequestTask[] = [];
    for (const { workflowSlug, ...t } of requested) {
      if (!workflowSlug) {
        resolved.push(t);
        continue;
      }
      const matching = flows.filter((f) => f.slug === workflowSlug);
      if (t.chain || matching.length !== 1)
        return said('Choose one available workflow by its exact slug, without a chain.');
      const stages = matching[0].stages;
      const position = (id: string) => stages.findIndex((s) => s.id === id) + 1;
      resolved.push({
        ...t,
        chain: stages.map((s) => ({
          agentId: s.agentId,
          role: s.role,
          goal: s.goal,
          gate: s.gate,
          path: {
            name: s.name,
            after: s.dependsOn!.map(position),
            filesFrom: s.workspace.fromStageId ? position(s.workspace.fromStageId) : undefined,
            forEach: s.forEach,
            integrate: s.integrate,
            revisions: s.revisions
          }
        }))
      });
    }
    requested = resolved;
  }
  const ordered = requested.some((t) => t.chain);
  const preview = requested.some((t) => t.preview);
  if (
    resultsOnly &&
    (requested.length !== 1 ||
      projectName ||
      proposedPermissions ||
      preview ||
      !requested[0]?.chain?.length ||
      requested[0].chain.some(
        (s) =>
          !s.path ||
          s.path.filesFrom ||
          s.path.integrate ||
          s.path.revisions ||
          s.workspace === 'shared_worktree' ||
          s.role === 'build' ||
          (s.mode && s.mode !== 'plan')
      ))
  )
    return said('Use one read-only path plan without builds, permissions or worktrees.');
  const building =
    (ordered && !resultsOnly) ||
    !!(
      projectName ||
      preview ||
      proposedPermissions?.autoSave ||
      proposedPermissions?.commands ||
      proposedPermissions?.commandPrefixes?.length
    );
  const refuse = (reason: string) => ({ ...said(reason), refused: true as const });
  if (building) {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    if (access?.privateMode)
      return refuse('Private Mode is on. Wait until it ends before starting a build.');
    if (!access?.liveReads || !access.liveWrites || access.aiReadsText === false)
      return refuse(
        'Allow file access, edits and full text for this AI in Settings to start a build.'
      );
  }
  const where = await destination(parent, line, turn);
  if (!where || turn.signal.aborted)
    return said('Check the current chat, AI and project before starting chats.');
  if (resultsOnly && where.hidden) return refuse('Review the plan from a shared chat.');
  if (building) {
    if (where.hidden && (ordered || !where.project))
      return refuse('Start a new shared chat to set up this project. This chat stays private.');
    if (preview && where.developer && !where.developer.isolated)
      return refuse(
        'A managed preview needs a working copy. Choose isolated worktrees in the folder settings.'
      );
    // Only a separately reviewed Developer Mode grant permits a direct build.
    // Ordered handoffs and managed previews still require a working copy.
    const direct = where.developer && !where.developer.isolated && !ordered && !preview;
    if (!direct && where.project && where.project.kind !== 'code')
      return refuse(
        'This folder can’t make an isolated copy. Choose a Git project or create a new project in a new chat.'
      );
    if (!direct && (worktreeMissing() || (where.project && !where.base)))
      return refuse(
        'This computer can’t start a working copy. Check Git and work session support before trying again.'
      );
  }
  const { profiles, agents } = await availableAgents(where.folder);
  let tasks: ChatBatch['tasks'] = [];
  for (const { chain, agentId, provider, model, reasoning, mode, ...task } of requested) {
    if (chain && (agentId || provider || model || reasoning || mode))
      return {
        ...said(
          'Specify each worker inside the chain. Remove the worker fields from the parent task.'
        ),
        refused: true as const
      };
    if (chain) {
      const stages: NonNullable<ChatBatch['tasks'][number]['chain']> = [];
      for (const stage of chain) {
        let requested = stage;
        if (stage.specialist) {
          if (stage.agentId || stage.provider || stage.model || stage.reasoning)
            return refuse(
              'A temporary specialist uses this chat’s AI. Omit agentId, provider, model and reasoning.'
            );
          const profile = profiles.find(
            (p) => p.id === where.choice.profile && !p.limited && p.cli === where.target.agent.cli
          );
          const { model, effort } = where.target;
          if (
            !profile ||
            effort === 'persistent' ||
            !validChoice(profile, { model: model ?? '', effort: effort ?? '' })
          )
            return refuse('Choose an available worker profile in this chat first.');
          const specialist = standInSchema.safeParse(stage.specialist);
          if (!specialist.success)
            return refuse('Check the proposed specialist’s name, responsibilities and guardrails.');
          const id = addStandIn(
            agents,
            specialist.data,
            {
              profileId: profile.id,
              cli: profile.cli,
              model,
              effort,
              mode: 'plan'
            },
            stage.role ?? 'custom'
          );
          if (!id)
            return refuse('That name is taken. Use the saved agent ID or choose another name.');
          requested = { ...stage, agentId: id };
        }
        const worker = resolveWorker(requested, profiles, agents, !!where.developer?.isolated);
        if (!worker.agentId)
          return {
            ...said(worker.problem ?? 'Choose a worker for every stage.'),
            refused: true as const
          };
        const { role, goal, workspace, gate } = stage;
        const path = stage.path;
        if (path && hasToken(path.name ?? ''))
          return refuse('Remove withheld details from step names.');
        // Snapshot the saved mode for the launch review. The planner cannot grant
        // elevated access. The selected card mode is revalidated at dispatch.
        const target =
          (path && stage.agentId) || stage.specialist
            ? agents.find((a) => a.id === worker.agentId)?.target
            : undefined;
        const savedMode =
          target && supportsAuto(target.cli) && where.developer?.isolated ? target.mode : undefined;
        const defaultMode =
          path?.integrate && (!savedMode || savedMode === 'plan') ? 'ask' : savedMode;
        stages.push({
          agentId: worker.agentId,
          role: role ?? (path?.revisions ? 'review' : undefined),
          goal,
          workspace: path ? (path.filesFrom ? 'shared_worktree' : 'new_worktree') : workspace,
          gate,
          mode: resultsOnly
            ? 'plan'
            : (stage.mode ?? defaultMode ?? (stage.specialist ? 'plan' : undefined)),
          ...(path && { path })
        });
      }
      if (stages.some((s) => s.path)) {
        const issue = pathProblem(
          chainStages(
            stages.map((s) => ({
              ...s,
              mode: s.mode ?? 'ask',
              role: s.role ?? 'custom',
              gate: s.gate ?? 'auto',
              workspace: s.workspace ?? 'new_worktree'
            })),
            (id) => id
          )
        );
        if (issue) return refuse(issue);
      }
      tasks.push({ ...task, chain: stages });
    } else {
      const worker = resolveWorker(
        { agentId, provider, model, reasoning, mode },
        profiles,
        agents,
        !!where.developer
      );
      if (worker.problem) return { ...said(worker.problem), refused: true as const };
      tasks.push(
        worker.agentId ? { ...task, agentId: worker.agentId, ...(mode && { mode }) } : task
      );
    }
  }
  if (tasks.some((t) => t.chain && (t.preview || t.sourceTask)))
    return said(
      'Use one specialist task without a chain to continue a checkout or start a preview.'
    );
  let shared: import('../workflows/store.ts').Handoff['shared'];
  if (tasks.some((t) => t.sourceTask)) {
    const task = tasks[0].sourceTask;
    if (tasks.length !== 1 || !task || !where.developer?.isolated || !where.project || where.hidden)
      return said('Continuing a checkout needs one task in an isolated Developer Mode project.');
    const { shareableCheckout } = await import('../workflows/handoff.ts');
    const tree = await shareableCheckout(parent, task, where.project.path);
    if (!tree || hasToken(tree.branch))
      return said(
        'That task has no available completed checkout here. Check handoff_status before proposing work.'
      );
    shared = { task, folder: tree.folder, branch: tree.branch };
    tasks = [{ ...tasks[0], sharedBranch: tree.branch }];
  }
  let needsProject = false;
  if (tasks.some((t) => t.chain)) {
    const sameFolder =
      where.folder && where.folderProject && where.project?.shown === where.folderProject;
    if (!resultsOnly && !sameFolder) {
      const { registeredProject } = await import('../projects.ts');
      needsProject =
        !where.project ||
        where.project.kind !== 'code' ||
        !(await registeredProject(where.project.shown));
    }
    if (
      !resultsOnly &&
      !needsProject &&
      (where.project?.kind !== 'code' || (!where.base && !where.developer?.isolated))
    )
      return said(
        'Check that file writes and isolated Git worktrees are available for this project.'
      );
    if (
      tasks.some(
        (t) =>
          t.chain &&
          (t.agentId ||
            !t.chain.length ||
            t.chain[0].workspace === 'shared_worktree' ||
            t.chain.some((s) => hasToken(s.goal) || !agents.some((a) => a.id === s.agentId)))
      )
    )
      return said('Start each chain in a new worktree and omit withheld details.');
  }
  const notes = where.folder ? (await folderDefaults(where.folder)).agentNotes : undefined;
  for (const profile of profiles) {
    for (const model of [{ id: '', efforts: [] as string[] }, ...profile.models]) {
      for (const effort of ['', ...model.efforts.filter((x) => x !== 'persistent')]) {
        addProfile(agents, {
          profileId: profile.id,
          cli: profile.cli,
          model: model.id,
          effort,
          mode: 'plan'
        });
      }
    }
  }
  tasks = tasks.map((t) => ({
    ...t,
    brief: t.goal ? 'Goal: ' + t.goal + '\n\n' + t.brief : t.brief
  }));
  if (tasks.some((t) => hasToken(t.brief)))
    return said('Omit sensitive or withheld details from the goal.');
  const proposer =
    turn.guest?.id ?? (where.context?.startsWith('agent:') ? where.context.slice(6) : undefined);
  // Keep plain chat work available on the phone. A build that needs a copy must never
  // downgrade to a chat-only launch when a client cannot review the destination.
  const canOffer =
    !resultsOnly && !where.project && !where.hidden && !where.developer && !needsProject;
  const requiresCopy = building && !ordered;
  if (canOffer && requiresCopy) needsProject = true;
  const offerProject = canOffer && !needsProject;
  // A solo task can use the current chat profile without a named agent.
  // Give Auto a reviewed profile ID instead of guessing from the provider label.
  const defaultWorker =
    where.developer &&
    !resultsOnly &&
    supportsAuto(where.target.agent.cli) &&
    tasks.some((t) => !t.agentId && !t.chain) &&
    profiles.some(
      (p) =>
        p.id === where.choice.profile &&
        !p.limited &&
        validChoice(p, { model: where.target.model ?? '', effort: where.target.effort ?? '' })
    )
      ? addProfile(agents, {
          profileId: where.choice.profile,
          cli: where.target.agent.cli,
          model: where.target.model,
          effort: where.target.effort,
          mode: 'ask'
        })
      : undefined;
  const batch: ChatBatch = {
    defaultWorker,
    proposedPermissions,
    requestedBy: proposedPermissions && agents.find((a) => a.id === proposer)?.name,
    ...(needsProject && { needsProject: true }),
    ...(offerProject && { offerProject }),
    ...(requiresCopy && { requiresCopy }),
    ...(where.base &&
      !where.developer &&
      !building && { preferCopy: await isolateByDefault(parent, 'review') }),
    ...((needsProject || offerProject) && {
      sourceLine: line,
      projectName:
        projectName && !hasToken(projectName) && !aimedAtAi(projectName) ? projectName : undefined
    }),
    folder: where.folder,
    specialists: agents.flatMap((a) => {
      const profile = profiles.find((p) => p.id === a.target.profileId && p.cli === a.target.cli);
      return profile
        ? [
            {
              id: a.id,
              role: a.role,
              icon: a.id.startsWith('inline-') ? undefined : a.icon,
              ...(a.id.startsWith('standin-') && { specialty: a.summary }),
              spec: workerSpec(a.id, a.target),
              provider: AI_NAME[profile.cli],
              ...(profile.cli === 'acp' && { managedOnly: true }),
              preferred:
                profile.cli === 'acp'
                  ? a.target.mode === 'plan'
                    ? 'plan'
                    : 'ask'
                  : supportsAuto(profile.cli)
                    ? a.target.mode
                    : undefined,
              label: [
                a.name,
                !a.id.startsWith('inline-') && AI_NAME[profile.cli],
                profile.label,
                a.target.model,
                a.target.effort
              ]
                .filter(Boolean)
                .join(' · '),
              profile: a.id.startsWith('inline-'),
              instructions: a.id.startsWith('standin-')
                ? a.instructions
                : a.id.startsWith('inline-')
                  ? ''
                  : [a.name + ' (' + a.role + ')', agentInstructions(a, notes?.[a.id])]
                      .filter(Boolean)
                      .join('\n')
            }
          ]
        : [];
    }),
    tasks,
    provider: AI_NAME[where.target.agent.cli],
    providerSpec: {
      provider: where.target.agent.cli,
      model: where.target.model,
      reasoning: where.target.effort,
      mode: 'ask'
    },
    ...(resultsOnly && { resultsOnly }),
    project: resultsOnly ? undefined : where.project?.shown,
    developer:
      !resultsOnly && where.developer
        ? where.developer.isolated
          ? 'isolated'
          : 'direct'
        : undefined,
    base: resultsOnly
      ? undefined
      : where.base &&
        { main: 'local origin/main', local: 'local main', head: 'the current commit' }[where.base]
  };
  // At most one batch per turn, even when a driver retries the tool or issues concurrent calls.
  if (!turn.canStartChats || turn.closed || turn.signal.aborted)
    return said('This turn cannot request more handoffs.');
  turn.canStartChats = false;
  turn.handoffProposal = await saveProposal(line, { parent, where, batch, agents, notes, shared });
  return waitingFor(
    needsProject
      ? 'The proposed steps are saved. The user can review the project and start work on the card. Wait for the user.'
      : waiting
  );
}

// Recheck profiles and user-edited briefs before creating a project, then again at dispatch.
export async function validWorkers(
  { where, agents, batch }: Pick<Proposal, 'where' | 'agents' | 'batch'>,
  choice: NonNullable<ChatBatch['choice']>
) {
  const tasks = batch.tasks;
  const available = await availableAgents(where.folder);
  const ids = new Set<string>();
  for (const i of choice.selected) {
    const task = tasks[i];
    if (hasToken(choice.briefs?.[i] ?? task.brief)) return false;
    if (task.chain) {
      for (const step of choice.chains![i]) ids.add(step.agentId);
    } else {
      const key = choice.specialists?.[i] ?? task.agentId;
      if (key) ids.add(key);
      const override = choice.overrides?.[i];
      if (override) ids.add(override);
    }
  }
  for (const id of ids) {
    const agent = agents.find((a) => a.id === id);
    if (
      !agent ||
      (id.startsWith('standin-')
        ? agent.target.profileId !== where.choice.profile ||
          agent.target.cli !== where.target.agent.cli
        : !id.startsWith('inline-') && !available.agents.some((a) => a.id === id))
    )
      return false;
    const t = agent.target;
    const profile = available.profiles.find(
      (p) => p.id === t.profileId && p.cli === t.cli && !p.limited
    );
    if (!profile || !validChoice(profile, { model: t.model ?? '', effort: t.effort ?? '' }))
      return false;
  }
  return true;
}

export async function prepareLaunch(
  line: string,
  { parent, where, batch, agents, notes, shared }: Proposal,
  choice: NonNullable<ChatBatch['choice']>
) {
  if (batch.needsProject) return;
  const folders = where.folder
    ? (await resolvedFolder((await memory()).db, where.folder)).path
    : [];
  const isolated = choice.worktrees || (choice.developer && batch.developer === 'isolated');
  const permissions = isolated
    ? reviewWorkerPermissions(parent, folders, choice, !!batch.proposedPermissions)
    : undefined;
  const tasks = batch.tasks;
  const currentDestination = async () => {
    const current = await destination(parent, line);
    return !!current && isDeepStrictEqual(JSON.parse(JSON.stringify(current)), where);
  };
  if (!(await currentDestination())) return;
  if (shared) {
    if (!choice.developer || !where.project) return;
    const { shareableCheckout } = await import('../workflows/handoff.ts');
    const tree = await shareableCheckout(parent, shared.task, where.project.path);
    if (!tree || tree.folder !== shared.folder || tree.branch !== shared.branch) return;
  }
  if (!(await validWorkers({ where, agents, batch }, choice))) return;
  return async (): Promise<'failed' | 'started' | 'partial'> => {
    const signal = new AbortController().signal;
    const batchId = randomUUID();
    let accepted = 0;
    const indices = choice.selected.filter((i) => tasks[i].chain);
    if (indices.length) {
      const items = indices.map((i) => ({
        title: tasks[i].title,
        brief: choice.briefs?.[i] ?? tasks[i].brief,
        chain: choice.chains![i]
      }));
      if (
        (!batch.resultsOnly && where.project?.kind !== 'code') ||
        !(await currentDestination()) ||
        items.some((item) => hasToken(item.brief))
      )
        return 'failed' as const;
      const { launchChains } = await import('../workflows/chains.ts');
      await launchChains(
        parent,
        where.folder,
        batch.resultsOnly ? undefined : where.project!.shown,
        batchId,
        items,
        agents,
        notes,
        signal,
        !batch.resultsOnly && (!where.folder || where.project!.shown !== where.folderProject),
        permissions,
        choice.coordinate,
        choice.autonomy
      );
      accepted += indices.length;
    }
    // Serialise only setup (Git shares repository metadata). Accepted turns run concurrently.
    for (const i of choice.selected) {
      if (tasks[i].chain) continue;
      if (!(await currentDestination().catch(() => false))) break;
      const key = choice.specialists?.[i] ?? tasks[i].agentId;
      const saved = agents.find((a) => a.id === key);
      const override = choice.overrides?.[i];
      const target = override ? agents.find((a) => a.id === override)?.target : saved?.target;
      if (
        override &&
        (!target || !override.startsWith('inline-') || !saved || saved.id.startsWith('inline-'))
      )
        break;
      const specialist =
        saved && target
          ? {
              ...saved,
              target: {
                ...target,
                mode: choice.modes?.[i] ?? (saved.target.mode === 'plan' ? 'plan' : 'ask')
              }
            }
          : undefined;
      const instructions = batch.specialists?.find((a) => a.id === key)?.instructions;
      if (key && (!specialist || instructions === undefined)) break;
      const brief = [instructions, choice.briefs?.[i] ?? tasks[i].brief]
        .filter(Boolean)
        .join('\n\n');
      if (hasToken(brief)) break;
      const reviewed = { title: tasks[i].title, brief, preview: tasks[i].preview };
      const status = await startOne(
        parent,
        where,
        reviewed,
        choice,
        signal,
        batchId,
        specialist,
        choice.gates?.[i] ?? tasks[i].gate,
        shared,
        permissions
      ).catch(() => false);
      if (status) accepted++;
    }
    const outcome = !accepted
      ? 'failed'
      : accepted === choice.selected.length
        ? 'started'
        : 'partial';
    return outcome;
  };
}
