import { json } from '@sveltejs/kit';
import { played } from '#lib/server/after-run.ts';

/**
 * The screen's word that the run's reveal stopped playing (it reached its summary, or the stage
 * closed): the work the run held for it starts now (`after-run.ts`).
 */
export function POST() {
  played();
  return json({ ok: true });
}
