import { z } from 'zod';
import { record } from '#lib/server/diagnostics.ts';
import { frame } from '#lib/server/diagnostic-events.ts';
import type { RequestHandler } from './$types';
const shape = z.strictObject({ area: z.enum(['chat', 'page']), frames: z.array(frame).max(12) });
export const POST: RequestHandler = async ({ request }) => {
  const r = shape.safeParse(await request.json().catch(() => null));
  if (!r.success) return new Response(null, { status: 400 });
  record('ui.failed', { area: r.data.area }, 'error', r.data.frames);
  return new Response(null, { status: 204 });
};
