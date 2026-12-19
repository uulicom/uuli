import { error, json } from '@sveltejs/kit';
import { macCommandsAvailable } from '#lib/server/live/mac-command.ts';
import {
  saveCliVariables,
  changeCliAction,
  credentials,
  removeCredential,
  saveBinding
} from '#lib/server/credentials.ts';
import { listFolders } from '#lib/server/chat-folders.ts';
import { services } from '#lib/credentials.ts';

import { memory } from '@uuli/memory';
import { shownChats, type TitledChat } from '#lib/server/chat-privacy.ts';
export async function GET({ url }: { url: URL }) {
  if (!macCommandsAvailable()) error(404);
  return json(
    {
      rows: await credentials(),
      folders: await listFolders(),
      ...(url.searchParams.has('folder')
        ? {
            chats: await shownChats(
              (
                await (
                  await memory()
                ).db.query<TitledChat>(
                  'select id,title,created_at,title_private from chats where folder_id=$1 and archived_at is null order by updated_at desc',
                  [url.searchParams.get('folder')]
                )
              ).rows
            )
          }
        : {})
    },
    { headers: { 'cache-control': 'no-store' } }
  );
}
export async function POST({ request }) {
  if (!macCommandsAvailable()) error(404);
  if (!request.headers.get('content-type')?.startsWith('application/json')) error(400);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') error(400);
  try {
    if (body.cliVariables) return json({ ok: await saveCliVariables(body.cliVariables) });
    if (
      body.cliAction === true &&
      typeof body.id === 'string' &&
      typeof body.folder === 'string' &&
      typeof body.project === 'string'
    )
      return json({
        ok: await changeCliAction(body.id, body.folder, body.project, body.action, body.revoke)
      });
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
