import { SvelteMap } from 'svelte/reactivity';
import type { TerminalActivity } from './terminal-client.ts';

// A display name lives only in this window. Keep native titles and phone shares unchanged.
export const terminalNames = new SvelteMap<string, string>();
export function terminalLabel(tab: { ptyId: string; title: string }, number: number) {
  return terminalNames.get(tab.ptyId) ?? tab.title + ' ' + number;
}

export function terminalSummary(count: number) {
  return count + (count === 1 ? ' terminal running' : ' terminals running');
}

export const terminalActivity = $state({
  rows: [] as TerminalActivity[],
  counts: new Map<string, number>()
});

export function refreshTerminals() {
  window.dispatchEvent(new Event('uuli-terminals-changed'));
}

// One native snapshot for the whole dashboard. A hidden drawer and a WebView
// reload must both preserve activity. Never attach to terminals to poll them.
export function watchTerminals() {
  const shell = (
    window as Window & {
      __TAURI_INTERNALS__?: {
        metadata?: { currentWindow?: { label: string } };
        invoke: (command: string) => Promise<TerminalActivity[]>;
      };
    }
  ).__TAURI_INTERNALS__;
  if (!shell || shell.metadata?.currentWindow?.label !== 'main') return;
  const watch = new AbortController();
  const { signal } = watch;
  let timer: ReturnType<typeof setTimeout>;
  let pending = false;
  let again = false;
  let previous = '';
  async function refresh() {
    clearTimeout(timer);
    if (signal.aborted || document.hidden) return;
    if (pending) {
      again = true;
      return;
    }
    pending = true;
    try {
      const rows = await shell!.invoke('pty_activity');
      if (signal.aborted || again) return;
      const snapshot = JSON.stringify(rows);
      if (previous === snapshot) return;
      previous = snapshot;
      const counts = new Map<string, number>();
      for (const row of rows) counts.set(row.chat, (counts.get(row.chat) ?? 0) + 1);
      terminalActivity.rows = rows;
      terminalActivity.counts = counts;
    } catch {
      // Keep the last good snapshot through a transient bridge failure.
      previous = '';
    } finally {
      pending = false;
      if (!signal.aborted && !document.hidden) {
        if (again) {
          again = false;
          void refresh();
        } else if (!previous || terminalActivity.rows.length) timer = setTimeout(refresh, 2000);
      }
    }
  }
  window.addEventListener('focus', refresh, { signal });
  window.addEventListener('uuli-terminals-changed', refresh, { signal });
  document.addEventListener('visibilitychange', refresh, { signal });
  void refresh();
  return () => {
    watch.abort();
    clearTimeout(timer);
    terminalActivity.rows = [];
    terminalActivity.counts = new Map();
  };
}
