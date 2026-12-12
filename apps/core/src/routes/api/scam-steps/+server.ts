import { json } from '@sveltejs/kit';
import { addScamStep, stepItemStates } from '#lib/server/scam-steps.ts';

/**
 * ?items=<id>,<id>: where each item of a scam card stands now (`stepItemStates`): open, done or
 * gone. Answers `{ items: { <id>: state } }`.
 */
export async function GET({ url }) {
  const ids = (url.searchParams.get('items') ?? '').split(',').filter(Boolean);
  return json({ items: await stepItemStates(ids) });
}

/**
 * { text }: one step of a kept scam card onto Your list for today (`addScamStep`). Answers
 * `{ ok: true, id, undo, title }`, with `undo` null when it was already there, or `{ ok: false }`
 * when no kept card holds those words.
 */
export async function POST({ request }) {
  const body = (await request.json().catch(() => ({}))) as { text?: unknown };
  const r = await addScamStep(body.text);
  return json(r, { status: r.ok || r.held ? 200 : 400 });
}
