import { ensureModel, searchPack } from '#lib/server/model-packs.ts';
import { json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { startRun } from '#lib/server/pipeline.ts';

import { os } from '@uuli/platform';
import { mayNote } from '#lib/flow/day-choice.ts';

export async function POST({ request, url }) {
  const choice = (await request.json()) as AccessChoice;
  try {
    await ensureModel(searchPack());
  } catch {
    return json({ error: 'Local search is still downloading.' }, { status: 503 });
  }
  const run = startRun(choice, {
    holdAfterRun: true,
    noteDay: mayNote(choice, url.searchParams.get('note') === 'opt-in', os)
  });

  return json({ id: run.id });
}
