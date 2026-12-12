import { json } from '@sveltejs/kit';
import { comingClashes } from '#lib/server/clashes.ts';

/**
 * Two timed things that overlap on one day in the coming week, for Home's card: `clashes`, each
 * with its day, both sides (title, start, `node:` or `keeper:` ref) and the line that says it.
 * This is the user's own screen, on the Mac, so titles are shown as stored.
 */
export async function GET() {
  return json({ clashes: await comingClashes(new Date()) });
}
