import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { registeredProject } from '#lib/server/projects.ts';
import { reviewRepository } from '#lib/server/repo-config.ts';

const input = z.strictObject({
  action: z.enum(['inspect', 'apply', 'defer', 'forget']),
  path: z.string().min(1).max(4096),
  revision: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional()
});

export async function POST({ request }) {
  const result = input.safeParse(await request.json().catch(() => null));
  if (!result.success) error(400);
  const { action, path, revision } = result.data;
  if (action !== 'inspect' && !revision) error(400);
  if (!(await registeredProject(path))) error(404);
  return json(await reviewRepository(path, action, revision), {
    headers: { 'cache-control': 'no-store' }
  });
}
