import { z } from 'zod';
import { developerChoice } from '#lib/server/live/mode.ts';
import { logApproval } from '#lib/server/approval-history.ts';
import { faster, type ChatChoice } from '#lib/chats/models.ts';
import { checkedChoice, chatChoiceKey } from '#lib/server/chat-models.ts';
import { error, json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { withChatMarks } from '#lib/server/chat-marks.ts';
import { shownChats } from '#lib/server/chat-privacy.ts';
import { activeChats, createChat, listChats } from '#lib/server/chats.ts';

/**
 * Every chat, newest first. An unsent first line keeps its chat in the list. A private
 * chat comes as "Private chat, <day>" with no last line (`chat-privacy.ts`): its real title is
 * only in the chat itself.
 */
export async function GET(event?: { url: URL }) {
  // Guest desktops can have local previews without linked pull requests.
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
  return json({ chats: await withChatMarks(await shownChats(await listChats())) });
}

const folderReview = z.strictObject({
  session: z.string().optional(),
  project: z.string().optional(),
  direct: z.boolean().optional(),
  downloads: z.boolean()
});

/**
 * A new chat: { title?, context?, choice?, folder?, reviewed? }. The first line is sent separately, so the page can show it at once.
 */
export async function POST({ request }) {
  const body = (await request.json().catch(() => ({}))) as {
    title?: string;
    context?: string;
    choice?: unknown;
    reviewed?: unknown;
    folder?: string;
  };
  if (body.folder !== undefined && (typeof body.folder !== 'string' || !body.folder.trim()))
    error(400, 'Choose a folder.');
  let choice = body.choice != null ? await checkedChoice(body.choice) : null;
  const reviewed = folderReview.optional().safeParse(body.reviewed);
  if (!reviewed.success) error(400, 'Check the chat mode.');
  const review =
    reviewed.data && body.folder && choice?.mode === 'auto'
      ? { choice, scope: reviewed.data }
      : undefined;
  if (reviewed.data && !review) error(409, 'Review the chat mode again.');
  const chat = await createChat(body, !choice, review);
  if (choice && body.folder && !choice.mode) {
    choice = (await developerChoice(chat.id, choice))?.choice ?? choice;
  }
  if (choice && !review) await (await memory()).setSetting(chatChoiceKey(chat.id), choice);
  const applied =
    choice ??
    (body.folder ? await (await memory()).getSetting<ChatChoice>(chatChoiceKey(chat.id)) : null);
  if (faster(applied?.mode)) await logApproval(chat.id, 'chat-mode', 'allowed', 'chat');
  return json({ chat: (await withChatMarks([chat]))[0] });
}
