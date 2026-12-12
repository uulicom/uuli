import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { isUnavailable } from '@uuli/platform';
import { itemSource, openSource } from '#lib/server/watch/source.ts';

/** `?id=`: where a list item came from, for its card (`itemSource`). 404 for no such item. */
export async function GET({ url }) {
  const id = url.searchParams.get('id');
  const source = id ? await itemSource((await memory()).db, id) : null;
  if (!source) return json({ ok: false }, { status: 404 });
  return json({ ok: true, source });
}

/**
 * { id }: opens the app the item came from, on the user's click on its card (`openSource`).
 * Answers what opened: the item's own chat, the app, or nothing.
 */
export async function POST({ request }) {
  const body = (await request.json()) as { id?: unknown };
  if (typeof body.id !== 'string') return json({ ok: false }, { status: 400 });
  const opened = await openSource(body.id);
  if (isUnavailable(opened)) return json({ ok: false, ...opened });
  return json({ ok: opened !== 'no-app', opened });
}
