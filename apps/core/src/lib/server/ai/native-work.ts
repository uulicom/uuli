import { needsManagedCheckout } from '../live/preview-intent.ts';
import { supportsAuto, type NativeProvider } from '../../chats/models.ts';
import { AI_NAME } from '../../chats/progress.ts';
import { createHash, randomUUID } from 'node:crypto';
import { checkoutIdentity, matchesCheckoutIdentity } from '../live/checkout-identity.ts';
export { checkoutIdentity } from '../live/checkout-identity.ts';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { cliOverrides, validExecutable, type Credential } from '../../credentials.ts';
import { context, credentials } from '../credentials.ts';
import { chatAccess } from '../chat-context.ts';
import { developerIdentityMatches, developerFolder, saveDefaults } from '../folder-defaults.ts';
import { idOf } from '../chat-models.ts';
import { logApproval } from '../approval-history.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { executablePin, projectToolPin } from '../live/cli-trust.ts';
import { macCommandsAvailable } from '../live/mac-command.ts';
import {
  addNativeConnection,
  sessionOf,
  setNativeWork,
  rememberDeveloperSession,
  type Session
} from '../live/session.ts';
import type { LiveTurn } from '../live/turn.ts';
import { askLocal, openPermitCall, closePermitCall, fieldsOf } from './permits.ts';
import { nativeApproval, blockers, type NativeBlock } from './native-approval.ts';
import { othersEntered, chatScope } from '../live/taint.ts';
import { beginDeveloperStatus } from './developer-status.ts';
import { record } from '../diagnostics.ts';
import { AGY_NATIVE_NOTICE, alternateAgyProfile } from './agy-home.ts';

export interface NativeWork {
  trusted?: boolean;
  reviewMode?: 'plan' | 'ask';
  approvedClis?: string[];
  linkFiles?: (signal: AbortSignal) => Promise<(() => void) | undefined>;
  developerFolder?: { id: string; identity: string };
  progress?: (id: string, detail: import('./native-progress.ts').NativeDetail) => void;
  folder: string;
  provider: NativeProvider;
  current: () => boolean;
  autoCommands?: () => boolean;
  githubDirectory?: string;
  githubUnavailable?: boolean;
  threadScope?: string;
  durableScope?: string;
  workflowScope?: string;
  thread?: import('./developer-thread.ts').DeveloperThread;
  status?: ReturnType<typeof beginDeveloperStatus>;
  connection: (file: string, row: Credential, pin: string) => boolean;
  addConnection: (file: string, row: Credential, pin: string) => boolean;
  review: (decision: 'allowed' | 'declined' | 'expired' | 'cancelled') => Promise<void>;
  command: (
    command: string,
    cwd: string,
    reason: string,
    signal: AbortSignal,
    action?: string,
    blocked?: (reason: NativeBlock) => void
  ) => Promise<boolean>;
  unavailable?: (message: string) => void;
  cargoTarget?: string;
}

export function eligible(s: Session | null, profile: string, id: string, folder: string) {
  return !!(
    s &&
    s.id === id &&
    s.folder === folder &&
    s.preset?.mode === 'auto' &&
    s.preset.profile === profile &&
    s.preset.edits &&
    s.preset.commands
  );
}

// Bind the review to the exact credential metadata and installed file. No secret values.
export function binding(file: string, row: Credential, pin: string) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        file,
        row.id,
        row.target,
        row.variables,
        row.accountHash,
        row.projectToolPin,
        row.folder,
        row.chat,
        row.chatPath,
        pin
      ])
    )
    .digest('hex');
}
async function savedOverrides(session: Session) {
  const ctx = await context(session.chat);
  if (!ctx) return;
  return cliOverrides(
    await credentials(),
    ctx.path.map((f) => f.id),
    session.chat
  );
}

function connections(session: Session, overrides: ReturnType<typeof cliOverrides>) {
  const result: { label: string; key: string; name: string }[] = [];
  for (const [file, rows] of overrides) {
    const row = rows[0];
    if (rows.length !== 1 || !row?.keychain || !row.variables?.length || !validExecutable(file))
      continue;
    const local =
      !!row.projectToolPin ||
      file.startsWith((session.worktree?.source ?? session.folder) + '/') ||
      file.includes('/node_modules/');
    const pin = local
      ? projectToolPin(file, session.worktree?.source ?? session.folder)
      : executablePin(file, session.folder);
    if (!pin || (local && row.projectToolPin !== pin)) continue;
    result.push({
      name: file.split('/').at(-1)!,
      label: file + ' · ' + row.label + ' (' + row.variables.join(', ') + ')',
      key: binding(file, row, pin)
    });
  }
  return result;
}

export async function offerNativeWork(
  turn: LiveTurn,
  signal: AbortSignal,
  notice: (text: string) => void
): Promise<NativeWork | undefined> {
  const reviewMode = turn.mode === 'ask' || turn.mode === 'plan' ? turn.mode : undefined;
  const session = reviewMode && turn.chat ? sessionOf(turn.chat) : turn.write?.session,
    provider = turn.agent.cli;
  if (
    !macCommandsAvailable() ||
    !session ||
    session.chat !== turn.chat ||
    (!reviewMode && turn.mode !== 'auto') ||
    !supportsAuto(provider) ||
    (!reviewMode && !turn.write?.macCommand) ||
    session.preset?.native === false
  )
    return;
  const { chat, folder, id } = session,
    profile = idOf(turn.agent);
  const root = checkoutIdentity(folder);
  const name = AI_NAME[provider];
  const unchanged = (snapshot = sessionOf(chat)) =>
    !!root &&
    !turn.closed &&
    !signal.aborted &&
    !turn.signal.aborted &&
    snapshot?.connectors === session.connectors &&
    (reviewMode
      ? !!snapshot &&
        snapshot.id === id &&
        snapshot.folder === folder &&
        // A review process keeps its original flags until the next turn.
        (!snapshot.preset ||
          (snapshot.preset.profile === profile && snapshot.preset.native === undefined))
      : eligible(snapshot, profile, id, folder)) &&
    checkoutIdentity(folder) === root;
  if (!unchanged()) {
    record('chat.developer', { provider, reason: 'session' });
    notice(
      'Native session access changed. Check the active profile, checkout and command permissions in Session details.'
    );
    return;
  }
  const allowed = async () => {
    const access = chatAccess(await (await memory()).getSetting<AccessChoice>('access'));
    return (
      access?.liveReads &&
      access.liveWrites &&
      !access.privateMode &&
      (await fullTextAllowed(access, turn.agent)) &&
      unchanged()
    );
  };
  if (!(await allowed())) {
    record('chat.developer', { provider, reason: 'access' });
    notice(
      'Check file access and text sharing for this AI profile. Native tools are unavailable for this turn.'
    );
    return;
  }
  // A running native provider cannot surrender its filesystem access for a reviewed checkout.
  if (turn.write && needsManagedCheckout(turn.typed, turn.write.previewIntent)) return;
  let grant = session.preset?.native;
  const source = session.worktree?.source ?? folder;
  const readTarget = async () => {
    if (!session.worktree && !session.directDeveloper) return;
    const target = await developerFolder(chat, profile, source);
    if (!target || target.direct !== !!session.directDeveloper) return;
    if (session.directDeveloper && target.saved?.identity !== session.directDeveloper.identity)
      return;
    return target;
  };
  const target = await readTarget();
  if (
    (session.directDeveloper && !target) ||
    (grant?.developer && target?.saved?.identity !== grant.developer)
  ) {
    notice('Developer Mode access changed. Check this project in Folder settings.');
    return;
  }
  if (session.connectors === false && !target?.saved) return;
  if (reviewMode && target?.saved?.scope !== 'folder') return;
  if (alternateAgyProfile(turn.agent)) {
    notice(AGY_NATIVE_NOTICE);
    return;
  }
  const overrides =
    session.connectors !== false && (turn.write?.cliSignal || reviewMode)
      ? await savedOverrides(session)
      : undefined;
  const list = overrides ? connections(session, overrides) : [];
  if (!grant) {
    const revision = target?.direct
      ? root
      : target
        ? await (
            await import('../live/preview-access.ts')
          ).trustedRevision(session, target.saved?.scope === 'folder')
        : undefined;
    const option: { selected?: boolean } | undefined =
      target && !target.direct && target.path.length === 1 && revision ? {} : undefined;
    if (reviewMode && !revision) return;
    if (target?.saved && revision) {
      // New accounts get their own review on first use. Keep the approved checkout usable.
      const approved = new Set(target.saved.connections);
      const choice = {
        root,
        generation:
          (session.developerSession?.identity === target.saved.identity &&
            session.developerSession.generation) ||
          randomUUID(),
        connections: list.map((i) => i.key).filter((key) => approved.has(key)),
        folders: target.path,
        developer: target.saved.identity
      };
      if (
        !(await allowed()) ||
        !(await logApproval(chat, 'native-work', 'allowed', 'folder', turn.agent))
      )
        return;
      const fresh = (await readTarget())?.saved;
      if (
        fresh?.identity !== choice.developer ||
        !choice.connections.every((key) => fresh.connections.includes(key)) ||
        !(reviewMode
          ? rememberDeveloperSession(session, {
              identity: choice.developer,
              path: choice.folders,
              generation: choice.generation
            })
          : setNativeWork(session, choice))
      )
        return;
      grant = choice;
    } else {
      if (session.connectors === false) {
        notice(
          'This revision needs a separate review. Use the managed checkout controls for this turn.'
        );
        return;
      }
      const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
      try {
        const fields: Record<string, string> = { Checkout: session.shown };
        if (option && target) fields.Project = target.defaults.project!;
        if (target && !revision)
          fields['Review required'] =
            'Uuli couldn’t verify this revision. You can allow native tools for this session only.';
        if (list.length)
          fields['Keychain overrides · allow any command with these accounts'] = list
            .map((i) => i.label)
            .join('\n');
        const yes = await askLocal(
          call,
          {
            nativeWork: name,
            developer: option,
            title: 'Use ' + name + ' directly in this checkout?',
            detail:
              provider === 'codex'
                ? 'Codex can edit files in this checkout. Its reviewer can approve network and wider Mac access automatically.'
                : provider === 'grok'
                  ? 'Grok Build uses Auto mode to edit files and run commands as your Mac user in this checkout.'
                  : provider === 'agy'
                    ? 'Antigravity uses your profile’s settings and runs commands in this checkout in Auto mode.'
                    : 'Claude Code uses your profile’s settings and runs commands as your Mac user. Its Auto mode reviews commands without Uuli’s sandbox.'
          },
          fields,
          signal
        );
        if (!(await allowed()) || yes === null) return;
        const remember = yes && option?.selected && target;
        if (remember) {
          const fresh = await readTarget();
          if (
            fresh?.identity !== remember.identity ||
            revision !==
              (await (await import('../live/preview-access.ts')).trustedRevision(session))
          )
            return;
          const old = remember.defaults;
          try {
            await saveDefaults(
              remember.id,
              {
                ...old,
                isolated: true,
                choice: old.choice ? { ...old.choice, mode: undefined } : { profile }
              },
              old,
              { identity: remember.identity, connections: list.map((i) => i.key) }
            );
          } catch {
            notice('The folder settings changed. Review Developer Mode in Folder Settings.');
            return;
          }
          notice('You enabled Developer Mode for this folder.');
        }
        const choice = yes
          ? {
              root,
              generation: randomUUID(),
              connections: list.map((i) => i.key),
              ...(remember ? { developer: remember.identity, folders: remember.path } : {})
            }
          : false;
        if (!setNativeWork(session, choice)) return;
        if (!choice) {
          notice('You kept Uuli controls for this work session.');
          return;
        }
        grant = choice;
      } finally {
        closePermitCall(call);
      }
    }
  }
  const current = () => {
    const snapshot = sessionOf(chat);
    if (!unchanged(snapshot)) return false;
    if (reviewMode) {
      const scope = snapshot?.developerSession;
      return !!(
        target &&
        scope &&
        scope.identity === grant.developer &&
        scope.generation === grant.generation &&
        developerIdentityMatches(scope.identity, target.id, source, undefined, target.direct)
      );
    }
    const active = snapshot?.preset?.native;
    return (
      !!active &&
      active.developer === grant.developer &&
      (!grant.developer ||
        (!!target &&
          developerIdentityMatches(
            grant.developer,
            target.id,
            source,
            target.saved && target.saved.scope !== 'folder' ? profile : undefined,
            target.direct
          ))) &&
      active.generation === grant.generation &&
      matchesCheckoutIdentity(folder, active.root) &&
      matchesCheckoutIdentity(folder, grant.root) &&
      JSON.stringify(active.connections) === JSON.stringify(grant.connections)
    );
  };
  if (!current()) return;
  const { githubLogin, openGithubLogin } = await import('../live/github-profile.ts');
  let githubDirectory: string | undefined;
  let githubUnavailable = false;
  let selectedLogin: string | undefined;
  try {
    const login = await githubLogin(chat);
    selectedLogin = login;
    if (login) {
      const { githubLedger } = await import('../live/pull-watch.ts');
      const { signedInUser } = await import('../live/github.ts');
      const selected = await openGithubLogin(login, () => githubLedger(0, signedInUser)).catch(
        async () => {
          githubUnavailable = true;
          return (await import('../live/github-profile.ts')).emptyGithubLogin();
        }
      );
      if (!current() || turn.signal.aborted) {
        await selected.close();
        return;
      }
      turn.signal.addEventListener(
        'abort',
        () => {
          void selected.close().catch(() => {});
        },
        { once: true }
      );
      githubDirectory = selected.dir;
      if (githubUnavailable)
        notice(
          'Could not verify the selected GitHub login. Local work can continue. In Folder Settings under CLI access, choose Use active login or select another verified account.'
        );
    }
  } catch {
    notice(
      'Uuli could not isolate GitHub access. Check CLI access in Folder settings. This turn will use Uuli controls.'
    );
    return;
  }
  if (turn.write) turn.write.noReplay = true;
  const head = session.worktree
    ? await (
        await import('../live/worktree.ts')
      )
        .previewHead(session.worktree)
        .catch(() => undefined)
    : session.directDeveloper
      ? root
      : undefined;
  if (!current()) return;
  const threadScope =
    !githubDirectory &&
    !overrides?.size &&
    !grant.connections.length &&
    grant.generation &&
    grant.developer &&
    head
      ? createHash('sha256')
          .update(
            JSON.stringify([
              id,
              root,
              head,
              grant.generation,
              grant.developer,
              profile,
              session.connectors,
              session.preset?.downloads
            ])
          )
          .digest('hex')
      : undefined;
  const files = reviewMode ? undefined : target?.defaults.nativeFiles;
  const tree = session.worktree;
  const linkFiles =
    tree &&
    head &&
    grant.developer &&
    target?.saved?.scope === 'folder' &&
    target.path.length === 1 &&
    target.saved.identity === grant.developer &&
    files?.length
      ? async (stop: AbortSignal) => {
          const lifetime = AbortSignal.any([stop, signal, turn.signal]);
          if (!current() || lifetime.aborted) return;
          try {
            const { linkNativeFiles } = await import('../live/preview-files.ts');
            const { trustedRevision, followsLocal } = await import('../live/preview-access.ts');
            const held = await linkNativeFiles(tree, target.id, files, lifetime, async () => {
              const revision = await trustedRevision(session, true);
              if (!revision || (revision !== head && !(await followsLocal(session, head))))
                return false;
              const fresh = await readTarget();
              return (
                current() &&
                fresh?.id === target.id &&
                fresh.path.length === 1 &&
                fresh.saved?.identity === target.saved?.identity &&
                JSON.stringify(fresh.defaults.nativeFiles) === JSON.stringify(files)
              );
            });
            if ((!held || held.partial) && !lifetime.aborted)
              notice(
                'Some development files are unavailable on this branch. Check Folder Settings.'
              );
            return held?.release;
          } catch {
            if (!lifetime.aborted)
              notice(
                'Couldn’t safely link development files. Check ignored files in Folder Settings.'
              );
            return;
          }
        }
      : undefined;
  record('chat.developer', { provider, reason: githubUnavailable ? 'github' : 'active' });
  if (!session.preset?.native)
    notice(name + ' is using native tools in ' + session.shown + ' for this work session.');
  return {
    trusted: !!grant.developer,
    reviewMode,
    approvedClis: list
      .filter(
        (row) => grant.connections.includes(row.key) || target?.saved?.connections.includes(row.key)
      )
      .map((row) => row.name)
      .sort(),
    linkFiles,
    developerFolder:
      grant.developer && target?.path.length === 1 && target.identity === grant.developer
        ? { id: target.id, identity: grant.developer }
        : undefined,
    folder,
    provider,
    current,
    autoCommands: () =>
      reviewMode === 'ask' &&
      turn.write?.session?.id === id &&
      current() &&
      eligible(sessionOf(chat), profile, id, folder),
    githubDirectory,
    githubUnavailable,
    cargoTarget: session.worktree?.cargoTarget,
    threadScope,
    // Workflow sessions are re-created between passes. Revalidate the folder
    // grant on every pass and pin the durable thread to the actual checkout.
    workflowScope:
      grant.generation &&
      grant.developer &&
      tree &&
      head &&
      target?.saved?.scope === 'folder' &&
      target.saved.identity === grant.developer &&
      !target.direct
        ? createHash('sha256')
            .update(
              JSON.stringify([
                target.id,
                grant.developer,
                root,
                tree.source,
                tree.branch,
                head,
                profile,
                session.connectors,
                session.preset?.downloads
              ])
            )
            .digest('hex')
        : undefined,
    durableScope:
      grant.generation && grant.developer
        ? createHash('sha256')
            .update(JSON.stringify([id, root, grant.generation, grant.developer, profile]))
            .digest('hex')
        : undefined,
    status: beginDeveloperStatus(id, provider, profile, threadScope),
    addConnection: (file, row, pin) => {
      const key = binding(file, row, pin);
      if (!current() || !addNativeConnection(chat, id, root, key)) return false;
      grant.connections.push(key);
      return true;
    },
    connection: (file, row, pin) =>
      current() && grant.connections.includes(binding(file, row, pin)),
    review: async (decision) => {
      if (decision !== 'allowed') record('chat.developer', { provider, reason: decision });
      await logApproval(chat, 'native-review', decision, 'once', turn.agent);
      if (decision === 'allowed') return;
      notice(
        name +
          ' review ' +
          {
            declined: 'declined an action.',
            expired: 'timed out.',
            cancelled: 'was cancelled.'
          }[decision]
      );
    },
    unavailable: notice,
    command: async (command, cwd, reason, stop, action = 'command', blocked) => {
      const block = (why: NativeBlock) => {
        blocked?.(why);
        if (why !== 'stopped')
          notice('Uuli blocked this request before approval. ' + blockers[why]);
        return false;
      };
      if (reviewMode === 'plan') return false;
      if (stop.aborted || signal.aborted) return block('stopped');
      if (!current()) return block('session');
      if (!command.trim()) return block('empty');
      const shell = action === 'command' || action === 'background command';
      const fields = {
        [shell ? 'Command' : 'Request']: command,
        Folder: cwd,
        Reason: reason || 'Additional access required'
      };
      if (
        fieldsOf(fields).cut ||
        /[\p{C}]/u.test(command.replace(/[\n\t]/g, '') + cwd + reason.replace(/[\n\t]/g, ''))
      )
        return block('display');
      const approval =
        !reviewMode && shell && cwd === folder && grant.generation
          ? nativeApproval(
              [
                chat,
                id,
                root,
                provider,
                profile,
                grant.generation,
                action,
                selectedLogin ?? '',
                String(githubUnavailable),
                JSON.stringify(grant.connections),
                String(session.connectors)
              ],
              command
            )
          : undefined;
      if (approval?.allowed) {
        if (!(await allowed()) || !current()) return block('session');
        if (stop.aborted) return block('stopped');
        if (!(await logApproval(chat, 'native-command', 'allowed', 'session', turn.agent)))
          return block('record');
        if (!current()) return block('session');
        if (stop.aborted) return block('stopped');
        othersEntered(chatScope(chat));
        return true;
      }
      const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
      // A pending human decision is not an idle provider. Stop still cancels it.
      const pending = setInterval(() => turn.onTool?.(), 60_000);
      try {
        const ok = await askLocal(
          call,
          {
            nativeCommand: true,
            repeat: approval?.choice,
            title: 'Allow this ' + name + ' ' + action + '?',
            detail: name + ' requests approval'
          },
          fields,
          AbortSignal.any([stop, signal])
        );
        if (ok === null && current() && !stop.aborted)
          notice(name + ' approval expired. Request the action again to continue.');
        if (!ok || stop.aborted || !(await allowed()) || !current() || stop.aborted) {
          approval?.declined();
          return false;
        }
        approval?.remember();
        return true;
      } finally {
        clearInterval(pending);
        closePermitCall(call);
      }
    }
  };
}
