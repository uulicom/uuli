import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { ProviderMarkId } from '../chats/provider-marks.ts';
import { chatChoiceKey, idOf, profiles } from './chat-models.ts';
import { isLocalProvider } from './gate/provider.ts';

// Resolve saved choices in one batch. Never call the model catalog or probe usage per chat.
async function providerMarks(rows: { id: string }[]) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.agent || (access.privateMode && !isLocalProvider(access.agent.cli))) return;
  const primary = access.agent;
  const primaryId = idOf(primary);
  const result = await mem.db.query<{ key: string; profile: string }>(
    "select key, value->>'profile' as profile from settings where key=any($1::text[]) and value ? 'profile'",
    [rows.map((row) => chatChoiceKey(row.id))]
  );
  const choices = new Map(result.rows.map((r) => [r.key, r.profile]));
  const marks = new Map<string, ProviderMarkId>();
  if (primary.cli !== 'acp') marks.set(primaryId, primary.cli);
  if (primary.cli === 'acp' || result.rows.some((r) => r.profile !== primaryId)) {
    for (const p of await profiles(primary)) {
      if (access.privateMode && !isLocalProvider(p.agent.cli)) continue;
      const mark = p.mark;
      if (mark && mark !== 'acp') marks.set(p.id, mark);
    }
  }
  return (id: string) => marks.get(choices.get(chatChoiceKey(id)) ?? primaryId);
}

export async function withChatMarks<T extends { id: string }>(rows: T[]) {
  if (!rows.length) return rows;
  // A missing provider must never block the chat list or a newly created chat.
  const resolve = await providerMarks(rows).catch(() => undefined);
  return rows.map((row) => {
    const providerMark = resolve?.(row.id);
    return providerMark ? { ...row, providerMark } : row;
  });
}
