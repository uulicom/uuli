import { get, send } from '../api.ts';
import { toast } from '../ui/toast.svelte.ts';
import type { PullStatus } from './pull-status.ts';

export const pulls = $state<{ rows: Record<string, PullStatus> }>({ rows: {} });
let version = 0;
async function refresh() {
  const id = ++version;
  const result = await get<Record<string, PullStatus>>('/api/chats?pulls');
  if (id === version) pulls.rows = result;
}
export function watchPulls() {
  if (!import.meta.env.DEV) return;
  const check = () => void refresh().catch(() => {});
  check();
  const timer = setInterval(check, 12000);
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
