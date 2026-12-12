import { json } from '@sveltejs/kit';
import { readJournal } from '#lib/server/organize/apply.ts';

/**
 * Every change Uuli made on this Mac, newest first, with whether it was undone. `?only=organize`
 * keeps Organize's own moves and Trash, for its History.
 */
export async function GET({ url }) {
  const only = url.searchParams.get('only') === 'organize' ? 'organize' : undefined;
  return json({ batches: readJournal(undefined, only) });
}
