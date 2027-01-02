import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { logApproval } from '../approval-history.ts';
import { askLocal, openPermitCall, closePermitCall } from '../ai/permits.ts';
import { record } from '../diagnostics.ts';
import { readHome } from '../homes.ts';
import { shown } from './scope.ts';
import { sessionOf, stopSession, type Session } from './session.ts';
import { switchWorktree, preferredBase, switchBlocker, blockedSwitch } from './worktree.ts';
import { finishWorkRequest, workRequest } from './work-wait.ts';
import { actionResult, said, type LiveRead } from './lines.ts';
import { canSwitchTurn, rebindTurnSession, withPausedIdle, type LiveTurn } from './turn.ts';

export async function closeBlocker(session: Session) {
  if (!session.worktree) return 'checkout_unverified';
  return switchBlocker(session.chat, session.worktree, session.id, true);
}

function blocked(reasonCode: string) {
  return { ...said(JSON.stringify({ outcome: 'blocked', reasonCode })), refused: true as const };
}
const pending = () =>
  actionResult(JSON.stringify({ outcome: 'pending', reasonCode: 'after_reply' }), 'read');

async function requestSwitch(turn: LiveTurn, session: Session, signal: AbortSignal) {
  const { chat, id, worktree: tree } = session;
  if (!tree || !canSwitchTurn(turn)) return blocked('unavailable');
  const reason = await switchBlocker(chat, tree, id);
  if (reason) return blocked(blockedSwitch('tool', reason).reason);
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (!access?.liveReads || !access.liveWrites || access.privateMode) return blocked('access');
  const mode = await preferredBase(tree.source, access);
  const base = mode === 'main' ? 'origin/main' : mode === 'local' ? 'main' : 'HEAD';
  const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
  const stop = AbortSignal.any([signal, turn.signal]);
  try {
    const yes = await withPausedIdle(turn, () =>
      askLocal(
        call,
        {
          title: 'Switch to a fresh worktree?',
          detail:
            'Start a new isolated worktree for this chat. The current branch and edits stay untouched in ~/Uuli Worktrees. Saved checkout permissions are cleared.'
        },
        { Project: shown(tree.source, readHome()), 'Current branch': tree.branch, Base: base },
        stop
      )
    );
    if (!yes) {
      record('chat.worktreeSwitch', { trigger: 'tool', outcome: 'declined' });
      return blocked('declined');
    }
  } finally {
    closePermitCall(call);
  }
  if (stop.aborted || !canSwitchTurn(turn)) return blocked('cancelled');
  const run = async () => {
    const result = await switchWorktree({
      chat,
      previous: tree,
      expectedSessionId: id,
      mode,
      setup: !!session.commandsFine,
      signal: stop,
      trigger: 'tool',
      valid: () => canSwitchTurn(turn)
    });
    if (!result.ok)
      return blocked(
        'reason' in result && typeof result.reason === 'string' ? result.reason : 'failed'
      );
    await rebindTurnSession(turn, result.session, result.access);
    await logApproval(chat, 'work-session', 'allowed', 'session', turn.agent);
    return actionResult(
      JSON.stringify({
        outcome: 'switched',
        folder: result.session.shown,
        branch: result.session.worktree!.branch,
        keptBranch: tree.branch
      }),
      'changed'
    );
  };
  const success = 'Started a fresh worktree from ' + base + '. Kept ' + tree.branch + ' intact.';
  if (turn.native) {
    turn.afterReply = {
      run,
      success,
      failure: 'Could not switch worktrees. Check the active session.'
    };
    record('chat.worktreeSwitch', { trigger: 'tool', outcome: 'pending' });
    return pending();
  }
  const result = await run();
  if (result.actionOutcome === 'changed') turn.decision?.(success);
  return result;
}

export async function sessionAction(
  turn: LiveTurn,
  action: 'status' | 'close' | 'new_worktree',
  signal: AbortSignal,
  finishing = false
): Promise<LiveRead> {
  const session = turn.write?.session;
  if (
    !session ||
    turn.chat !== session.chat ||
    turn.mode === 'plan' ||
    turn.teamRun ||
    turn.teamWorker ||
    turn.guest ||
    turn.projectPreview ||
    turn.handoffProposal
  )
    return blocked('unavailable');
  const { chat, id } = session;
  if (!sessionOf(chat)) return actionResult(JSON.stringify({ outcome: 'closed' }), 'read');
  if (sessionOf(chat)?.id !== id) return blocked('session_changed');
  if (turn.afterReply && action !== 'status') return blocked('busy');
  if (action === 'new_worktree') return requestSwitch(turn, session, signal);
  const reasonCode = await closeBlocker(session);
  if (signal.aborted || turn.signal.aborted || turn.closed) return blocked('cancelled');
  if (action === 'status')
    return actionResult(
      JSON.stringify({ outcome: 'active', reasonCode, canClose: !reasonCode }),
      'read'
    );
  if (reasonCode) return blocked(reasonCode);
  // A native provider loses its connection as soon as this grant is revoked.
  if (turn.native && !finishing) {
    turn.afterReply = {
      run: () => sessionAction(turn, 'close', signal, true),
      success: 'Work session closed. Your checkout was kept.',
      failure: 'Work session could not be closed. Check its status.'
    };
    return pending();
  }
  if (sessionOf(chat)?.id !== id || !stopSession(chat) || sessionOf(chat))
    return blocked('session_changed');
  finishWorkRequest(chat, workRequest(chat, 'commands', id), null);
  return actionResult(
    JSON.stringify({ outcome: 'closed', receipt: { checkoutRetained: true } }),
    'changed'
  );
}
