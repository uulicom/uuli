import { error, json } from '@sveltejs/kit';
import { deleteFolder, renameFolder } from '#lib/server/chat-folders.ts';

import { folderDefaults, saveDefaults } from '#lib/server/folder-defaults.ts';
import { record } from '#lib/server/diagnostics.ts';

export async function GET({ params }) {
  return json(await folderDefaults(params.id), { headers: { 'cache-control': 'no-store' } });
}

export async function PUT({ params, request }) {
  try {
    const defaults = await saveDefaults(params.id, await request.json().catch(() => null));
    record('chat.modelChoice', {
      scope: 'folder',
      outcome: defaults.choice || defaults.project ? 'saved' : 'reset'
    });
    return json(defaults);
  } catch (e) {
    record('chat.modelChoice', { scope: 'folder', outcome: 'failed' }, 'warn');
    throw e;
  }
}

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
