import { watching, type PullStatus } from './pull-status.ts';

export function workToStop(
  ids: readonly string[],
  chats: { thinking: Record<string, boolean>; active: Record<string, unknown> },
  asks: readonly { chat?: string | null }[],
  servers: readonly { chat: string }[],
  pulls: Record<string, PullStatus>
) {
  const selected = new Set(ids);
  const running = new Set(
    [...selected].filter((id) => chats.thinking[id] || Object.hasOwn(chats.active, id))
  );
  for (const { chat } of asks) if (chat && selected.has(chat)) running.add(chat);
  const affected = new Set(running);
  let previews = 0;
  for (const { chat } of servers) {
    if (!selected.has(chat)) continue;
    affected.add(chat);
    previews++;
  }
  let monitoring = false;
  for (const id of selected) {
    if (!pulls[id] || !watching(pulls[id].state)) continue;
    monitoring = true;
    affected.add(id);
  }
  if (!affected.size) return null;
  const title =
    selected.size === 1
      ? 'This chat still has active work.'
      : affected.size +
        ' of ' +
        selected.size +
        ' selected chats ' +
        (affected.size === 1 ? 'has' : 'have') +
        ' active work.';
  return { title, answering: running.size > 0, monitoring, previews };
}
