import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { selectionKey, switching } from '../hosts/selection.ts';
import { memory, type Tx } from '@uuli/memory';
import type { ChatChoice, ModeScope } from '../../chats/models.ts';
import { logApproval } from '../approval-history.ts';
import { chatChoiceKey, checkedChoice, idOf } from '../chat-models.ts';
import {
  projectKey,
  treeKey,
  isolateByDefault,
  developerFolder,
  isolationKey,
  connectorKey,
  resolvedFolder,
  workDefault,
  developerIdentityMatches
} from '../folder-defaults.ts';
import { memberCheckoutIntent, previewIntent, previewOnlyRequest } from './preview-intent.ts';
import { installsOn } from './installs.ts';
import { startSession, clearOffers, offersOf, sessionOf, setPreset, forMode } from './session.ts';
import { settledPull } from '../../chats/pull-status.ts';
import {
  beginWork,
  linked,
  preferredBase,
  pristine,
  switchWorktree,
  type Worktree
} from './worktree.ts';
import { addable } from './write-scope.ts';

// The review and the insert use the same resolved defaults. During creation,
// read settings through the transaction that will copy them to the chat.
export async function folderModeScope(
  db: Tx,
  { id, defaults }: Awaited<ReturnType<typeof resolvedFolder>>
): Promise<ModeScope> {
  const { rows } = await db.query<{ access: AccessChoice | null; isolated: boolean | null }>(
    `select (select value from settings where key='access') as access,
            (select value from settings where key=$1) as isolated`,
    [workDefault]
  );
  const { access, isolated } = rows[0];
  const downloads = installsOn(access);
  const project = defaults.project;
  if (!project || !access?.liveReads || !access.liveWrites || access.privateMode)
    return { downloads };
  const root = addable(project, access);
  if (!root.ok || root.shown !== project) return { downloads };
  if ((defaults.isolated ?? isolated) === true)
    return root.kind === 'code' ? { project, downloads } : { downloads };
  if (
    defaults.isolated === false &&
    defaults.developer?.scope === 'folder' &&
    developerIdentityMatches(defaults.developer.identity, id, root.path, undefined, true) &&
    (await import('./mac-command.ts')).macCommandsAvailable()
  )
    return { project, downloads, direct: true };
  return { downloads };
}

export async function modeScope(chat: string): Promise<ModeScope> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  const downloads = installsOn(access);
  if (switching.has(chat) || (await mem.getSetting(selectionKey(chat))))
    return { downloads: false };
  const s = sessionOf(chat);
  if (s) return { session: s.id, folder: s.shown, downloads };
  if (access?.liveReads && access.liveWrites && !access.privateMode) {
    const project = await mem.getSetting<string>(projectKey(chat));
    const root = project && addable(project, access);
    const saved = await mem.getSetting<Worktree>(treeKey(chat));
    if (!(await isolateByDefault(chat))) {
      const target =
        root &&
        root.ok &&
        !saved &&
        root.shown === project &&
        (await developerFolder(chat, '', root.path));
      if (target && target.direct && target.saved) return { project, downloads, direct: true };
      return { downloads };
    }
    if (
      root &&
      root.ok &&
      root.kind === 'code' &&
      root.shown === project &&
      !(saved && linked(saved))
    )
      return { project, downloads };
  }
  return { downloads };
}

// An explicit chat mode wins. Only a folder-wide grant can carry Auto across profiles.
// Never use a profile switch to enable commands in a manual or unrelated checkout.
export async function developerChoice(chat: string, choice: ChatChoice, old?: ChatChoice | null) {
  if (choice.mode || (old?.mode && old.mode !== 'auto')) return;
  const { macCommandsAvailable } = await import('./mac-command.ts');
  if (!macCommandsAvailable()) return;
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || !access.liveWrites || access.privateMode) return;
  if (switching.has(chat) || (await mem.getSetting(selectionKey(chat)))) return;
  const project = await mem.getSetting<string>(projectKey(chat));
  const root = project && addable(project, access);
  if (!root || !root.ok) return;
  const session = sessionOf(chat);
  if (
    session &&
    ((session.worktree?.source ?? session.folder) !== root.path ||
      session.preset?.mode !== 'auto' ||
      session.preset.profile !== old?.profile)
  )
    return;
  const target = await developerFolder(chat, choice.profile, root.path);
  if (
    !target ||
    target.direct === (await isolateByDefault(chat)) ||
    (session && target.direct !== !!session.directDeveloper)
  )
    return;
  const grant = target.saved;
  if (grant?.scope !== 'folder') return;
  const next = await checkedChoice(choice, false, true);
  if (next.mode !== 'auto') return;
  return { choice: { ...next, autoProject: root.shown }, session, grant };
}

// Older chats can adopt a trusted project on the user's click. Never replace an
// explicit mode, different project, manual checkout, or resumable worktree.
export async function folderOffer(chat: string, profile: string) {
  const mem = await memory();
  const old = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
  if (
    !profile ||
    old?.mode ||
    (old && old.profile !== profile) ||
    sessionOf(chat) ||
    offersOf(chat).length ||
    (await mem.getSetting(treeKey(chat)))
  )
    return;
  const { rows } = await mem.db.query<{ folder_id: string | null }>(
    'select folder_id from chats where id=$1 and archived_at is null',
    [chat]
  );
  const folder = rows[0]?.folder_id;
  if (!folder) return;
  const { defaults } = await resolvedFolder(mem.db, folder);
  const isolation = await mem.getSetting<boolean>(isolationKey(chat));
  if (typeof isolation === 'boolean' && isolation !== defaults.isolated) return;
  const project = defaults.project;
  if (!project || defaults.developer?.scope !== 'folder') return;
  const existing = await mem.getSetting<string>(projectKey(chat));
  if (existing && existing !== project) return;
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.agent || access.privateMode || (!old && profile !== idOf(access.agent))) return;
  const root = addable(project, access);
  if (!root.ok) return;
  const target = await developerFolder(chat, profile, root.path);
  if (target?.saved?.scope !== 'folder') return;
  const connectors = await mem.getSetting<boolean>(connectorKey(chat));
  return {
    identity: target.saved.identity,
    isolated: !target.direct,
    project,
    profile,
    connectors: connectors ?? defaults.connectors
  };
}

export async function effectiveSession(chat: string) {
  const pick = await (await memory()).getSetting<ChatChoice>(chatChoiceKey(chat));
  return forMode(sessionOf(chat), pick?.mode, pick?.profile);
}

export async function logPreset(chat: string, choice: ChatChoice, downloads: boolean) {
  await logApproval(chat, 'file-saving', 'allowed', 'session');
  if (choice.mode !== 'edits') await logApproval(chat, 'commands', 'allowed', 'session');
  if (choice.mode === 'auto' && downloads)
    await logApproval(chat, 'downloads', 'allowed', 'session');
}

// Never resume an old checkout or follow an offer to a different project automatically.
export async function startAuto(
  chat: string,
  path: string,
  agent: AgentChoice,
  approved: string | undefined,
  signal: AbortSignal,
  beforeOffer = false,
  setup: boolean | 'links' = true,
  reviewMode?: 'plan' | 'ask',
  downloads = true
) {
  const intended = () => (beforeOffer ? !offersOf(chat).length : offersOf(chat).includes(path));
  if (!approved || signal.aborted || !intended()) return;
  const mem = await memory();
  const scope = await modeScope(chat);
  if (scope.project !== approved) return;
  const access = await mem.getSetting<AccessChoice>('access');
  const choice = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
  const root = addable(approved, access);
  if (
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    !root.ok ||
    root.path !== path ||
    choice?.mode !== (reviewMode ?? 'auto') ||
    (!reviewMode && choice.autoProject !== approved) ||
    choice.profile !== idOf(agent) ||
    signal.aborted ||
    !intended()
  )
    return;
  const connectors = await mem.getSetting<boolean>(connectorKey(chat));
  const target =
    scope.direct || reviewMode ? await developerFolder(chat, choice.profile, path) : undefined;
  if (reviewMode && (target?.saved?.scope !== 'folder' || target.direct !== !!scope.direct)) return;
  if (signal.aborted || !intended() || sessionOf(chat)) return;
  if (scope.direct && (!target?.direct || !target.saved)) return;
  const r =
    scope.direct && target?.saved
      ? startSession(chat, path, access, Date.now(), undefined, connectors !== false, {
          identity: target.saved.identity,
          path: target.path
        })
      : await beginWork(chat, path, await preferredBase(path, access), undefined, setup, signal);
  if (!r.ok) return;
  clearOffers(chat);
  await logApproval(chat, 'work-session', 'allowed', 'session', agent);
  if (
    !reviewMode &&
    !signal.aborted &&
    setPreset(chat, r.session.id, choice.profile, 'auto', downloads && scope.downloads)
  )
    await logPreset(chat, choice, downloads && scope.downloads);
  return r.session;
}

// Only prepare the already approved project. This recognizes a direct request,
// never authorizes a fetch, a server start, a browser launch or an external action.
export function requestsDevelopment(text: string) {
  const intent = previewIntent(text);
  if (intent?.pr || memberCheckoutIntent(text)) return true;
  if (
    text.length > 1500 ||
    /[\n`"“”]|\b(?:never|not|no|without|don't|don’t|won't|can't|stop|avoid|instead|unless|explain|example|hypothetical|why|how|if|would i|should|plan|only|elsewhere)\b/i.test(
      text
    )
  )
    return false;
  const words = text.toLowerCase().trim().replace(/\s+/g, ' ');
  const request = words.replace(
    /^(?:[\w .'-]{1,70}?(?:pushed|opened|created) (?:a )?(?:pr|pull request)\s*#?\d+[.!] +)?(?:(?:can|could|would) you |please |go ahead and ){0,3}/,
    ''
  );
  return (
    /^(?:check ?out|pull|fetch|run|preview|test) (?:the )?(?:pr|pull request)\s*#?\d+\b/.test(
      request
    ) ||
    /^(?:start|launch|spin up|run) (?:a |the |our )?(?:(?:local|development|dev|web) )*(?:tests?|test suite|build|type checks?)\b/.test(
      request
    ) ||
    (/\b(?:pr|pull request)\s*#?\d+\b/.test(words) &&
      /^get (?:that|it|this) (?:pulled|up and running)\b/.test(request))
  );
}

// A question about the old PR or a request to share it belongs on its checkout.
function requestsChanges(text: string) {
  if (
    text.length > 1500 ||
    /[\n`"“”]|\b(?:don't|don’t|not|never|instead|unless|if|explain|plan|same branch|this branch|this worktree|email|calendar|reminder|meeting|summary|pull request|pr #?\d+)\b/i.test(
      text
    )
  )
    return false;
  const request = text
    .trim()
    .toLowerCase()
    .replace(
      /^(?:(?:now|next|please|can you|could you|would you|go ahead and|we need to)[, ]+){0,3}/,
      ''
    );
  return (
    /^(?:fix|implement|refactor|start (?:a )?new (?:task|feature|pr|worktree))\b/.test(request) ||
    (/^(?:add|build|create|change|update|remove|write|make)\b/.test(request) &&
      /\b(?:code|tests?|feature|bug|app|page|button|api|component|file|project|docs|ui|support|endpoint|server|client|cli|build|worktree)\b/.test(
        request
      ))
  );
}

// Developer Mode starts an approved project before the provider selects its tools.
export async function prepareAutoProject(
  chat: string,
  question: string,
  agent: AgentChoice,
  approved: string | undefined,
  signal: AbortSignal,
  reviewMode?: 'plan' | 'ask'
) {
  const current = sessionOf(chat);
  if (signal.aborted || (current && reviewMode) || offersOf(chat).length) return;
  if (previewOnlyRequest(question)) return;
  if (reviewMode) approved = (await modeScope(chat)).project;
  if (!approved) return;
  const access = await (await memory()).getSetting<AccessChoice>('access');
  const root = addable(approved, access);
  if (!root.ok || root.shown !== approved) return;
  const checkout = !!(previewIntent(question)?.pr || memberCheckoutIntent(question)?.pr);
  const mem = await memory();
  const previous = current?.worktree ?? (await mem.getSetting<Worktree>(treeKey(chat)));
  if (!reviewMode && previous && linked(previous)) {
    if (
      previous.source !== root.path ||
      (current && !current.worktree) ||
      (!checkout && !requestsChanges(question) && (current || !requestsDevelopment(question)))
    )
      return;
    const profile = idOf(agent);
    const valid = async () => {
      const choice = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
      const active = sessionOf(chat);
      return (
        choice?.mode === 'auto' &&
        choice.autoProject === approved &&
        choice.profile === profile &&
        (!active || (active.preset?.mode === 'auto' && active.preset.profile === profile)) &&
        (await mem.getSetting(projectKey(chat))) === approved &&
        (await isolateByDefault(chat)) &&
        !offersOf(chat).length
      );
    };
    if (!(await valid())) return;
    const watch = await (await import('./pull-watch.ts')).load(chat);
    const completed = watch && settledPull(watch.state) && watch.branch === previous.branch;
    if (!completed && (!checkout || (await pristine(previous)))) return;
    const result = await switchWorktree({
      chat,
      previous,
      expectedSessionId: current?.id ?? null,
      trigger: 'auto',
      setup: !checkout,
      signal,
      valid
    });
    if (!result.ok) return;
    await logApproval(chat, 'work-session', 'allowed', 'session', agent);
    if (result.session.preset?.edits)
      await logApproval(chat, 'file-saving', 'allowed', 'session', agent);
    if (result.session.preset?.commands)
      await logApproval(chat, 'commands', 'allowed', 'session', agent);
    if (result.session.preset?.downloads)
      await logApproval(chat, 'downloads', 'allowed', 'session', agent);
    return { ...result.session, previousBranch: previous.branch };
  }
  if (
    current ||
    (!requestsDevelopment(question) &&
      !(await developerFolder(chat, idOf(agent), root.path))?.saved)
  )
    return;
  return startAuto(
    chat,
    root.path,
    agent,
    approved,
    signal,
    true,
    !reviewMode && !checkout,
    reviewMode
  );
}
