import type { AgentChoice } from '@uuli/contract';
import { idOf } from '../chat-models.ts';
import { developerFolder } from '../folder-defaults.ts';
import { sessionOf, switchDeveloperProfile } from './session.ts';

// Recheck folder-wide access when a queued profile becomes active. Requests
// already in progress keep their original tool and permission bindings.
export async function activateProfile(chat: string, agent: AgentChoice) {
  const session = sessionOf(chat);
  const profile = idOf(agent);
  if (!session || session.preset?.mode !== 'auto' || session.preset.profile === profile) return;
  const target = await developerFolder(chat, profile, session.worktree?.source ?? session.folder);
  if (
    target?.saved?.scope === 'folder' &&
    session.preset.native &&
    session.preset.native.developer === target.saved.identity
  ) {
    switchDeveloperProfile(session, profile, target.saved);
  }
}

// Resolve the saved scope before building history, including the first turn
// after Auto prepared a checkout. Never inherit a session-only approval.
export async function developerChat(
  chat: string,
  agent: AgentChoice,
  mode?: import('../../chats/models.ts').ChatMode
) {
  const session = sessionOf(chat);
  const profile = idOf(agent);
  if (mode === 'plan' || mode === 'ask') {
    if (!session || session.preset || (!session.worktree && !session.directDeveloper)) return;
    const target = await developerFolder(chat, profile, session.worktree?.source ?? session.folder);
    if (target?.saved?.scope === 'folder' && target.direct === !!session.directDeveloper)
      return target;
    return;
  }
  if (
    !session ||
    session.preset?.mode !== 'auto' ||
    session.preset.profile !== profile ||
    !session.preset.commands ||
    !session.preset.edits ||
    session.preset.native === false
  )
    return;
  const target = await developerFolder(chat, profile, session.worktree?.source ?? session.folder);
  if (
    !target?.saved ||
    (session.preset.native && session.preset.native.developer !== target.saved.identity)
  )
    return;
  return target;
}
