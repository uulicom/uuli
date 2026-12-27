import { error, json } from '@sveltejs/kit';
import { pairedTerminalPhones } from '#lib/server/remote/service.ts';
import { terminalLaunch } from '#lib/server/remote/workbench-terminal.ts';
import { startActions } from '#lib/server/remote/terminal-start.ts';

const headers = { 'cache-control': 'no-store' };

export async function GET({ request, url }) {
  if (request.headers.get('x-uuli-devices') !== '1') error(403);
  const version = url.searchParams.get('version');
  if (version !== null && !/^\d{1,15}$/.test(version)) error(400);
  return json(
    await terminalLaunch.list(
      version === null ? undefined : Number(version),
      pairedTerminalPhones,
      request.signal
    ),
    { headers }
  );
}

export async function POST({ request, url }) {
  if (request.headers.get('x-uuli-devices') !== '1' || request.headers.get('origin') !== url.origin)
    error(403);
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  if (Number(request.headers.get('content-length')) > 4096) error(413);
  const parsed = startActions.safeParse(await request.json().catch(() => null));
  if (!parsed.success) error(400);
  try {
    return json(await terminalLaunch.action(parsed.data, pairedTerminalPhones), { headers });
  } catch {
    error(409, 'Check your phone connection and try starting the terminal again.');
  }
}
