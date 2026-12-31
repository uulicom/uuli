import { decisionText } from '../chats/progress.ts';
import { randomUUID } from 'node:crypto';
import { clock, type AccessChoice, type AgentChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { PermitAsk } from '../permits/types.ts';
import type { permissionChoices } from '../chats/permissions.ts';
import { currentTarget } from './chat-context.ts';
import { faster, type ChatChoice } from '../chats/models.ts';
import { catalog, idOf, chatChoiceKey, chatTarget } from './chat-models.ts';

type Category =
  | `credential:${import('../credentials.ts').Service}`
  | 'folder-settings'
  | 'development-environment'
  | 'dev-server-trusted'
  | 'dev-server-internet'
  | 'chat-mode'
  | 'repository'
  | 'pull-request'
  | `pull-request:${import('../chats/pull-status.ts').PullStep}`
  | NonNullable<NonNullable<PermitAsk['local']>['preview']>
  | `cli:${import('../cli-actions.ts').ActionKind}`
  | 'native-work'
  | 'native-review'
  | 'native-command'
  | 'native-cli'
  | 'cli:verify'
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
  | 'connector-reconnect'
  | 'work-session'
  | 'renew-work-session'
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
type Scope = 'folder' | 'once' | 'chat' | 'always' | 'session' | 'request';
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

// A bulk move can cover hundreds of chats. Resolve the profiles once and keep
// only the permission decisions, never a folder name or project path.
export async function logFolderModes(
  previous: Map<string | null, ChatChoice | null>,
  next?: ChatChoice
) {
  const decisions = [];
  for (const [chat, old] of previous) {
    if (old && faster(old.mode) && (old.profile !== next?.profile || old.mode !== next?.mode))
      decisions.push({ chat, profile: old.profile, decision: 'revoked' });
    if (next && faster(next.mode))
      decisions.push({ chat, profile: next.profile, decision: 'allowed' });
  }
  if (!decisions.length) return;
  try {
    const { profiles } = await catalog();
    const rows = decisions.map((d) => ({
      ...d,
      id: randomUUID(),
      provider: profiles.find((p) => p.id === d.profile)?.cli ?? null
    }));
    await (
      await memory()
    ).db.query(
      `insert into approval_history (id,chat_id,provider,profile_id,category,decision,scope)
       select id,chat,provider,profile,'chat-mode',decision,case when chat is null then 'folder' else 'chat' end
       from jsonb_to_recordset($1::jsonb) as d(id text,chat text,provider text,profile text,decision text)`,
      [JSON.stringify(rows)]
    );
  } catch {
    console.error('Uuli could not save folder mode decisions.');
  }
}

function categoryOf(view: PermitAsk): Category {
  if (view.setup) return view.setup.setting;
  if (view.upload) return 'upload';
  if (view.launch) return 'launch';
  if (view.chats || view.local?.orchestration) return 'child-chats';
  const local = view.local;
  if (!local) return 'connected-tool';
  if (local.credential?.cliSetup?.existing) return 'cli:verify';
  if (local.credential) return ('credential:' + local.credential.service) as Category;
  if (local.preview === 'dev-server' && local.trusted) return 'dev-server-trusted';
  if (local.preview === 'dev-server' && local.internet) return 'dev-server-internet';
  if (local.preview) return local.preview;
  if (local.folderSettings) return 'folder-settings';
  if (local.commit) return 'commit';
  if (local.install) return 'install';
  if (local.setting) return `setting:${local.setting}`;
  if (local.repository) return 'repository';
  if (local.pullRequest) return 'pull-request';
  if (local.nativeCli) return 'native-cli';
  if (local.nativeWork) return 'native-work';
  if (local.nativeCommand) return 'native-command';
  if (local.macCommand) return 'mac-command';
  if (local.command) return 'skill-command';
  if (local.skills) return 'skills';
  if (local.navigation) return 'navigation';
  if (local.pages) return 'web-page';
  if (local.commands) return 'commands';
  if (local.downloads) return 'downloads';
  return 'computer-use';
}
export function permitAudit(view: PermitAsk) {
  const agent = currentTarget()?.agent;
  const category = categoryOf(view);
  const usualScope: Scope =
    view.local?.preview === 'inspect-preview'
      ? 'once'
      : view.local?.setting
        ? 'always'
        : view.once
          ? 'once'
          : view.chat
            ? 'chat'
            : 'request';
  return async (decision: Decision, scope?: Scope) => {
    const log = (c: Category, s: Scope) => logApproval(view.chat, c, decision, s, agent);
    const recorded = await log(
      decision === 'allowed' && view.local?.pullRequest?.selected
        ? `pull-request:${view.local.pullRequest.selected}`
        : category,
      (view.local?.developer?.selected ? 'folder' : undefined) ??
        (view.local?.repeat?.selected ? 'session' : undefined) ??
        view.local?.privatePreview?.selected ??
        view.local?.credential?.scope ??
        scope ??
        (view.setup && view.setup.setting !== 'connector-reconnect'
          ? 'always'
          : view.local?.nativeWork ||
              view.local?.nativeCli ||
              view.local?.commands ||
              view.local?.downloads
            ? 'session'
            : usualScope)
    );
    if (
      recorded &&
      decision === 'allowed' &&
      view.local?.setupPreview?.save &&
      !(await log('folder-settings', 'once'))
    )
      return false;
    if (
      recorded &&
      decision === 'allowed' &&
      view.local?.credential?.verify &&
      category !== 'cli:verify' &&
      !(await log('cli:verify', 'once'))
    )
      return false;
    if (
      recorded &&
      decision === 'allowed' &&
      view.local?.credential?.nativeAccess &&
      !(await log(
        'native-cli',
        view.local.credential.cliSetup?.developerFolder && view.local.credential.scope === 'folder'
          ? 'folder'
          : 'session'
      ))
    )
      return false;
    const batch = view.chats?.choice;
    if (
      batch &&
      (batch.worktrees || (batch.developer && view.chats?.developer === 'isolated')) &&
      decision === 'allowed'
    ) {
      await log('work-session', 'session');
      if (batch.commands) await log('commands', 'session');
      if (batch.autoSave) await log('file-saving', 'session');
    }
    return recorded;
  };
}

// Older launches kept the scope, but no configuration name. Restore only the
// displayed trail, never the saved answer, agent context or permission itself.
export async function restorePreviewDecisions(
  chat: string,
  messages: Pick<import('./chats.ts').ChatMessage, 'role' | 'created_at' | 'trail'>[]
) {
  const missing = messages.flatMap(({ role, created_at, trail }) => {
    if (
      role !== 'uuli' ||
      !trail?.steps?.some((step) => step.text === 'Managing the local preview')
    )
      return [];
    // A saved grant and a manual decision can share a scope. Keep explicit receipts authoritative.
    if (
      trail.decisions
        ?.map(decisionText)
        .some(
          (d) =>
            d.startsWith('You approved “') ||
            d.startsWith('You approved saving “') ||
            d.startsWith('You approved the preview on port ') ||
            d.startsWith('You chose Always allow for ') ||
            d.startsWith('Auto approved the ') ||
            d.startsWith('Preview approval · ')
        )
    )
      return [];
    const end = new Date(created_at).getTime();
    return [{ trail, start: end - trail.ms, end, receipts: [] as string[] }];
  });
  if (!missing.length) return;
  const { rows } = await (
    await memory()
  ).db.query<{ decided_at: string; category: string; scope: string }>(
    `select decided_at, category, scope from approval_history
     where chat_id=$1 and category in ('dev-server','dev-server-internet','dev-server-trusted')
       and decision='allowed' and scope in ('once','session','always') order by decided_at`,
    [chat]
  );
  for (const row of rows) {
    const time = new Date(row.decided_at).getTime();
    const matches = missing.filter(({ start, end }) => time >= start && time <= end);
    if (matches.length !== 1) continue;
    const access =
      row.category === 'dev-server-trusted'
        ? 'Outside the sandbox'
        : row.category === 'dev-server-internet'
          ? 'Internet access'
          : '';
    const scope =
      row.scope === 'always'
        ? 'Always allow'
        : row.scope === 'session'
          ? 'Allow for this session'
          : 'Allow once';
    const at = clock(new Date(time));
    matches[0].receipts.push(['Preview approval', access, scope, at].filter(Boolean).join(' · '));
  }
  for (const { trail, receipts } of missing) {
    if (!receipts.length) continue;
    const lines = (trail.decisions ??= []);
    const browser = lines.findIndex((d) =>
      decisionText(d).startsWith('Auto approved opening the local preview')
    );
    lines.splice(browser < 0 ? lines.length : browser, 0, ...receipts);
  }
}
