import { roster } from '../workflows/store.ts';
import { folderDefaults, resolvedFolder } from '../folder-defaults.ts';
import { catalog } from '../chat-models.ts';
import { supportsAuto } from '../../chats/models.ts';
import type { AgentDefinition, AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { available } from '@uuli/platform';
import type { ChatChoice } from '../../chats/models.ts';
import { type ChatBatch } from '../../permits/types.ts';
import { addProfile, workerSpec } from '../workflows/spec.ts';
import { AI_NAME } from '../../chats/progress.ts';
import { sameProfile } from '../chat-context.ts';
import { chatTarget, chatChoiceKey, idOf } from '../chat-models.ts';
import { aimedAtAi } from '../their-words.ts';
import { markedPrivate } from '../chat-privacy.ts';
import { type Chat } from '../chats.ts';
import { developerFolder, projectKey, connectorKey } from '../folder-defaults.ts';
import { hasToken } from '../gate/stand-ins.ts';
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
  // A linked project must not prevent an otherwise eligible research team.
  if (requestedProject && !available('team-git')) return;
  const project = path && available('team-git') ? addable(path, access) : undefined;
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

export async function availableAgents(folder?: string, parentProfile?: string) {
  const available = await catalog().catch(() => ({ profiles: [], primary: '' }));
  const profiles = available.profiles
    .filter((p) => !p.signInId && !p.chatOnly)
    .sort((a, b) => Number(b.id === available.primary) - Number(a.id === available.primary));
  const agents = await roster(
    (await memory()).db,
    folder,
    profiles.map((p) => ({ cli: p.cli, profileId: p.id, mode: 'plan' }))
  );
  const parent = profiles.find((p) => p.id === parentProfile && !p.limited);
  // Preserve the saved role when its login breaks. Only a new assignment can use
  // the parent's exact profile, with the same access review as any other worker.
  // A removed, chat-only or text-restricted profile is never a fallback candidate.
  const connected = agents.flatMap((a): AgentDefinition[] => {
    const match = available.profiles.find(
      (p) => p.id === a.target.profileId && p.cli === a.target.cli
    );
    if (!match || match.chatOnly) return [];
    if (!match.signInId) return [a];
    if (!parent || match.limited) return [];
    return [{ ...a, target: { cli: parent.cli, profileId: parent.id, mode: 'plan' } }];
  });
  const defaults = folder ? await folderDefaults(folder) : undefined;
  const teamLogins = defaults?.teamLogins;
  const preferred = profiles.find(
    (p) => p.id === defaults?.choice?.profile && !p.limited && !p.textLimit
  );
  const workerDefaults = Object.fromEntries(
    profiles.flatMap((p) => {
      const choice =
        (teamLogins?.[p.cli] === p.id ? defaults?.teamModels?.[p.cli] : undefined) ??
        (p === preferred ? defaults?.choice?.override : undefined);
      return choice ? [[p.id, choice] as const] : [];
    })
  );
  return { profiles, agents: connected, parent, teamLogins, workerDefaults, preferred };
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
  const target = await chatTarget(chat).catch(() => undefined);
  const { agents } = await availableAgents(
    rows[0].folder_id ?? undefined,
    target && idOf(target.agent)
  );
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
  return roster + (refs.length ? '\nReferenced in this message: ' + JSON.stringify(refs) : '');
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
      order by t.stage_attempt desc limit 1`,
    [chat, parent, 'handoff:' + parent]
  );
  return rows[0]?.brief;
}

export type Proposal = {
  references?: import('../chat-files.ts').ChatFile[];
  additions?: import('../workflows/store-types.ts').Step[];
  runId?: string;
  change?: {
    ids: string[];
    mode?: import('../workflows/envelope.ts').Mode;
    message?: string;
    messages?: Record<string, string>;
  };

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
  const { shareableCheckout } = await import('../workflows/results.ts');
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
          'Troubleshoot a local preview that could not start for the finished web app in this exact working copy. Do not edit files, install packages or deploy. Check dev_server status first. Identify the actual app, working directory and entry page. Use dev_server start with deliverPath set to the page path, the exact foreground command and no port. The server must bind to 127.0.0.1 and use PORT or {port}. Verify the correct UI. Do not guess a script or reuse an old URL. If blocked, explain the next action. Never show the HTML file alone.'
      }
    ]
  };
  const { proposePreview } = await import('../workflows/tools.ts');
  return proposePreview(line, {
    parent,
    where,
    agents,
    batch,
    shared: { task, folder: tree.folder, branch: tree.branch }
  });
}

export async function prepareLaunch(
  line: string,
  proposal: Proposal,
  choice: NonNullable<ChatBatch['choice']>
) {
  const { prepareTeam } = await import('../workflows/tools.ts');
  return prepareTeam(line, proposal, choice);
}
