import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { previewRevert, revertTurn } from '#lib/server/live/checkpoint-review.ts';
import { checkpointResponse } from '#lib/server/live/checkpoint-response.ts';

const approval = z.strictObject({
  confirm: z.literal(true),
  overwrite: z.boolean(),
  revision: z.string().regex(/^[a-f0-9]{64}$/)
});
export async function GET({ params }) {
  return checkpointResponse(() => previewRevert(params.id, params.turnId));
}
export async function POST({ params, request }) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  const result = approval.safeParse(await request.json().catch(() => null));
  if (!result.success) error(400, 'Review the files and confirm the restore.');
  return checkpointResponse(() =>
    revertTurn(params.id, params.turnId, result.data.revision, result.data.overwrite)
  );
}
