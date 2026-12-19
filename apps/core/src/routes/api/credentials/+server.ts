import { error, json } from '@sveltejs/kit';
import { macCommandsAvailable } from '#lib/server/live/mac-command.ts';
import { credentials, removeCredential, saveBinding } from '#lib/server/credentials.ts';
import { listFolders } from '#lib/server/chat-folders.ts';
import { services } from '#lib/credentials.ts';

export async function GET() {
  if (!macCommandsAvailable()) error(404);
  return json(
    { rows: await credentials(), folders: await listFolders() },
    { headers: { 'cache-control': 'no-store' } }
  );
}
export async function POST({ request }) {
  if (!macCommandsAvailable()) error(404);
  if (!request.headers.get('content-type')?.startsWith('application/json')) error(400);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') error(400);
  try {
    if (body.remove === true && typeof body.id === 'string')
      return json({ ok: await removeCredential(body.id) });
    if (typeof body.service === 'string' && Object.hasOwn(services, body.service) && body.choice) {
      const saved = await saveBinding(body.service, body.choice, undefined, undefined, body.target);
      return json({ ok: !!saved });
    }
  } catch {
    return json({ ok: false });
  }
  error(400);
}
