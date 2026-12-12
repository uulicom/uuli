import { json } from '@sveltejs/kit';
import { isUnavailable } from '@uuli/platform';
import { showInFinder } from '#lib/server/help.ts';

/** Show in Finder: opens Finder at a file Uuli just listed. Nothing else. */
export async function POST({ request }) {
  const { id } = (await request.json()) as { id?: string };
  const shown = id ? await showInFinder(id) : false;
  return json(isUnavailable(shown) ? { ok: false, ...shown } : { ok: shown });
}
