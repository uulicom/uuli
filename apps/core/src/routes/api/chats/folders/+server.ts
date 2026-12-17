import { error, json } from '@sveltejs/kit';
import { record } from '#lib/server/diagnostics.ts';
import { createFolder, listFolders } from '#lib/server/chat-folders.ts';

/** Every chat folder, in order, each with how many chats it shows. */
export async function GET() {
  return json({ folders: await listFolders() });
}

/** A new folder: { name }. */
export async function POST({ request }) {
  const body = (await request.json().catch(() => ({}))) as { name?: unknown; parent?: unknown };
  if (body?.parent != null && typeof body.parent !== 'string') error(400);
  const folder = await createFolder(body?.name, body?.parent ?? null);
  record('chat.folder', { action: 'create', outcome: folder ? 'saved' : 'failed' });
  if (!folder) error(400, 'Check the name and parent folder.');
  return json({ folder });
}
