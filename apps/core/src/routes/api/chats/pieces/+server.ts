import { json } from '@sveltejs/kit';
import { draftsIn } from '#lib/draft-cards.ts';
import { shownChats } from '#lib/server/chat-privacy.ts';
import { chatPieces } from '#lib/server/chats.ts';

/**
 * The pieces still in a chat, for Make something's "In progress": each chat whose answers carry a
 * draft card, with the newest card's kind and reader and how many versions the chat holds. A
 * private chat comes as "Private chat, <day>" with no words of its piece.
 */
export async function GET() {
  const shown = await shownChats(await chatPieces());
  return json({
    pieces: shown.flatMap((c) => {
      const card = draftsIn(c.trail).at(-1);
      if (!card) return [];
      return [
        {
          chat: c.id,
          title: c.title,
          at: new Date(c.at).toISOString(),
          versions: c.versions,
          as: card.as,
          to: c.private ? null : card.to,
          first: c.private ? null : card.text.trim().split('\n')[0].slice(0, 140)
        }
      ];
    })
  });
}
