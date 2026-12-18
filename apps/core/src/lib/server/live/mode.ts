import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { ChatChoice, ModeScope } from '../../chats/models.ts';
import { logApproval } from '../approval-history.ts';
import { chatChoiceKey, idOf } from '../chat-models.ts';
import { projectKey, treeKey, isolateByDefault } from '../folder-defaults.ts';
import { installsOn } from './installs.ts';
import { clearOffers, offersOf, sessionOf, setPreset, forMode } from './session.ts';
import { beginWork, linked, preferredBase, type Worktree } from './worktree.ts';
import { addable } from './write-scope.ts';

export async function modeScope(chat: string): Promise<ModeScope> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  const downloads = installsOn(access);
  const s = sessionOf(chat);
  if (s) return { session: s.id, folder: s.shown, downloads };
  if (
    access?.liveReads &&
    access.liveWrites &&
    !access.privateMode &&
    (await isolateByDefault(chat))
  ) {
    const project = await mem.getSetting<string>(projectKey(chat));
    const root = project && addable(project, access);
    const saved = await mem.getSetting<Worktree>(treeKey(chat));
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
  signal: AbortSignal
) {
  if (!approved || signal.aborted || !offersOf(chat).includes(path)) return;
  const mem = await memory();
  const scope = await modeScope(chat);
  if (scope.project !== approved) return;
  const access = await mem.getSetting<AccessChoice>('access');
  const choice = await mem.getSetting<ChatChoice>(chatChoiceKey(chat));
  const root = addable(approved, access);
  if (
    !access ||
    !root.ok ||
    root.path !== path ||
    choice?.mode !== 'auto' ||
    choice.autoProject !== approved ||
    choice.profile !== idOf(agent) ||
    signal.aborted ||
    !offersOf(chat).includes(path)
  )
    return;
  const r = await beginWork(chat, path, preferredBase(path, access));
  if (!r.ok) return;
  clearOffers(chat);
  await logApproval(chat, 'work-session', 'allowed', 'session', agent);
  if (!signal.aborted && setPreset(chat, r.session.id, choice.profile, 'auto', scope.downloads))
    await logPreset(chat, choice, scope.downloads);
  return r.session;
}
