import { json } from '@sveltejs/kit';
import { undoBatch } from '#lib/server/organize/apply.ts';

/** Put a batch back where it was, from its folder or from the Trash. */
export async function POST({ request }) {
  const { batchId } = (await request.json()) as { batchId?: unknown };
  if (typeof batchId !== 'string')
    return json({ ok: false, message: 'Which batch?', restored: 0, refused: [] }, { status: 400 });
  return json(await undoBatch(batchId));
}
