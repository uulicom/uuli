import { createHmac, randomBytes } from 'node:crypto';
import { isHttpError } from '@sveltejs/kit';
import type { Action, Result } from '@uuli/remote-protocol';
import { z } from 'zod';
import { createFolder, FOLDER_NAME_MAX, listFolders } from '../chat-folders.ts';
import { chatListChanged, waiting } from '../chats.ts';
import { record } from '../diagnostics.ts';
import { firstChatSetup, setupFirstChat } from '../first-chat.ts';
import { chatUpdated } from '../watch/list-events.ts';
import { assertActive } from './ledger.ts';

const name = (max: number) =>
  z
    .string()
    .max(max)
    .trim()
    .min(1)
    .refine((s) => !s.includes('\0'));
export const folderActions = [
  z.strictObject({
    type: z.literal('folders.create'),
    name: name(FOLDER_NAME_MAX),
    parent: z.uuid().optional()
  }),
  z.strictObject({
    type: z.literal('folders.setup'),
    folderId: z.uuid(),
    chatId: z.uuid().optional()
  }),
  z.strictObject({
    type: z.literal('folders.configure'),
    folderId: z.uuid(),
    chatId: z.uuid(),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    change: z.discriminatedUnion('action', [
      z.strictObject({ action: z.literal('create'), name: name(100) }),
      z.strictObject({ action: z.literal('enable'), confirmed: z.literal(true) })
    ])
  })
] as const;

const key = randomBytes(32);
const changing = new Set<string>();
async function review(session: string, folderId: string, chatId?: string) {
  const offer = await firstChatSetup(folderId, chatId);
  if (!offer) return;
  const folders = new Map((await listFolders()).map((f) => [f.id, f]));
  const path = new Map<string, string>();
  let id: string | null = folderId;
  while (id) {
    const row = folders.get(id);
    if (!row || path.has(id)) return;
    path.set(id, row.name);
    id = row.parent_id;
  }
  // Keep local provider and checkout identities on the host. A move or reconnect requires new review.
  const revision = createHmac('sha256', key)
    .update(JSON.stringify([session, [...path], chatId, offer]))
    .digest('hex');
  return {
    offer,
    summary: {
      revision,
      folderPath: [...path.values()].reverse().join(' / '),
      canEnable: offer.canEnable,
      ...(offer.project ? { project: offer.project, connectionsOff: offer.connectionsOff } : {})
    }
  };
}

export async function phoneFolder(
  a: Extract<Action, { type: 'folders.create' | 'folders.setup' | 'folders.configure' }>,
  active: () => boolean,
  visible: (ids: string[]) => Promise<Set<string>>,
  session: string
): Promise<Result> {
  if (a.type === 'folders.create') {
    await assertActive(active);
    const folder = await createFolder(a.name, a.parent);
    record('chat.folder', { action: 'create', outcome: folder ? 'saved' : 'failed' });
    if (!folder) return { issue: 'Choose an available parent folder and try again.' };
    chatUpdated(true);
    chatListChanged();
    return {
      createdFolder: {
        id: folder.id,
        name: folder.name,
        ...(folder.parent_id ? { parent: folder.parent_id } : {})
      }
    };
  }
  const { folderId, chatId } = a;
  if (a.type === 'folders.setup')
    return { folderSetup: (await review(session, folderId, chatId))?.summary };
  if (changing.has(folderId))
    return { issue: 'This folder is being updated. Check it again in a moment.' };
  changing.add(folderId);
  try {
    const current = await review(session, folderId, a.chatId);
    if (
      current?.summary.revision !== a.revision ||
      !(await visible([a.chatId])).has(a.chatId) ||
      waiting(a.chatId).thinking
    )
      return { issue: 'This chat changed. Review the folder again.' };
    await assertActive(active);
    if (a.change.action === 'enable') {
      if (!current.offer.project || !current.offer.canEnable || a.change.confirmed !== true)
        return { issue: 'Create and review the project first.' };
      await setupFirstChat(folderId, { setupChat: a.chatId, action: 'enable', ...current.offer });
    } else {
      await setupFirstChat(folderId, {
        setupChat: a.chatId,
        action: 'create',
        name: a.change.name
      });
    }
    chatUpdated(true);
    chatListChanged();
    return { saved: 'changed' };
  } catch (e) {
    if (isHttpError(e, 422))
      return { issue: 'Try another project name. That location may already be in use.' };
    if (isHttpError(e, 412))
      return { issue: 'Project created. Link it in Folder settings on your computer.' };
    if (isHttpError(e, 409)) return { issue: 'This chat changed. Review the folder again.' };
    throw e;
  } finally {
    changing.delete(folderId);
  }
}
