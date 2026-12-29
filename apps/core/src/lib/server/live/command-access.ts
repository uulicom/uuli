import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { askLocal, closePermitCall, openPermitCall } from '../ai/permits.ts';
import { onWorkerGrant, workerCommandSignal, workerMode } from './worker-grants.ts';
import { boxMissing } from './box.ts';
import { recheckSession, setCommandsFine, type Session } from './session.ts';

// The waiting tool owns this decision. Never transfer a click to a new checkout.
export async function approveCommands(
  chat: string,
  session: Session,
  signal: AbortSignal,
  expired: () => void,
  command?: string
) {
  const mem = await memory();
  async function available() {
    const access = await mem.getSetting<AccessChoice>('access');
    return (
      !signal.aborted &&
      workerMode(session) !== 'plan' &&
      access?.liveReads &&
      access.liveWrites &&
      !access.privateMode &&
      !boxMissing() &&
      recheckSession(chat, session)?.id === session.id
    );
  }
  if (!(await available())) return false;
  const call = openPermitCall({ scope: 'chat:' + chat, chat, where: 'A chat' }, [], true);
  const covered = new AbortController();
  const off =
    command && session.worktree
      ? onWorkerGrant(session, () => {
          if (workerMode(session) === 'plan' || workerCommandSignal(session, command))
            covered.abort();
        })
      : undefined;
  try {
    const yes = await askLocal(
      call,
      {
        commands: true,
        title: 'Allow checks and commands for this session?',
        detail: session.shown
      },
      {},
      AbortSignal.any([signal, covered.signal])
    );
    if (covered.signal.aborted)
      return !!(command && (await available()) && workerCommandSignal(session, command));
    if (yes === null && !signal.aborted) expired();
    return yes === true && !!(await available()) && setCommandsFine(chat, session.id, true);
  } finally {
    off?.();
    closePermitCall(call);
  }
}
