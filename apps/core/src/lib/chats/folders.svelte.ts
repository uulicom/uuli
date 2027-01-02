// Looking after many chats from the sidebar: archive, bring back, file in a folder,
// delete. Each says how many chats it changed, and archiving offers Undo.
import { SvelteSet } from 'svelte/reactivity';
import { tick } from 'svelte';
import { platform } from '#lib/platform.svelte.ts';
import { ACTIVE_MOVE, WORKER_MOVE } from './chat-move.ts';
import { reviewTrees, type ArchivePreference } from './cleanup.svelte.ts';
import type { FolderDefaults } from './models.ts';
import { dropChatTyping } from '#lib/unfinished.svelte.ts';
import { goto } from '$app/navigation';
import { page } from '$app/state';
import { toast } from '#lib/ui/toast.svelte.ts';
import { chats, loadChats } from './store.svelte.ts';
import { refreshProjects } from './projects.svelte.ts';
import { refreshWork } from './work.svelte.ts';

export interface ChatFolder {
  id: string;
  name: string;
  position: number;
  parent_id: string | null;
  created_at: string;
}

// Open permission cards also need to refresh when a connection or grant changes
// without changing the folder list itself.
export const folders = $state<{ list: ChatFolder[]; accessRevision: number }>({
  list: [],
  accessRevision: 0
});

/** "1 chat", "7 chats". */
export const chatsWord = (n: number) => `${n} ${n === 1 ? 'chat' : 'chats'}`;

export async function loadFolders() {
  const r = await fetch('/api/chats/folders').catch(() => null);
  if (r?.ok) folders.list = ((await r.json()) as { folders: ChatFolder[] }).folders;
}

const FAILED = 'That did not save. Try again.';

function request(url: string, method: string, body?: unknown) {
  return fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  }).catch(() => null);
}

async function call(url: string, method: string, body?: unknown): Promise<unknown> {
  const r = await request(url, method, body);
  return r?.ok ? await r.json() : null;
}

const bulk = (body: {
  action: 'archive' | 'unarchive' | 'delete';
  ids: string[];
  folders?: string[];
}) => call('/api/chats/bulk', 'POST', body) as Promise<{ chats: number; folders?: number } | null>;

// Only explicit removals should fade. Filtering and moving a chat keep their usual motion.
export const leaving = new SvelteSet<string>();

async function removeRows<T>(ids: string[], commit: () => Promise<T>) {
  for (const id of ids) leaving.add(id);
  try {
    const result = await commit();
    await again();
    return result;
  } finally {
    await tick();
    for (const id of ids) leaving.delete(id);
  }
}

const again = () => Promise.all([loadChats(), loadFolders()]);

/** Archives chats: they leave the list for the Archive, and Undo brings them back. */
export async function archiveChats(ids: string[]) {
  if (!ids.length) return;
  const preference: ArchivePreference = {
    remember: false,
    trashed: false
  };
  if (!(await reviewTrees(ids, 'Archive', undefined, preference))) return;
  const r = await removeRows(ids, () => bulk({ action: 'archive', ids }));
  if (!r)
    return toast(
      preference.permanent
        ? 'Archive failed after permanent file deletion.'
        : preference.trashed
          ? `Archive failed. Worktree files were moved to ${platform.words.trash}.`
          : FAILED
    );
  let message = `Archived ${chatsWord(r.chats)}.`;
  if (preference.permanent)
    message += ' Undo restores chats only. Worktree files were permanently deleted.';
  if (preference.trashed)
    message += ` Undo restores chats only. Files are in ${platform.words.trash}.`;
  if (
    r.chats &&
    preference.remember &&
    !(await call('/api/chats/bulk', 'POST', {
      action: 'archive-shortcut',
      ...(preference.permanent ? { mode: 'permanent', confirmedPermanent: true } : {}),
      ids: [],
      enabled: true,
      scope: preference.global ? 'global' : 'folder',
      folder: preference.global ? undefined : preference.archiveFolder
    }))
  ) {
    message += ' Couldn’t save your archive preference.';
  }
  toast(message, async () => {
    await bulk({ action: 'unarchive', ids });
    await again();
  });
}

/** Brings chats back from the Archive, each to where it was. */
export async function unarchiveChats(ids: string[]) {
  if (!ids.length) return;
  const r = await bulk({ action: 'unarchive', ids });
  await again();
  toast(r ? `Brought back ${chatsWord(r.chats)}.` : FAILED);
}

/** Moves chats into a folder, or out of any folder with null. */
export async function moveChats(
  ids: string[],
  folder: string | null,
  apply?: FolderDefaults,
  failed: (reason: string) => void = toast
) {
  if (!ids.length) return;
  const name = folders.list.find((f) => f.id === folder)?.name;
  // Only the server sees all attached workers, including ones beyond the sidebar limit.
  const response = await request('/api/chats/bulk', 'POST', { action: 'move', ids, folder, apply });
  const r = await response?.json().catch(() => null);
  await again();
  if (!response?.ok || !r) {
    if (r?.message === ACTIVE_MOVE || r?.message === WORKER_MOVE) failed(r.message);
    else
      failed(
        apply
          ? 'Couldn’t move. Wait for any answers to finish and check the folder settings, or move without changes.'
          : FAILED
      );
    return false;
  }
  if (apply) {
    window.dispatchEvent(new Event('uuli-chat-models'));
    if (apply.project) void refreshProjects();
    for (const id of ids) void refreshWork(id);
  }
  toast(
    folder
      ? `Moved ${chatsWord(r.chats)} to ${name ?? 'the folder'}.`
      : `Moved ${chatsWord(r.chats)} out of ${r.chats === 1 ? 'its folder' : 'their folders'}.`
  );
  return true;
}

/** A chat that is gone cannot stay on screen: Home takes its place. */
async function leaveIfGone() {
  const m = /^\/chats\/([^/]+)/.exec(page.url.pathname);
  if (m && !chats.list.some((c) => c.id === m[1])) await goto('/home');
}

/**
 * Deletes exactly these chats, with their messages, and these folders. A chat left in a deleted
 * folder goes back to the list. It cannot be undone, so the screen asks first.
 */
export async function deleteChats(ids: string[], folderIds: string[] = []) {
  if (!ids.length && !folderIds.length) return;
  if (!(await reviewTrees(ids, 'Delete'))) return;
  const r = await removeRows(ids, async () => {
    const result = await bulk({ action: 'delete', ids, folders: folderIds });
    if (result)
      for (const id of ids) {
        dropChatTyping(id);
        delete chats.lines[id];
      }
    return result;
  });
  if (!r) return toast(FAILED);
  await leaveIfGone();
  const parts = [
    ...(r.chats || !r.folders ? [chatsWord(r.chats)] : []),
    ...(r.folders ? [`${r.folders} ${r.folders === 1 ? 'folder' : 'folders'}`] : [])
  ];
  toast(`Deleted ${parts.join(' and ')}.`);
}

/** A new folder at the end of the folders. Null when it could not be made. */
export async function createFolder(
  name: string,
  parent: string | null = null
): Promise<ChatFolder | null> {
  const r = (await call('/api/chats/folders', 'POST', { name, parent })) as {
    folder: ChatFolder;
  } | null;
  if (!r) {
    toast(FAILED);
    return null;
  }
  folders.list = [...folders.list, r.folder];
  return r.folder;
}

export async function moveFolder(id: string, parent: string | null) {
  const moved = await call('/api/chats/folders/' + encodeURIComponent(id), 'PATCH', { parent });
  await loadFolders();
  toast(moved ? 'Folder moved.' : 'Couldn’t move this folder. Choose another location.');
  return !!moved;
}

export async function renameFolder(id: string, name: string) {
  const was = folders.list;
  folders.list = was.map((f) => (f.id === id ? { ...f, name } : f));
  if (await call(`/api/chats/folders/${id}`, 'PATCH', { name })) return void loadFolders();
  folders.list = was;
  toast(FAILED);
}

/** Deletes a folder. Its chats go back to the list, or with `withChats` are deleted too. */
export async function deleteFolder(id: string, withChats: boolean) {
  if (withChats && !(await reviewTrees([], 'Delete', id))) return;
  const name = folders.list.find((f) => f.id === id)?.name ?? 'the folder';
  const r = (await call(
    `/api/chats/folders/${id}${withChats ? '?chats=delete' : ''}`,
    'DELETE'
  )) as { deleted: number; released: number } | null;
  if (r && withChats) {
    for (const chat of chats.list) {
      if (chat.folder_id === id && !chat.archived_at) dropChatTyping(chat.id);
    }
  }
  await again();
  if (!r) return toast(FAILED);
  await leaveIfGone();
  toast(
    r.deleted
      ? `Deleted ${name} and ${chatsWord(r.deleted)}.`
      : r.released
        ? `Deleted ${name}. ${chatsWord(r.released)} went back to your chats.`
        : `Deleted ${name}.`
  );
}

/**
 * From a chat's menu: `on` shows it as "Private chat, <day>" in every list, its real title only
 * inside it; off shows its title again, even when a rule names it. Undo puts it back as it was.
 */
export async function setChatPrivate(id: string, on: boolean) {
  const was = chats.list.find((c) => c.id === id)?.title_private ?? null;
  const done = await call(`/api/chats/${id}`, 'POST', { titlePrivate: on });
  await loadChats();
  if (!done) return toast(FAILED);
  toast(
    on ? 'This chat shows as private in your lists.' : 'This chat shows its title again.',
    async () => {
      // Back to the user's earlier choice; none before means the rules decide again.
      await call(`/api/chats/${id}`, 'POST', { titlePrivate: was });
      await loadChats();
    }
  );
}

export async function renameChat(id: string, title: string) {
  if (!(await call('/api/chats/' + encodeURIComponent(id), 'POST', { rename: title })))
    return toast('Couldn’t rename this chat. Check the name and try again.');
  chats.titles[id] = title;
  await loadChats().catch(() => toast('Name saved. Reopen the sidebar to refresh it.'));
}
