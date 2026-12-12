import { json } from '@sveltejs/kit';
import { quickFind } from '#lib/server/quick-find.ts';

/**
 * Command K's search as you type: files, pages, messages, mail, list items, people and Memory,
 * grouped, from what Uuli keeps on this Mac. Judged by the user's own rules and the secret check;
 * nothing leaves the Mac. ?q=words
 */
export async function GET({ url }) {
  return json(await quickFind((url.searchParams.get('q') ?? '').slice(0, 200)));
}
