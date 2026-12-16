import { record } from '#lib/server/diagnostics.ts';
import { events } from '#lib/server/diagnostic-events.ts';
import type { RequestHandler } from './$types';
export const POST: RequestHandler = async ({ request }) => {
  const row = events['ui.screen'].safeParse(await request.json().catch(() => null));
  if (!row.success) return new Response(null, { status: 400 });
  record('ui.screen', row.data);
  return new Response(null, { status: 204 });
};
