import { error, json } from '@sveltejs/kit';
import { answerPermit } from '#lib/server/ai/permits.ts';

/**
 * { allow, code }: the user's answer to one card. `allow: true` lets that tool run for the rest of
 * the chat; false is "Not now", for this call only. 404 when the card is no longer waiting or the
 * code is not the card's.
 */
export async function POST({ params, request }) {
  const body = (await request.json().catch(() => null)) as {
    allow?: unknown;
    code?: unknown;
  } | null;
  if (typeof body?.allow !== 'boolean') error(400, 'allow: not true or false');
  if (typeof body.code !== 'string') error(400, 'code: missing');
  if (!answerPermit(params.id, body.code, body.allow)) error(404, 'That ask is no longer waiting.');
  return json({ ok: true });
}
