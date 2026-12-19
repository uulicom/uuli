import { logApproval } from '../approval-history.ts';
import { previewCommand } from './preview-intent.ts';
import { askLocal, closePermitCall, openPermitCall } from '../ai/permits.ts';
import { openMatcher } from '../gate/match.ts';
import { macCommandsAvailable, reviewable } from './mac-command.ts';
import { effectiveSession } from './mode.ts';
import type { Session } from './session.ts';
import { idOf, chatChoiceKey } from '../chat-models.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import type { LiveTurn } from './turn.ts';

type Action =
  | { kind: 'checkout-pr'; number: number; repo: string }
  | {
      kind: 'dev-server';
      command: string;
      port: number;
      restart: boolean;
      privateSettings?: boolean;
      trusted?: boolean;
      internet?: boolean;
      startKey?: string;
      reusable?: 'session' | 'always';
      remember?: { selected?: 'session' | 'always'; sessionDefault?: boolean };
      configuration?: string;
      explicitReview?: boolean;
    }
  | { kind: 'open-preview'; port: number; browser: string; token: string; single: boolean };

function requested(turn: LiveTurn, action: Action) {
  const intent = turn.write?.previewIntent;
  if (!intent) return false;
  if (
    intent.used?.has(action.kind) &&
    !(
      action.kind === 'dev-server' &&
      action.reusable &&
      action.startKey &&
      action.startKey === intent.failedStart
    )
  )
    return false;
  if (action.kind === 'checkout-pr')
    return (
      intent.pr === action.number && (!intent.repo || intent.repo === action.repo.toLowerCase())
    );
  if (intent.pr && intent.checkedOut !== intent.pr) return false;
  if (intent.port && intent.port !== action.port) return false;
  if (action.kind === 'dev-server')
    return (
      (!(action.trusted || action.privateSettings || action.internet) || !!action.reusable) &&
      (intent.configuration
        ? intent.configuration === action.configuration
        : !action.explicitReview) &&
      intent.server === (action.restart ? 'restart' : 'start') &&
      previewCommand(action.command, action.port)
    );
  return (
    intent.browser === action.browser &&
    (intent.server ? intent.startedToken === action.token : !!intent.port || action.single)
  );
}

export async function previewAllowed(turn: LiveTurn, automatic?: Action['kind']) {
  const w = turn.write;
  const s = w?.session;
  if (!s || !w.macCommand || w.chat !== turn.chat || !macCommandsAvailable()) return false;
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    !(await fullTextAllowed(access, turn.agent))
  )
    return false;
  const choice = await (await memory()).getSetting<{ profile: string }>(chatChoiceKey(w.chat));
  if (!access.agent || (choice?.profile ?? idOf(access.agent)) !== idOf(turn.agent)) return false;
  const active: Session | null = await effectiveSession(w.chat);
  if (
    automatic &&
    (turn.mode !== 'auto' ||
      s.preset?.mode !== 'auto' ||
      s.preset.profile !== idOf(turn.agent) ||
      active?.preset?.mode !== 'auto' ||
      !active.worktree ||
      !s.worktree ||
      active.worktree.folder !== s.folder ||
      (automatic === 'checkout-pr' && (!access.liveInstalls || !active.fetchesFine)))
  )
    return false;
  return (
    !turn.closed &&
    !turn.signal.aborted &&
    !w.macCommand.signal.aborted &&
    active?.id === s.id &&
    active.folder === s.folder &&
    !!active.commandsFine &&
    (!s.preset || active.preset?.profile === idOf(turn.agent))
  );
}

export async function approvePreview(
  turn: LiveTurn,
  action: Action,
  title: string,
  detail: string,
  fields: Record<string, string>,
  cancel?: AbortSignal
) {
  const w = turn.write;
  if (!w?.macCommand || !w.session || !(await previewAllowed(turn))) return false;
  const input = { ...fields, Folder: w.session.folder };
  if (
    !reviewable({
      command: Object.values(input).join('\n'),
      cwd: w.session.folder,
      reason: title,
      ms: 0
    })
  )
    return false;
  if (
    (await (await openMatcher()).judge(Object.values(input).map((text) => ({ text })))).some(
      (v) => v !== null
    )
  )
    return false;
  const preview = action.kind;
  const intent = w.previewIntent;
  if (intent && (await previewAllowed(turn, preview)) && requested(turn, action)) {
    if (cancel?.aborted) return false;
    // Reserve before awaiting the audit write so parallel calls cannot reuse this request.
    if (preview === 'dev-server') delete intent.failedStart;
    (intent.used ??= new Set()).add(preview);
    if (
      !(await logApproval(
        w.chat,
        action.kind === 'dev-server' && action.trusted
          ? 'dev-server-trusted'
          : action.kind === 'dev-server' && action.internet
            ? 'dev-server-internet'
            : preview,
        'allowed',
        action.kind === 'dev-server' &&
          (action.trusted || action.privateSettings || action.internet)
          ? action.reusable
          : 'request',
        turn.agent
      )) ||
      !(await previewAllowed(turn, preview)) ||
      cancel?.aborted
    )
      return false;
    w.macCommand.decision(
      action.kind === 'checkout-pr'
        ? 'Auto approved checkout of PR #' + action.number + ' in this worktree.'
        : action.kind === 'dev-server'
          ? action.configuration
            ? 'Auto approved the ' +
              action.configuration +
              (action.trusted
                ? ' preview outside the sandbox as your Mac user.'
                : action.internet
                  ? ' preview with internet access.'
                  : ' preview.')
            : 'Auto approved a sandboxed server on port ' + action.port + '.'
          : 'Auto approved opening the local preview in ' +
            (action.browser === 'Default' ? 'your default browser' : action.browser) +
            '.'
    );
    return 'auto' as const;
  }
  // A reviewed action must never be retried automatically, even after a decline.
  if (intent) {
    if (preview === 'dev-server') delete intent.failedStart;
    (intent.used ??= new Set()).add(preview);
  }
  const call = openPermitCall({ scope: 'chat:' + w.chat, chat: w.chat, where: 'A chat' }, [], true);
  try {
    const yes = await askLocal(
      call,
      {
        preview,
        title,
        detail,
        ...(action.kind === 'dev-server' && action.trusted ? { trusted: true as const } : {}),
        ...(action.kind === 'dev-server' && action.internet ? { internet: true as const } : {}),
        ...(action.kind === 'dev-server' && action.remember
          ? { privatePreview: action.remember }
          : {})
      },
      input,
      AbortSignal.any([w.macCommand.signal, turn.signal, ...(cancel ? [cancel] : [])])
    );
    return !!yes && (await previewAllowed(turn)) && !cancel?.aborted;
  } finally {
    closePermitCall(call);
  }
}
