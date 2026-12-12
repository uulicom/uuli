// What the chat page knows, after the first click on Delete, of what the chat taught that Uuli
// still holds. The delete keeps it; the page says where. Plain TypeScript, so a test can drive it
// without the page.

import { api } from '#lib/api.ts';

/** The read for one chat: still asking, nothing Uuli holds from it, or something it keeps. */
export type DeleteAsk = { chat: string; answer: 'asking' | 'nothing' | 'kept' };

/**
 * Asks whether `chat` taught something Uuli still holds. A failed read adds no line: it cannot
 * say anything stays, and the delete keeps what the chat taught either way.
 */
export async function askBeforeDelete(chat: string): Promise<DeleteAsk> {
  try {
    return { chat, answer: (await api.chatTaught(chat)) ? 'kept' : 'nothing' };
  } catch {
    return { chat, answer: 'nothing' };
  }
}

/** The second click deletes only once the read for this chat has answered. */
export const mayDelete = (ask: DeleteAsk | null, chat: string) =>
  ask?.chat === chat && ask.answer !== 'asking';

/** The line saying what stays shows only for the chat it was asked for. */
export const saysKept = (ask: DeleteAsk | null, chat: string) =>
  ask?.chat === chat && ask.answer === 'kept';
