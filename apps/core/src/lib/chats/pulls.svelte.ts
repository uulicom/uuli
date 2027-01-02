import { platform } from '#lib/platform.svelte.ts';
import { get, send } from '../api.ts';
import { toast } from '../ui/toast.svelte.ts';
import type { PullStatus } from './pull-status.ts';

import { serviceId, type PreviewNotice, type ChatResources, type Preview } from './resources.ts';
export const resources = $state<ChatResources>({ links: {}, servers: [] });
export const pulls = $state<{ rows: Record<string, PullStatus> }>({ rows: {} });
let version = 0;
export async function refresh() {
  const id = ++version;
  const result = await get<ChatResources & { rows: Record<string, PullStatus> }>(
    '/api/chats?pulls&resources'
  );
  if (id === version) {
    pulls.rows = result.rows;
    resources.links = result.links;
    resources.plans = result.plans;
    resources.servers = result.servers;
    resources.previewRequests = result.previewRequests;
    resources.notices = result.notices;
    resources.activity = result.activity;
  }
}
export function watchPulls() {
  if (!platform.macDesktop && !platform.projectCommands) return;
  const check = () => void refresh().catch(() => {});
  check();
  const timer = setInterval(check, 5000);
  window.addEventListener('focus', check);
  return () => {
    clearInterval(timer);
    window.removeEventListener('focus', check);
  };
}
export async function stopPull(chat: string, job: PullStatus) {
  try {
    const { ok } = await send<{ ok: boolean }>(
      '/api/chats/' + encodeURIComponent(chat) + '/work',
      'POST',
      { pull: job.number, sha: job.sha, state: job.state }
    );
    if (!ok) toast('The pull request changed. Check its status again.');
    await refresh();
  } catch {
    toast('Could not update this watch. Check the pull request.');
  }
}

export async function stopAllPreviews(rows: Preview[]) {
  const first = rows[0];
  if (!first || rows.some((row) => row.chat !== first.chat || row.session !== first.session)) {
    toast('The running services changed. Check the list again.');
    return false;
  }
  try {
    const result = await send<{ ok: boolean; message?: string }>(
      '/api/chats/' + encodeURIComponent(first.chat) + '/work',
      'POST',
      { session: first.session, stopPreviews: rows.map(serviceId) }
    );
    if (!result.ok) toast(result.message ?? 'The running services changed. Check the list again.');
    await refresh();
    return result.ok;
  } catch {
    toast('Couldn’t confirm that all services stopped. Check the service list.');
    return false;
  }
}

export async function respondToPreview(n: PreviewNotice, dismiss: boolean) {
  try {
    const result = await send<{ ok: boolean; message?: string }>(
      '/api/chats/' + encodeURIComponent(n.chat) + '/work',
      'POST',
      {
        session: n.session,
        previewNotice: n.token,
        dismiss
      }
    );
    await refresh();
    if (
      !result.ok &&
      !resources.notices?.some(
        (r) => r.session === n.session && r.configuration === n.configuration && r.token !== n.token
      )
    )
      toast(result.message || 'This preview changed. Check its status.');
  } catch {
    toast('Couldn’t confirm the preview status. Check the service list.');
  }
}

export async function controlPreview(
  s: Preview,
  action: 'openPreview' | 'stopPreview',
  previewPath?: string
) {
  try {
    const r = await send<{ ok: boolean }>(
      '/api/chats/' + encodeURIComponent(s.chat) + '/work',
      'POST',
      { session: s.session, port: s.port, token: s.token, previewPath, [action]: true }
    );
    if (!r.ok) toast('This preview changed or is unavailable. Check its status.');
    await refresh();
  } catch {
    toast('Couldn’t update the preview. Check the server in chat.');
  }
}
