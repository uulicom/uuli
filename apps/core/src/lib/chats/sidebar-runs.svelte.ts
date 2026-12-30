import { resourceFamilies } from './resources.ts';
import { refresh } from './thread.ts';
import { toast } from '#lib/ui/toast.svelte.ts';
import { get, send } from '#lib/api.ts';
import { chats, loadChats, workflowReviews, showSummaries } from './store.svelte.ts';
import { groupRuns, missingRunChat, type SidebarRun } from './sidebar-runs.ts';

export const sidebar = $state<{ runs: SidebarRun[]; loadedFor?: string }>({ runs: [] });
// Reflect a privacy change immediately, even if the previous snapshot is still in flight.
const index = $derived.by(() => {
  const hidden = new Set(chats.list.filter((c) => c.private || c.archived_at).map((c) => c.id));
  return groupRuns(
    sidebar.runs.filter(
      (r) => !hidden.has(r.parent) && !r.stages.some((s) => s.children.some((id) => hidden.has(id)))
    )
  );
});
const families = $derived(resourceFamilies(chats.list, sidebar.runs));
export const resourceChildren = (parent: string) => families.get(parent);
export const runsByParent = (parent: string) => index.parents.get(parent) ?? [];
export const runForChat = (id: string) => index.children.get(id);

let revision = 0;
let selected = '';
type Snapshot = {
  summaries: { id: string; parent: string }[];
  runs: SidebarRun[];
  waiting: string[];
};

// Launch and decision actions refresh immediately. Poll for changes from other windows.
export async function refreshRuns() {
  const request = ++revision;
  const data = await get<Snapshot>(
    '/api/agents?sidebar&child=' + encodeURIComponent(selected)
  ).catch(() => null);
  if (!data || request !== revision) return;
  if (JSON.stringify(sidebar.runs) !== JSON.stringify(data.runs)) {
    sidebar.runs = data.runs;
    if (missingRunChat(data.runs, chats.list)) void loadChats().catch(() => {});
  }
  for (const id of Object.keys(stops)) {
    if (stops[id] === 'stopped' && !data.runs.some((run) => run.id === id && canStop(run)))
      delete stops[id];
  }
  sidebar.loadedFor = selected;
  if (JSON.stringify(workflowReviews.parents) !== JSON.stringify(data.waiting))
    workflowReviews.parents = data.waiting;
  showSummaries(data.summaries);
  // A queued handoff can arrive after the answer stream has closed.
  const receipt = runForChat(selected)
    ?.stages.flatMap((s) => s.attempts)
    .find((a) => a.child === selected)?.lastHandoff;
  if (
    receipt &&
    chats.open === selected &&
    !chats.thinking[selected] &&
    chats.lines[selected] &&
    !chats.lines[selected].some((l) => l.id === receipt)
  )
    await refresh(chats, selected);
}

export function watchRuns(child: string) {
  selected = child;
  sidebar.loadedFor = undefined;
  let stale = false;
  let timer: ReturnType<typeof setTimeout>;
  async function poll() {
    await refreshRuns();
    if (!stale) timer = setTimeout(poll, 4000);
  }
  void poll();
  window.addEventListener('focus', refreshRuns);
  return () => {
    stale = true;
    revision++;
    clearTimeout(timer);
    window.removeEventListener('focus', refreshRuns);
  };
}

export const stops = $state<Record<string, 'stopping' | 'stopped'>>({});
export function canStop(run: { runstate: string; previewRunning?: boolean }) {
  return run.previewRunning || !['completed', 'failed', 'cancelled'].includes(run.runstate);
}

export async function stopRun(id: string) {
  if (stops[id]) return;
  stops[id] = 'stopping';
  try {
    const result = await send<{ ok: boolean }>(
      '/api/agents',
      'POST',
      { action: 'stop_run', id },
      undefined,
      AbortSignal.timeout(15000)
    );
    if (!result.ok) throw Error('Stop not acknowledged');
    stops[id] = 'stopped';
    toast('Stopped run. Your files are still in place.');
    window.dispatchEvent(new Event('uuli-run-stopped'));
    void refreshRuns();
  } catch {
    delete stops[id];
    toast('Couldn’t confirm the stop. Check the team and try again.');
  }
}
