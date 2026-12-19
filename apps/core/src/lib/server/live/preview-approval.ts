import type { PermitAsk } from '../../permits/types.ts';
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

export async function previewAllowed(turn: LiveTurn) {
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
  preview: NonNullable<NonNullable<PermitAsk['local']>['preview']>,
  title: string,
  detail: string,
  fields: Record<string, string>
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
  const call = openPermitCall({ scope: 'chat:' + w.chat, chat: w.chat, where: 'A chat' }, [], true);
  try {
    const yes = await askLocal(
      call,
      { preview, title, detail },
      input,
      AbortSignal.any([w.macCommand.signal, turn.signal])
    );
    return !!yes && (await previewAllowed(turn));
  } finally {
    closePermitCall(call);
  }
}
