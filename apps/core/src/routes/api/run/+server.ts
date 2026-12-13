import { json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { startRun } from '#lib/server/pipeline.ts';

import { mayNote } from '#lib/flow/day-choice.ts';

export async function POST({ request, url }) {
  const choice = (await request.json()) as AccessChoice;
  const run = startRun(choice, {
    holdAfterRun: true,
    noteDay: mayNote(choice, url.searchParams.get('note') === 'opt-in')
  });

  return json({ id: run.id });
}
