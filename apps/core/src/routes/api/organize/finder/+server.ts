import { json } from '@sveltejs/kit';
import { isUnavailable } from '@uuli/platform';
import { showPlanFile } from '#lib/server/organize/apply.ts';

/** Show in Finder: opens Finder at a file from the latest plan. Nothing else. */
export async function POST({ request }) {
  const { id } = (await request.json()) as { id?: unknown };
  const shown = typeof id === 'string' ? await showPlanFile(id) : false;
  return json(isUnavailable(shown) ? { ok: false, ...shown } : { ok: shown });
}
