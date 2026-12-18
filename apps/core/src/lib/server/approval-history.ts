import { randomUUID } from 'node:crypto';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { PermitAsk } from '../permits/types.ts';
import type { permissionChoices } from '../chats/permissions.ts';
import { currentTarget } from './chat-context.ts';
import { idOf, chatChoiceKey, chatTarget } from './chat-models.ts';

type Category =
  | 'chat-mode'
  | 'mac-command'
  | 'skill-command'
  | 'skills'
  | 'navigation'
  | 'web-page'
  | 'downloads'
  | 'computer-use'
  | 'connected-tool'
  | 'launch'
  | 'upload'
  | 'child-chats'
  | 'connectors'
  | 'keychain'
  | 'work-session'
  | 'commands'
  | 'file-saving'
  | 'commit'
  | 'read-folder'
  | 'write-folder'
  | 'file-change'
  | 'install'
  | 'trash-worktree'
  | 'delete-worktree'
  | `setting:${keyof typeof permissionChoices}`;
type Scope = 'once' | 'chat' | 'always' | 'session' | 'request';
type Decision = 'allowed' | 'declined' | 'expired' | 'cancelled' | 'revoked';

// Keep this interface closed. Never pass a request body or a card field into the database.
export async function logApproval(
  chat: string | null,
  category: Category,
  decision: Decision,
  scope: Scope = 'once',
  agent?: AgentChoice
) {
  try {
    const mem = await memory();
    const primary = agent ?? (await mem.getSetting<AccessChoice>('access'))?.agent;
    const choice =
      !agent && chat ? await mem.getSetting<{ profile: string }>(chatChoiceKey(chat)) : null;
    const profile = choice?.profile ?? (primary ? idOf(primary) : null);
    const selected =
      chat && choice && primary && choice.profile !== idOf(primary)
        ? (await chatTarget(chat).catch(() => undefined))?.agent
        : primary;
    const provider = selected && idOf(selected) === profile ? selected.cli : null;
    await mem.db.query(
      `insert into approval_history (id,chat_id,provider,profile_id,category,decision,scope)
    values ($1,(select id from chats where id=$2),$3,$4,$5,$6,$7)`,
      [randomUUID(), chat, provider, profile, category, decision, scope]
    );
    return true;
  } catch {
    console.error('Uuli could not save an approval decision.');
    return false;
  }
}

function categoryOf(view: PermitAsk): Category {
  if (view.setup) return view.setup.setting;
  if (view.upload) return 'upload';
  if (view.launch) return 'launch';
  if (view.chats) return 'child-chats';
  const local = view.local;
  if (!local) return 'connected-tool';
  if (local.commit) return 'commit';
  if (local.macCommand) return 'mac-command';
  if (local.command) return 'skill-command';
  if (local.skills) return 'skills';
  if (local.navigation) return 'navigation';
  if (local.pages) return 'web-page';
  if (local.downloads) return 'downloads';
  return 'computer-use';
}
export function permitAudit(view: PermitAsk) {
  const agent = currentTarget()?.agent;
  const category = categoryOf(view);
  const usualScope: Scope = view.once ? 'once' : view.chat ? 'chat' : 'request';
  return async (decision: Decision, scope?: Scope) => {
    const log = (c: Category, s: Scope) => logApproval(view.chat, c, decision, s, agent);
    const recorded = await log(
      category,
      scope ?? (view.setup ? 'always' : view.local?.downloads ? 'session' : usualScope)
    );
    const batch = view.chats?.choice;
    if (batch?.worktrees && decision === 'allowed') {
      await log('work-session', 'session');
      if (batch.commands) await log('commands', 'session');
      if (batch.autoSave) await log('file-saving', 'session');
    }
    return recorded;
  };
}
