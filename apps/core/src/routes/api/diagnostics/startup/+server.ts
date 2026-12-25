import { record } from '#lib/server/diagnostics.ts';
import { events } from '#lib/server/diagnostic-events.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
  const row = events['desktop.startup'].safeParse(await request.json().catch(() => null));
  if (!row.success) return new Response(null, { status: 400 });
  record('desktop.startup', row.data, row.data.outcome === 'failed' ? 'warn' : 'info');
  return new Response(null, { status: 204 });
};
