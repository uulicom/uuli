import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { changeDiff, reviewDiff } from '#lib/server/live/checkpoint-review.ts';
import { checkpointResponse } from '#lib/server/live/checkpoint-response.ts';

const path = z.string().min(1).max(2048);
const member = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .optional();
const selection = z.strictObject({
  member,
  scope: z.enum(['working', 'branch', 'turn']).default('working'),
  turnId: z.string().min(1).max(128).optional(),
  path: path.optional(),
  focus: path.optional(),
  revision: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  offset: z.coerce.number().int().nonnegative().max(200000).optional()
});
const mutation = z.strictObject({
  member,
  action: z.enum(['stage', 'unstage', 'discard']),
  path,
  revision: z.string().regex(/^[a-f0-9]{64}$/)
});
export async function GET({ params, url }) {
  const query = selection.safeParse(Object.fromEntries(url.searchParams));
  if (!query.success) error(400, 'Choose a valid comparison.');
  return checkpointResponse(() => reviewDiff(params.id, query.data));
}

export async function POST({ params, request }) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  const post = mutation.safeParse(await request.json().catch(() => null));
  if (!post.success) error(400, 'Choose a file to review again.');
  const { action, path, revision } = post.data;
  return checkpointResponse(() => changeDiff(params.id, action, path, revision, post.data.member));
}
