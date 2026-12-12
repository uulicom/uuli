import { json } from '@sveltejs/kit';
import { showFoundFile } from '#lib/server/quick-find.ts';

/** Show in Finder for a file Command K found, by its id in memory. Nothing else. */
export async function POST({ request }) {
  const { file } = (await request.json().catch(() => ({}))) as { file?: unknown };
  if (typeof file !== 'string' || !file) return json({ ok: false, said: 'No file named.' });
  return json(await showFoundFile(file));
}
