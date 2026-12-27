import { error, json } from '@sveltejs/kit';
import { pairedTerminalPhones } from '#lib/server/remote/service.ts';
import { desktopActions, desktopTerminal } from '#lib/server/remote/workbench-terminal.ts';

export async function POST({ params, request, url }) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  if (Number(request.headers.get('content-length')) > 190_000) error(413);
  if (request.headers.get('origin') !== url.origin) error(403);
  const action = desktopActions.safeParse(await request.json().catch(() => null));
  if (!action.success) error(400);
  try {
    const result = await desktopTerminal(params.id, action.data, pairedTerminalPhones);
    return json(result, { headers: { 'cache-control': 'no-store' } });
  } catch {
    error(409, 'Open the terminal and check your phone connection.');
  }
}
