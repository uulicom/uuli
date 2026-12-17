import { error, json } from '@sveltejs/kit';
import { record } from '#lib/server/diagnostics.ts';
import { memory } from '@uuli/memory';
import { catalog, chatChoiceKey, checkedChoice, defaultsKey } from '#lib/server/chat-models.ts';
import { waiting } from '#lib/server/chats.ts';

export async function GET({ url }) {
  const chat = url.searchParams.get('chat') || undefined;
  return json(await catalog(chat), { headers: { 'cache-control': 'no-store' } });
}

export async function POST({ request }) {
  const { chat, choice, defaults } = (await request.json().catch(() => null)) ?? {};
  const scope = defaults === true ? 'defaults' : 'chat';
  try {
    const mem = await memory();
    if (defaults === true && chat === undefined) {
      const { profile, override } = await checkedChoice(choice, true);
      await mem.setSetting(defaultsKey(profile), override);
      record('chat.modelChoice', {
        scope,
        outcome: override?.model || override?.effort ? 'saved' : 'reset'
      });
    } else {
      if (typeof chat !== 'string' || !chat || defaults !== undefined) error(400);
      const target = choice === null ? null : await checkedChoice(choice);
      if (!(await mem.db.query('select 1 from chats where id=$1', [chat])).rows.length) error(404);
      if (waiting(chat).thinking) error(409);
      await mem.setSetting(chatChoiceKey(chat), target);
      record('chat.modelChoice', { scope, outcome: target ? 'saved' : 'reset' });
    }
    return json({ ok: true });
  } catch (e) {
    record('chat.modelChoice', { scope, outcome: 'failed' }, 'warn');
    throw e;
  }
}
