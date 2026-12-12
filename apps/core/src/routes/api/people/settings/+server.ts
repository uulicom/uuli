import { json } from '@sveltejs/kit';
import { peopleSettings } from '#lib/server/people.ts';

/**
 * "Let my AI know their names" alone, for Settings. GET /api/people also answers it, but reads
 * Photos, opens the namer and saves contact numbers on the way, none of which a switch needs.
 */
export async function GET() {
  const { shareNames } = await peopleSettings();
  return json({ shareNames });
}
