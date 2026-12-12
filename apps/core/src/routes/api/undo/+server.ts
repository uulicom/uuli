import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { rerunAbilities } from '#lib/server/abilities/run.ts';
import { takeBack } from '#lib/server/undo.ts';

/**
 * { undo }: takes back the change that handle names (`takeBack`). `ok` false when nothing went
 * back (used, expired, restarted, or changed again since). The abilities rerun after.
 */
export async function POST({ request }) {
  const body = (await request.json()) as { undo?: unknown };
  if (typeof body.undo !== 'string') return json({ ok: false }, { status: 400 });
  const ok = await takeBack((await memory()).db, body.undo);
  if (ok) await rerunAbilities();
  return json({ ok });
}
