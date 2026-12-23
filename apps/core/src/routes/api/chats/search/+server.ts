import { json } from '@sveltejs/kit';
import { searchChats } from '#lib/server/chat-search.ts';

/**
 * The user's chats whose words hold what they typed (`?q=`), each with the line that matched. A
 * private chat is found too; the list keeps its neutral title. On this Mac, for the user's screen.
 */
export async function GET({ url }) {
  const q = (url.searchParams.get('q') ?? '').trim();
  return json({
    q,
    chats: q.length >= 2 ? await searchChats(q, url.searchParams.get('project') || undefined) : []
  });
}
