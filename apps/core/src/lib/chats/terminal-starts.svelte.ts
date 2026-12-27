import { send } from '../api.ts';
import {
  terminalClient,
  terminalStartRoute,
  terminalHeaders,
  type TerminalClient
} from './terminal-client.ts';
import { serveTerminal, type SharedTab } from './terminal-share.ts';

type Phone = { id: string; label: string };
type Start = Phone & { chat: string; session: string };
type Report = { version: number; requests: Phone[]; enabled: Phone[]; starts: Start[] };
type Running = Phone & { stop: () => void };

export const phoneTerminals = $state({
  requests: [] as Phone[],
  enabled: [] as Phone[],
  running: [] as Running[]
});

export function terminalPermission(id: string, allow?: boolean) {
  return send(
    terminalStartRoute,
    'POST',
    allow === undefined ? { action: 'revoke', id } : { action: 'decide', id, allow },
    terminalHeaders
  );
}

async function run(start: Start, signal: AbortSignal) {
  const { id } = start;
  let client: TerminalClient | undefined;
  let tab: string | undefined;
  let share: SharedTab | undefined;
  const endpoint = '/api/chats/' + encodeURIComponent(start.chat) + '/terminal-share';
  // Claim once before calling native code. A stale dashboard cannot replay a launch.
  const claimed = await send<{ chat: string; session: string; until: number }>(
    terminalStartRoute,
    'POST',
    { action: 'claim', id },
    terminalHeaders,
    signal
  );
  try {
    if (
      claimed.chat !== start.chat ||
      claimed.session !== start.session ||
      !Number.isSafeInteger(claimed.until) ||
      Date.now() >= claimed.until
    )
      throw Error();
    signal.throwIfAborted();
    client = terminalClient(start.chat, start.session, undefined, {
      id,
      until: claimed.until,
      signal
    });
    const created = await client.create();
    tab = created.ptyId;
    signal.throwIfAborted();
    if (!created.alive || Date.now() >= claimed.until) throw Error();
    const { title, cols, rows, alive } = created;
    const { link } = await send<{ link: string }>(
      terminalStartRoute,
      'POST',
      { action: 'attach', id, pty: tab, title, cols, rows, alive },
      terminalHeaders,
      signal
    );
    share = { pty: tab, link, stopped: false };
    signal.throwIfAborted();
    await serveTerminal(endpoint, share, client, () => !signal.aborted, signal);
  } finally {
    if (share) {
      if (!share.stopped) {
        share.stopped = true;
        void send(endpoint, 'POST', { action: 'stop', link: share.link }).catch(() => {});
      }
    } else {
      void send(terminalStartRoute, 'POST', { action: 'fail', id }, terminalHeaders).catch(
        () => {}
      );
    }
    // Never enumerate or close a user tab, even if setup failed partway through.
    if (tab && client && !share?.closed) await client.close(tab);
  }
}

export function watchPhoneTerminals() {
  const shell = (
    window as Window & {
      __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label: string } } };
    }
  ).__TAURI_INTERNALS__;
  if (shell?.metadata?.currentWindow?.label !== 'main') return;
  const watch = new AbortController();
  let retry: ReturnType<typeof setTimeout>;
  let version: number | undefined;
  const starts = new Map<string, AbortController>();

  function open(start: Start) {
    const { id, label } = start;
    if (starts.has(id)) return;
    const controller = new AbortController();
    starts.set(id, controller);
    phoneTerminals.running.push({ id, label, stop: () => controller.abort() });
    void run(start, controller.signal)
      .catch(() => {})
      .finally(() => {
        starts.delete(id);
        if (!watch.signal.aborted)
          phoneTerminals.running = phoneTerminals.running.filter((s) => s.id !== id);
      });
  }
  async function poll() {
    while (!watch.signal.aborted) {
      try {
        const route = terminalStartRoute + (version === undefined ? '' : '?version=' + version);
        const r = await send<Report>(route, 'GET', undefined, terminalHeaders, watch.signal);
        if (watch.signal.aborted) return;
        version = r.version;
        phoneTerminals.requests = r.requests;
        phoneTerminals.enabled = r.enabled;
        for (const start of r.starts) open(start);
      } catch {
        if (!watch.signal.aborted) {
          phoneTerminals.requests = [];
          version = undefined;
          retry = setTimeout(poll, 5000);
        }
        return;
      }
    }
  }
  void poll();
  return () => {
    watch.abort();
    clearTimeout(retry);
    for (const c of starts.values()) c.abort();
    phoneTerminals.requests = [];
    phoneTerminals.running = [];
    phoneTerminals.enabled = [];
  };
}
