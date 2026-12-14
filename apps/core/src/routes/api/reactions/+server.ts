import { error, json } from '@sveltejs/kit';
import { modelsPresent, usesPacks } from '@uuli/models';
import { reactionsOn, setReactions } from '#lib/server/reactions/index.ts';

/**
 * "Uuli reacts to your messages": whether Uuli puts an emoji on what you send in a chat. On unless
 * turned off. `present` says whether the reaction model is on this computer.
 */
export async function GET() {
  return json({ on: await reactionsOn(), present: usesPacks() || modelsPresent().reactions });
}

/** { on }: turn it on or off. */
export async function POST({ request }) {
  const body = (await request.json()) as { on?: unknown };
  if (typeof body.on !== 'boolean') error(400, 'on: not true or false');
  await setReactions(body.on);
  return json({ ok: true });
}
