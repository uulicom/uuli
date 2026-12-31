import { memory } from '@uuli/memory';
import { workers } from '../workflows/active.ts';
import { commandsRunning } from './guard.ts';
import { previewActive } from './dev-server.ts';
import { sessionOf, stopSession, type Session } from './session.ts';
import { startingWork, workflowUsesCheckout, worktreeDirty } from './worktree.ts';
import { finishWorkRequest, workRequest } from './work-wait.ts';
import { actionResult, said, type LiveRead } from './lines.ts';
import type { LiveTurn } from './turn.ts';

export async function closeBlocker(session: Session) {
  const { chat, folder, worktree } = session;
  if (!worktree) return 'checkout_unverified';
  if (workers.has(chat) || (await workflowUsesCheckout(chat, worktree))) return 'team_active';
  const { db } = await memory();
  const run = await db.query(
    "select 1 from workflow_runs where parent_chat_id=$1 and status not in ('completed','cancelled','failed') limit 1",
    [chat]
  );
  if (run.rows.length) return 'team_active';
  const dirty = await worktreeDirty(worktree);
  if (dirty !== false) return dirty ? 'unsaved_changes' : 'checkout_unverified';
  if (previewActive(chat)) return 'preview_active';
  if (commandsRunning(folder) || startingWork(chat)) return 'busy';
  if (sessionOf(chat)?.id !== session.id) return 'session_changed';
  return null;
}

export async function sessionAction(
  turn: LiveTurn,
  action: 'status' | 'close',
  signal: AbortSignal,
  finishing = false
): Promise<LiveRead> {
  const session = turn.write?.session;
  const blocked = (reasonCode: string) => ({
    ...said(JSON.stringify({ outcome: 'blocked', reasonCode })),
    refused: true as const
  });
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
    turn.closeAfterReply = () => sessionAction(turn, 'close', signal, true);
    return actionResult(JSON.stringify({ outcome: 'pending', reasonCode: 'after_reply' }), 'read');
  }
  if (sessionOf(chat)?.id !== id || !stopSession(chat) || sessionOf(chat))
    return blocked('session_changed');
  finishWorkRequest(chat, workRequest(chat, 'commands', id), null);
  return actionResult(
    JSON.stringify({ outcome: 'closed', receipt: { checkoutRetained: true } }),
    'changed'
  );
}
