import { developerChoice } from '#lib/server/live/mode.ts';
import { logApproval } from '#lib/server/approval-history.ts';
import { faster, type ChatChoice } from '#lib/chats/models.ts';
import { checkedChoice, chatChoiceKey } from '#lib/server/chat-models.ts';
import { checkInput } from '#lib/server/direct-input.ts';
import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { shownChats } from '#lib/server/chat-privacy.ts';
import { activeChats, createChat, deleteChat, listChats } from '#lib/server/chats.ts';

/** How long a chat with no line yet is kept, so one open in another window is not taken. */
const EMPTY_KEPT = '10 minutes';

/**
 * Every chat, newest first. An unsent first line keeps its chat in the list. A private
 * chat comes as "Private chat, <day>" with no last line (`chat-privacy.ts`): its real title is
 * only in the chat itself.
 */
export async function GET(event?: { url: URL }) {
  // Both readers return empty collections outside the Mac app. Keep the response shape stable.
  if (event?.url.searchParams.has('pulls')) {
    const { visiblePulls } = await import('#lib/server/live/pull-watch.ts');
    if (event.url.searchParams.has('resources')) {
      const { resources } = await import('#lib/server/live/resources.ts');
      return json(
        { rows: await visiblePulls(), ...(await resources()) },
        { headers: { 'cache-control': 'no-store' } }
      );
    }
    return json(await visiblePulls(), { headers: { 'cache-control': 'no-store' } });
  }
  if (event?.url.searchParams.has('activity'))
    return json({ active: activeChats() }, { headers: { 'cache-control': 'no-store' } });
  return json({ chats: await shownChats(await listChats()) });
}

/**
 * A new chat: { title?, context?, choice?, folder? }. The first line is sent separately, so the page can show it at
 * once. Chats left with no line go first, so leaving a new chat empty leaves nothing behind.
 */
export async function POST({ request }) {
  const body = (await request.json().catch(() => ({}))) as {
    title?: string;
    context?: string;
    choice?: unknown;
    folder?: string;
  };
  if (body.folder !== undefined && (typeof body.folder !== 'string' || !body.folder.trim()))
    error(400, 'Choose a folder.');
  if (typeof body.title === 'string') checkInput('title', body.title);
  const empty = await (
    await memory()
  ).db.query<{ id: string }>(
    `select id from chats c where not title_renamed and updated_at < now() - $1::interval
       and not exists (select 1 from chat_messages m where m.chat_id = c.id)
       and not exists (select 1 from unfinished u where u.chat_id = c.id)`,
    [EMPTY_KEPT]
  );
  for (const { id } of empty.rows) await deleteChat(id, { onlyEmpty: true });
  let choice = body.choice != null ? await checkedChoice(body.choice) : null;
  const chat = await createChat(body, !choice);
  if (choice && body.folder && !choice.mode) {
    choice = (await developerChoice(chat.id, choice))?.choice ?? choice;
  }
  if (choice) await (await memory()).setSetting(chatChoiceKey(chat.id), choice);
  const applied =
    choice ??
    (body.folder ? await (await memory()).getSetting<ChatChoice>(chatChoiceKey(chat.id)) : null);
  if (faster(applied?.mode)) await logApproval(chat.id, 'chat-mode', 'allowed', 'chat');
  return json({ chat });
}
