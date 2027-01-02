// The Diff view's review of a team merge that stopped.
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { mergeAction, mergePatch, mergeReview } from '#lib/server/workflows/merge-review.ts';
import { WorkflowError } from '#lib/server/workflows/errors.ts';

const headers = { 'cache-control': 'no-store' };
const path = z.string().min(1).max(4096);
const request = z.intersection(
  z.object({ task: z.string().min(1).max(200) }),
  z.discriminatedUnion('action', [
    z.object({
      action: z.literal('choose'),
      path,
      side: z.enum(['mine', 'worker']),
      hash: z.string().length(64).nullable()
    }),
    z.object({ action: z.literal('merge'), token: z.string().length(64) }),
    z.object({ action: z.literal('resume') }),
    z.object({ action: z.literal('undo') }),
    z.object({ action: z.literal('retry') }),
    z.object({ action: z.literal('show'), path: path.optional() })
  ])
);

export async function GET({ url }) {
  const task = url.searchParams.get('task');
  if (!task) error(400);
  try {
    const file = url.searchParams.get('path');
    if (file === null) return json({ review: await mergeReview(task) }, { headers });
    const patch = await mergePatch(task, file, url.searchParams.has('compare'));
    if (!patch) error(409);
    return json({ patch }, { headers });
  } catch (e) {
    // The merge is running, or access changed. The view keeps its last state.
    if (e instanceof WorkflowError) error(409, e.userMessage);
    throw e;
  }
}

export async function POST({ request: incoming }) {
  const input = request.safeParse(await incoming.json().catch(() => null));
  if (!input.success) error(400);
  const { task, ...action } = input.data;
  return json(await mergeAction(task, action), { headers });
}
