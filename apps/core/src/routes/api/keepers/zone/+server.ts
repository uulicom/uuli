import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { rerunAbilities } from '#lib/server/abilities/run.ts';
import { answerZone } from '#lib/server/watch/keepers.ts';

/**
 * { id, zone }: the answer to "Where are they?" on an item whose time was said on someone's own
 * clock. The zone is kept for that person and the item's time is put on the user's clock, with
 * Undo (`answerZone`). 400 when the item asks no such thing or the zone is unknown.
 */
export async function POST({ request }) {
  const body = (await request.json()) as { id?: unknown; zone?: unknown };
  if (typeof body.id !== 'string' || typeof body.zone !== 'string')
    return json({ ok: false }, { status: 400 });
  const undo = await answerZone((await memory()).db, body.id, body.zone);
  if (!undo) return json({ ok: false }, { status: 400 });
  await rerunAbilities();
  return json({ ok: true, undo });
}
