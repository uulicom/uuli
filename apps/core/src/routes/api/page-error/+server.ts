import { z } from 'zod';
import { record } from '#lib/server/diagnostics.ts';
import { events, frame } from '#lib/server/diagnostic-events.ts';
import type { RequestHandler } from './$types';
const shape = events['ui.failed'].extend({
  area: z.enum(['chat', 'page']),
  frames: z.array(frame).max(12)
});
export const POST: RequestHandler = async ({ request }) => {
  const r = shape.safeParse(await request.json().catch(() => null));
  if (!r.success) return new Response(null, { status: 400 });
  const { frames, ...details } = r.data;
  record('ui.failed', details, 'error', frames);
  return new Response(null, { status: 204 });
};
