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
  const body = (await request.json()) as {
    item?: unknown;
    reply?: unknown;
    plan?: unknown;
    checklist?: unknown;
    revision?: { id?: unknown; instruction?: unknown };
  };
  if (typeof body.item !== 'string') error(400, 'item: missing');
  const edit = body.revision;
  if (edit !== undefined) {
    if (
      !edit ||
      typeof edit.id !== 'string' ||
      typeof edit.instruction !== 'string' ||
      !edit.instruction.trim() ||
      edit.instruction.length > 500
    )
      error(400, 'Invalid draft change');
    return json(
      await prepareReply(body.item, new Date(), {
        revision: { id: edit.id, instruction: edit.instruction.trim() }
      })
    );
  }
  return json(
    await prepareReply(body.item, new Date(), {
      reply: body.reply === true,
      plan: body.plan === true,
      checklist: body.checklist === true
    })
  );
}
