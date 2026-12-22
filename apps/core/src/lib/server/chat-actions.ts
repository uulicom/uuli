import { memory } from '@uuli/memory';
import { cardActionTime } from './chats.ts';
import { record } from './diagnostics.ts';

// Append without replacing drafts, simultaneous clicks, or permissions granted during streaming.
// A stable key makes a repeated delivery of the same card decision harmless.
export async function keepCardAction(chat: string, line: string, key: string, text: string) {
  const time = cardActionTime(chat);
  let saved = false;
  try {
    const { rows } = await (
      await memory()
    ).db.query(
      `update chat_messages set trail = jsonb_set(
        coalesce(trail,'{"steps":[],"summary":"","ms":0}'::jsonb),'{cardActions}',
        coalesce(trail->'cardActions','[]'::jsonb) || $3::jsonb)
        where chat_id=$1 and id=$2 and not coalesce(trail->'cardActions','[]'::jsonb) @> $4::jsonb
        returning id`,
      [chat, line, JSON.stringify([{ key, text, ...time }]), JSON.stringify([{ key }])]
    );
    saved = rows.length > 0;
    return saved;
  } finally {
    record('chat.card', { outcome: saved ? 'saved' : 'missed' });
  }
}
