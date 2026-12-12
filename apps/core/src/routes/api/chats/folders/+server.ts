import { error, json } from '@sveltejs/kit';
import { createFolder, listFolders } from '#lib/server/chat-folders.ts';

/** Every chat folder, in order, each with how many chats it shows. */
export async function GET() {
  return json({ folders: await listFolders() });
}

/** A new folder: { name }. */
export async function POST({ request }) {
  const body = (await request.json().catch(() => ({}))) as { name?: unknown };
  const folder = await createFolder(body.name);
  if (!folder) error(400, 'name expected');
  return json({ folder });
}
