import { json } from '@sveltejs/kit';
import { setTitles, watchState } from '#lib/server/watch/sweep.ts';

/**
 * "Note window titles", the yes Windows has no system step for. Only Windows screens ask here:
 * `answered` is false until the person turns it on or says not now, and `on` is their answer.
 */
export async function GET() {
  const { titles } = await watchState();
  return json({ answered: titles !== undefined, on: titles === true });
}

/** { on }: turn noting window titles on or off. Either answer is kept, so Your day asks once. */
export async function POST({ request }) {
  const { on } = (await request.json()) as { on?: unknown };
  if (typeof on !== 'boolean') return json({ error: 'on must be true or false' }, { status: 400 });
  await setTitles(on);
  return json({ ok: true });
}
