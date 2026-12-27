import { get, send } from '#lib/api.ts';
import { goto } from '$app/navigation';
import { unfinished } from '#lib/unfinished.svelte.ts';
import { loadChats } from './store.svelte.ts';
import type { Library, Project } from './projects.ts';
import { work } from './work.svelte.ts';
export const library = $state<Library & { problem: string; ready: boolean }>({
  projects: [],
  chats: [],
  defaults: {},
  problem: '',
  ready: false
});
// Follow an unfinished Home message across navigation in this window only.
// Only the id is submitted, and the host rechecks the project before sending.
export const homeDraft = $state<{ project?: Project }>({});
let revision = 0;
export async function refreshProjects() {
  const mine = ++revision;
  try {
    const data = await get<Library>('/api/projects');
    if (mine !== revision) return;
    const recent = new Map(
      data.chats
        .slice()
        .reverse()
        .map((c) => [c.project, new Date(c.updated_at).getTime()])
    );
    data.projects.sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) || (recent.get(b.id) ?? 0) - (recent.get(a.id) ?? 0)
    );
    Object.assign(library, data, { problem: '', ready: true });
  } catch {
    if (mine === revision) library.problem = 'Couldn’t load projects.';
  }
}
export function projectHref(id: string) {
  return '/projects?id=' + id;
}
export class ProjectModeConflict extends Error {}
export async function projectAction(body: Record<string, unknown>) {
  const r = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await r.json().catch(() => null);
  if (r.status === 409 && data?.needsAskMode) throw new ProjectModeConflict(data.message);
  if (!r.ok || !data) throw Error(data?.message || 'Couldn’t save that change.');
  if (body.switchToAsk) window.dispatchEvent(new Event('uuli-chat-models'));
  await refreshProjects();
  if (body.chat && body.chat === work.chat) await work.load(work.chat);
  return data.id as string;
}
export async function importProjects(paths: string[]) {
  await projectAction({ action: 'import', paths });
}
export async function newProjectChat(
  id: string | undefined,
  draft = '',
  reviewCopy: boolean | 'actions' = false,
  choice?: import('./models.ts').ChatChoice | null
) {
  const { chat } = await send<{ chat: { id: string } }>('/api/chats', 'POST', { choice });
  if (id) await projectAction({ action: 'link', chat: chat.id, id });
  if (draft) unfinished('chat:' + chat.id).text = draft;
  await loadChats();
  const next = reviewCopy === 'actions' ? '?projectActions=1' : reviewCopy ? '?continueWork=1' : '';
  await goto('/chats/' + chat.id + (id ? next : ''));
}
