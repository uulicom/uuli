import { error, json } from '@sveltejs/kit';
import { prepareReply, readyList } from '#lib/server/ready/index.ts';

/** Ready for you: replies ready to send, those held for Undo, and today's sent ones. */
export async function GET() {
  return json({ ready: await readyList() });
}

/**
 * { item, reply? }: "Get it ready". The user's AI gets that list item ready in their voice, by the
 * job; with `reply: true` (Home's "Draft a reply to Sam") it writes a reply to the item's person.
 * Answers { ok, ready } or { ok: false, why: no-item | no-ai | held | failed, category? }.
 */
export async function POST({ request }) {
  const body = (await request.json()) as { item?: unknown; reply?: unknown };
  if (typeof body.item !== 'string') error(400, 'item: missing');
  return json(await prepareReply(body.item, new Date(), { reply: body.reply === true }));
}
