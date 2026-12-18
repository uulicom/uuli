import { json } from '@sveltejs/kit';
import { draftMessage } from '#lib/server/live/commit-message.ts';

export async function POST({ params, request }) {
  const body = await request.json();
  return json(await draftMessage(params.id, body, request.signal));
}
