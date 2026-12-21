import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';
import { folderTree } from '#lib/chats/folder-tree.ts';
import type { FolderDefaults } from '#lib/chats/models.ts';

export const load: PageLoad = async ({ params, fetch, url }) => {
  const [list, settings] = await Promise.all([
    fetch('/api/chats/folders'),
    fetch('/api/chats/folders/' + encodeURIComponent(params.id))
  ]);
  if (!list.ok || !settings.ok) error(404, 'Folder settings are unavailable.');
  const entry = folderTree((await list.json()).folders).find((row) => row.f.id === params.id);
  if (!entry) error(404, 'Folder no longer exists.');
  return {
    openDevelopment: url.searchParams.get('tab') === 'development',
    folder: { ...entry.f, name: entry.path },
    defaults: (await settings.json()) as FolderDefaults
  };
};
