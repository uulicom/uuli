import { fromShell } from '#lib/server/sign-in.ts';
import { terminalState } from '#lib/server/hosts/selection.ts';
import { json, error } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { connectedPhones } from '#lib/server/remote/service.ts';
import { activeChats } from '#lib/server/chats.ts';
import { permitAsks } from '#lib/server/ai/permits.ts';
import { previewCount } from '#lib/server/live/dev-server.ts';
import { workerCapacity } from '#lib/server/workflows/runner.ts';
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
    const owners: unknown = body?.terminalOwners;
    if (Array.isArray(owners)) {
      if (
        !owners.length ||
        owners.length > 16 ||
        !owners.every((id) => typeof id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(id))
      )
        error(400);
      const { rows } = await (
        await memory()
      ).db.query<{ id: string }>(
        'select id from chats where id=any($1::text[]) and archived_at is null',
        [owners]
      );
      const open = new Set(rows.map((row) => row.id));
      return json(
        owners.map((id) => !open.has(id)),
        { headers }
      );
    }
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
