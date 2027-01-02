import { desktopBoxAvailable } from './desktop-box.ts';
import { record } from '../diagnostics.ts';
import { logApproval } from '../approval-history.ts';
import { appCommand, previewCommand } from './preview-intent.ts';
import { askLocal, closePermitCall, openPermitCall } from '../ai/permits.ts';

import { macCommandsAvailable, reviewableFields } from './mac-command.ts';
import { projectPreview, previewSession, workerPreview } from './preview-session.ts';
import {
  autoWorktree,
  workerMode,
  workerPreviewSignal,
  workerPreviewsAllowed
} from './worker-grants.ts';
import { workers } from '../workflows/active.ts';
import type { Session } from './session.ts';
import { idOf, chatChoiceKey } from '../chat-models.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { withPausedIdle, type LiveTurn } from './turn.ts';

type Action =
  | { kind: 'checkout-pr'; number: number; repo: string; member?: string; forceReview?: boolean }
  | {
      kind: 'dev-server';
      workerGrant?: AbortSignal;
      command: string;
      port: number;
      restart: boolean;
      privateSettings?: boolean;
      trusted?: boolean;
      internet?: boolean;
      startKey?: string;
      reusable?: 'session' | 'always';
      remember?: {
        selected?: 'session' | 'always';
        sessionDefault?: boolean;
        revisionOnly?: boolean;
      };
      configuration?: string;
      explicitReview?: boolean;
      app?: string;
      setup?: { save?: boolean };
    }
  | { kind: 'close-preview'; requestId?: string; port: number; single: boolean }
  | {
      kind: 'open-preview';
      requestId?: string;
      port: number;
      browser: string;
      token: string;
      single: boolean;
    };

// Record what was approved even if installation or startup later fails.
// Only use the reviewed configuration label and permission flags, never the command or files.
function launchDecision(action: Extract<Action, { kind: 'dev-server' }>) {
  const target = action.configuration
    ? '“' + action.configuration + '”'
    : 'the preview on port ' + action.port;
  const access = [
    action.trusted ? 'outside the sandbox' : '',
    action.internet ? 'internet access' : '',
    action.privateSettings ? 'private variables' : ''
  ].filter(Boolean);
  const detail = access.length ? ' (' + access.join(', ') + ')' : '';
  const what = target + detail;
  if (action.setup?.save)
    return 'You approved saving ' + target + ' in this folder and starting it once' + detail + '.';
  if (action.remember?.selected === 'always')
    return 'You chose Always allow for ' + what + ' in this folder.';
  return (
    'You approved ' +
    what +
    (action.remember?.selected === 'session' ? ' for this work session.' : ' once.')
  );
}

function requested(turn: LiveTurn, action: Action) {
  const intent = turn.write?.previewIntent;
  if (!intent || intent.declined) return false;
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
      !action.forceReview &&
      (!intent.memberOnly || !!action.member) &&
      intent.pr === action.number &&
      (!intent.repo || intent.repo === action.repo.toLowerCase())
    );
  if (intent.pr && intent.checkedOut !== intent.pr) return false;
  if (intent.port && intent.port !== action.port) return false;
  if (action.kind === 'close-preview') return !!intent.close && (!!intent.port || action.single);
  if (action.kind === 'dev-server')
    return (
      !action.setup &&
      (!(action.trusted || action.privateSettings || action.internet) || !!action.reusable) &&
      (intent.app
        ? action.app === intent.app ||
          (!action.configuration && appCommand(intent.app, action.command))
        : intent.configuration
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
  if (
    !s ||
    !w.macCommand ||
    w.chat !== turn.chat ||
    s.chat !== w.chat ||
    (!macCommandsAvailable() && (!desktopBoxAvailable() || !!automatic))
  )
    return false;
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
  const active: Session | null = await previewSession(s);
  if (workerPreview(s)) {
    const worker = workers.get(s.chat);
    if (
      !workerPreviewsAllowed(s) ||
      automatic ||
      worker?.turnSession !== s.id ||
      worker.controller?.signal.aborted
    )
      return false;
  }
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
    (!!active.commandsFine || projectPreview(active)) &&
    (!s.preset || active.preset?.profile === idOf(turn.agent))
  );
}

// A blocked review is distinct from an unanswered or declined card. Both must be falsy.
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
  const preview = action.kind;
  const command = Object.values(input).join('\n');
  if (!reviewableFields({ command, cwd: w.session.folder, reason: title, ms: 0 })) {
    record('chat.preview', { step: preview, outcome: 'failed', reason: 'permission' });
    return null;
  }
  const intent = w.previewIntent;
  if (intent?.declined) return false;
  if (action.kind === 'dev-server' && action.workerGrant) {
    const valid = () =>
      !action.workerGrant!.aborted &&
      !cancel?.aborted &&
      workerPreviewSignal(w.session!) === action.workerGrant;
    if (
      !workerPreview(w.session) ||
      (workerMode(w.session) ?? turn.mode) !== 'auto' ||
      !valid() ||
      (!autoWorktree(w.session) &&
        (action.configuration || action.restart || !previewCommand(action.command, action.port))) ||
      action.internet ||
      action.privateSettings ||
      action.trusted ||
      action.setup ||
      !(await logApproval(w.chat, preview, 'allowed', 'request', turn.agent)) ||
      !valid()
    )
      return false;
    record('chat.preview', { step: preview, outcome: 'automatic', reason: 'grant' });
    w.macCommand.decision(
      'Auto approved a temporary local preview on port ' + action.port + ' for this step.'
    );
    return true;
  }
  // An offline sandbox launch uses the same checkout access as a boxed command.
  const isolated =
    !intent &&
    action.kind === 'dev-server' &&
    !action.setup &&
    !action.explicitReview &&
    !action.trusted &&
    !action.privateSettings &&
    !action.internet &&
    !action.remember &&
    !action.configuration &&
    !action.workerGrant &&
    !turn.teamWorker &&
    !turn.guest &&
    w.session.preset?.commands &&
    previewCommand(action.command, action.port);
  if ((isolated || (intent && requested(turn, action))) && (await previewAllowed(turn, preview))) {
    if (cancel?.aborted) return false;
    // Reserve before awaiting the audit write so parallel calls cannot reuse this request.
    if (intent) {
      if (preview === 'dev-server') delete intent.failedStart;
      (intent.used ??= new Set()).add(preview);
    }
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
    record('chat.preview', {
      step: preview,
      outcome: 'automatic',
      reason: action.kind === 'dev-server' && action.reusable ? 'grant' : 'request'
    });
    w.macCommand.decision(
      action.kind === 'checkout-pr'
        ? 'Auto approved fetching PR #' + action.number + ' for verification.'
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
          : action.kind === 'close-preview'
            ? 'Auto approved closing the Preview tab for port ' +
              action.port +
              '. The server stays running.'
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
    const started = Date.now();
    record('chat.preview', {
      step: preview,
      outcome: 'review',
      reason: action.kind === 'dev-server' && action.setup ? 'setup' : 'permission'
    });
    const signal = AbortSignal.any([w.macCommand.signal, turn.signal, ...(cancel ? [cancel] : [])]);
    const yes = await withPausedIdle(turn, () =>
      askLocal(
        call,
        {
          preview,
          ...('requestId' in action && action.requestId
            ? { previewRequest: action.requestId }
            : {}),
          ...(action.kind === 'dev-server' && action.setup ? { setupPreview: action.setup } : {}),
          title,
          detail,
          ...(action.kind === 'dev-server' && action.trusted ? { trusted: true as const } : {}),
          ...(action.kind === 'dev-server' && action.internet ? { internet: true as const } : {}),
          ...(action.kind === 'dev-server' && action.remember
            ? { privatePreview: action.remember }
            : {})
        },
        input,
        signal
      )
    );
    record('chat.preview', {
      step: preview,
      outcome: yes ? 'allowed' : 'cancelled',
      ms: Math.max(0, Date.now() - started)
    });
    if (yes && action.kind === 'dev-server') w.macCommand.decision(launchDecision(action));
    if (!yes && (intent || preview === 'dev-server')) (w.previewIntent ??= {}).declined = true;
    return !!yes && (await previewAllowed(turn)) && !cancel?.aborted;
  } finally {
    closePermitCall(call);
  }
}

// A restart or a different listener in the same process needs a new decision.
const inspections = new WeakMap<AbortSignal, Set<string>>();
export async function approveInspection(
  turn: LiveTurn,
  info: { signal: AbortSignal; token: string },
  address: string,
  actions: string,
  show: boolean
) {
  const w = turn.write;
  if (!w?.macCommand || !w.session || !(await previewAllowed(turn))) return false;
  const signal = AbortSignal.any([info.signal, w.macCommand.signal, turn.signal]);
  if (signal.aborted) return false;
  if (inspections.get(info.signal)?.has(info.token)) return true;
  const fields = { Address: address, Actions: actions, Folder: w.session.folder };
  const title = 'Let your AI inspect this preview?';
  if (
    !reviewableFields({
      command: Object.values(fields).join('\n'),
      cwd: w.session.folder,
      reason: title,
      ms: 0
    })
  )
    return false;
  const call = openPermitCall({ scope: 'chat:' + w.chat, chat: w.chat, where: 'A chat' }, [], true);
  const choice: { revisionOnly: true; selected?: 'session' | 'always' } = { revisionOnly: true };
  try {
    const yes = await withPausedIdle(turn, () =>
      askLocal(
        call,
        {
          preview: 'inspect-preview',
          title,
          detail:
            'This service has extra access. Page actions can change data. Your AI will receive the page report and a screenshot that may show private information.' +
            (show ? ' The screenshot will also appear in the reply.' : ''),
          privatePreview: choice
        },
        fields,
        signal
      )
    );
    if (!yes || signal.aborted || !(await previewAllowed(turn))) return false;
    if (choice.selected === 'session')
      inspections.set(info.signal, (inspections.get(info.signal) ?? new Set()).add(info.token));
    return true;
  } finally {
    closePermitCall(call);
  }
}
