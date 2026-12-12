import { json } from '@sveltejs/kit';
import { isUnavailable } from '@uuli/platform';
import { showDraft } from '#lib/server/drafts.ts';

/** Show a draft in Finder. Only files in a drafts folder (`draftsDir`, either place). */
export async function POST({ request }) {
  const { file } = (await request.json()) as { file?: string };
  const shown = file ? await showDraft(file) : false;
  return json(isUnavailable(shown) ? { ok: false, ...shown } : { ok: shown });
}
