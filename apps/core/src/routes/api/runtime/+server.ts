import { fromShell } from '#lib/server/sign-in.ts';
import { terminalState } from '#lib/server/hosts/selection.ts';
import { json, error } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { connectedPhones } from '#lib/server/remote/service.ts';
import { activeChats } from '#lib/server/chats.ts';
import { permitAsks } from '#lib/server/ai/permits.ts';
import { previewCount } from '#lib/server/live/dev-server.ts';
import { workerCapacity } from '#lib/server/workflows/runtime.ts';
import type { RequestHandler } from './$types';
const preference = 'background-on-close';
const headers = { 'cache-control': 'no-store' };
export const GET: RequestHandler = async () =>
  json(
    {
      runs: Math.max(Object.keys(activeChats()).length, workerCapacity().active),
      approvals: permitAsks().length,
      previews: previewCount(),
      phone: connectedPhones(),
      background: (await (await memory()).getSetting<boolean>(preference)) !== false
    },
    { headers }
  );

export const POST: RequestHandler = async ({ request }) => {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') error(415);
  const body = await request.json().catch(() => null);
  if (fromShell(request)) {
    if (
      !body ||
      !/^[0-9a-f]{64}$/.test(body.id) ||
      !/^[a-z0-9_-]{1,128}$/i.test(body.chat) ||
      typeof body.opening !== 'boolean' ||
      !(body.binding === null || /^[a-f0-9]{64}$/.test(body.binding))
    )
      error(400);
    if (!(await terminalState(body.id, body.chat, body.opening, body.binding))) error(409);
    return json({ ok: true }, { headers });
  }
  if (typeof body?.background !== 'boolean' || process.platform === 'linux') error(400);
  await (await memory()).setSetting(preference, body.background);
  return json({ background: body.background }, { headers });
};
