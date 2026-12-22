import { error, json } from '@sveltejs/kit';
import { withIdleChat } from '#lib/server/chats.ts';
import { consultation, consult } from '#lib/server/workflows/consult.ts';

export async function POST({ params, request }) {
  const body = consultation.safeParse(await request.json());
  if (!body.success) error(400);
  await withIdleChat(params.id, () => consult(params.id, body.data, request.signal));
  return json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}
