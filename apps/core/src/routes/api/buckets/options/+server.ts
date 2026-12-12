import { json } from '@sveltejs/kit';
import { bucketOptions } from '#lib/server/life/options.ts';

/**
 * What can be put in a bucket by hand: people, chats, projects, topics, things and
 * calendars, at most 20 of each, matching ?q= by name.
 */
export async function GET({ url }) {
  return json(await bucketOptions(url.searchParams.get('q') ?? ''));
}
