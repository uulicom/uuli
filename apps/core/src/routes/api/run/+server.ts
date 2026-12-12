import { json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { noteAfterRun } from '#lib/server/note-after-run.ts';
import { startRun } from '#lib/server/pipeline.ts';

/**
 * The one button. Starts a run (or returns the one already running). With `?note=1`, the first
 * run's yes to messages and the calendar, noting the day starts when the run is done. The screen
 * plays the run's reveal, so the work the run never waits on waits for it (`POST /api/run/played`).
 */
export async function POST({ request, url }) {
  const choice = (await request.json()) as AccessChoice;
  const run = startRun(choice, { holdAfterRun: true });
  if (url.searchParams.get('note') === '1') noteAfterRun(run);
  return json({ id: run.id });
}
