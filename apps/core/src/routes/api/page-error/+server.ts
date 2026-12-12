// An error the page hit (`#lib/report-error.ts`), written to the server's log with its stack, so
// a "500 Internal Error" on the screen always leaves a trace in server.log.
import { json } from '@sveltejs/kit';
import { pageError } from '#lib/report-error.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const said = (k: string) => (typeof body?.[k] === 'string' ? (body[k] as string) : '');
  const e = pageError(
    Object.assign(new Error(said('message')), { stack: said('stack') }),
    said('where') || 'the page',
    said('path')
  );
  console.error(`uuli: the page hit an error in ${e.where} at ${e.path}: ${e.message}\n${e.stack}`);
  return json({ ok: true });
};
