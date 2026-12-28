import { error, json } from '@sveltejs/kit';
import { deleteFolder, renameFolder, moveFolder } from '#lib/server/chat-folders.ts';

import {
  folderDefaults,
  saveDefaults,
  folderAccess,
  folderView
} from '#lib/server/folder-defaults.ts';
import { firstChatSetup, setupFirstChat } from '#lib/server/first-chat.ts';
import { record } from '#lib/server/diagnostics.ts';

export async function POST({ params, request }) {
  const defaults = await folderDefaults(params.id);
  const { projectOptions } = await import('#lib/server/live/development.ts');
  const body = await request.json().catch(() => null);
  if (body?.startProject === true) {
    const { startProject } = await import('#lib/server/project-start.ts');
    return json(await startProject(body.project, body.revision), {
      headers: { 'cache-control': 'no-store' }
    });
  }
  if (body?.suggestSetup === true && typeof body.project === 'string') {
    const { suggestedSetup } = await import('#lib/server/live/development.ts');
    return json(await suggestedSetup(body.project));
  }
  if (body?.mergedTrees === true) {
    if (
      !defaults.project ||
      body.project !== defaults.project ||
      (body.tokens !== undefined &&
        (!Array.isArray(body.tokens) ||
          !body.tokens.every((t: unknown) => typeof t === 'string' && /^[a-f0-9]{64}$/.test(t))))
    )
      error(400);
    const { mergedTrees } = await import('#lib/server/live/worktree.ts');
    const { waiting } = await import('#lib/server/chats.ts');
    return json(await mergedTrees(defaults.project, (id) => !!waiting(id).thinking, body.tokens));
  }
  const options = await projectOptions(params.id, body?.project, body?.scripts === true);
  record('chat.environment', { phase: 'discover', outcome: options ? 'ready' : 'failed' });
  if (!options) error(400);
  return json(options, { headers: { 'cache-control': 'no-store' } });
}

export async function GET({ params, url }) {
  const chat = url.searchParams.get('setup');
  return json(
    chat
      ? await firstChatSetup(params.id, chat)
      : url.searchParams.has('access')
        ? await folderAccess(params.id)
        : await folderView(params.id),
    { headers: { 'cache-control': 'no-store' } }
  );
}

export async function PUT({ params, request }) {
  try {
    const data = await request.json().catch(() => null);
    const defaults =
      data?.setupChat !== undefined
        ? await setupFirstChat(params.id, data)
        : await saveDefaults(
            params.id,
            data,
            undefined,
            data?.developer === true ? { connections: [] } : undefined
          );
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
  const body = (await request.json().catch(() => ({}))) as { name?: unknown; parent?: unknown };
  if (body?.parent !== undefined) {
    if (body.name !== undefined || (body.parent !== null && typeof body.parent !== 'string'))
      error(400);
    const ok = await moveFolder(params.id, body.parent);
    record('chat.folder', { action: 'move', outcome: ok ? 'saved' : 'failed' });
    if (!ok) error(409, 'Choose a different parent folder.');
    return json({ ok });
  }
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
