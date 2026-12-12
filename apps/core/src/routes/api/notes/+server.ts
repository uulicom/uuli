import { json } from '@sveltejs/kit';
import type { Note } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { ABILITIES } from '#lib/server/abilities/run.ts';

/** The notes Uuli's abilities hold now, each with the ability's id and title. No screen reads them today. */
export async function GET() {
  const held = await (await memory()).notes(new Date());
  const notes: (Note & { ability: string; title: string })[] = held.map((n) => ({
    ...n,
    // A note an ability no longer in the list left behind is given under its id.
    title: ABILITIES.find((a) => a.id === n.ability)?.title ?? n.ability
  }));
  return json({ notes });
}
