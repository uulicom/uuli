import { error, json } from '@sveltejs/kit';
import { deleteFolder, renameFolder } from '#lib/server/chat-folders.ts';

/** A folder's new name: { name }. */
export async function PATCH({ params, request }) {
  const body = (await request.json().catch(() => ({}))) as { name?: unknown };
  if (!(await renameFolder(params.id, body.name)))
    error(400, 'name expected, on a folder that exists');
  return json({ ok: true });
}

/**
 * Deletes the folder. Its chats go back to the main list; with `?chats=delete` they are deleted
 * too. Answers with how many: { ok, deleted, released }.
 */
export async function DELETE({ params, url }) {
  const r = await deleteFolder(params.id, {
    chats: url.searchParams.get('chats') === 'delete' ? 'delete' : 'keep'
  });
  if (!r.ok) error(404);
  return json(r);
}
