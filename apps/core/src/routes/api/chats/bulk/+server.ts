import { error, json } from '@sveltejs/kit';
import { waiting } from '#lib/server/chats.ts';
import { archiveChats, deleteChats, moveChats, unarchiveChats } from '#lib/server/chat-folders.ts';

/**
 * One action on many chats: { action, ids, folder?, folders? }.
 * 'archive' and 'unarchive' take `ids`. 'move' takes `ids` and `folder` (an id, or null for no
 * folder). 'delete' takes `ids` and, to delete folders with them, `folders`.
 * Answers with how many chats it changed: { ok, chats, folders? }.
 */
export async function POST({ request }) {
  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    ids?: unknown;
    folder?: unknown;
    apply?: unknown;
    folders?: unknown;
  };
  if (!Array.isArray(body.ids)) error(400, 'ids expected');
  switch (body.action) {
    case 'archive':
      return json({ ok: true, chats: await archiveChats(body.ids) });
    case 'unarchive':
      return json({ ok: true, chats: await unarchiveChats(body.ids) });
    case 'move': {
      if (body.folder !== null && typeof body.folder !== 'string') error(400, 'folder expected');
      if (
        body.apply !== undefined &&
        body.ids.some((id) => typeof id === 'string' && waiting(id).thinking)
      )
        error(409, 'Wait for the answer or move without changing settings.');
      const n = await moveChats(body.ids, body.folder, body.apply);
      if (n === null) error(404, 'no such folder');
      return json({ ok: true, chats: n });
    }
    case 'delete':
      return json({ ok: true, ...(await deleteChats(body.ids, body.folders ?? [])) });
    default:
      error(400, 'action expected: archive, unarchive, move or delete');
  }
}
