import { screenSignal } from '#lib/screen-signal.ts';
import type { ProgressView } from '#lib/chats/progress.ts';

// One connection per window, shared by the layout and any approval listeners.
export const dashboardEvents = new EventTarget();
type Listener = {
  view: (view: ProgressView) => void;
  end: () => void;
};
const watched = new Map<string, Listener>();
let changed: (() => void) | undefined;

export function followProgress(chat: string, listener: Listener) {
  watched.set(chat, listener);
  changed?.();
  return () => {
    if (watched.get(chat) !== listener) return;
    watched.delete(chat);
    changed?.();
  };
}

function cursorKey(chat: string) {
  return 'answer-cursor:' + chat;
}

function finish(chat: string) {
  const listener = watched.get(chat);
  watched.delete(chat);
  try {
    sessionStorage.removeItem(cursorKey(chat));
  } catch {}
  listener?.end();
}

let owners = 0;
let disconnect: (() => void) | undefined;
let permitSnapshot: string | undefined;

export function openDashboardEvents() {
  disconnect ??= connectDashboardEvents();
  owners++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--owners === 0) {
      disconnect?.();
      disconnect = undefined;
    }
  };
}

// The HUD and Pill mount without a layout. In the dashboard the first snapshot
// may arrive before the approval layer mounts.
export function followPermitEvents(receive: (event: Event) => void) {
  const release = openDashboardEvents();
  dashboardEvents.addEventListener('permits', receive);
  if (permitSnapshot !== undefined) receive(new MessageEvent('permits', { data: permitSnapshot }));
  return () => {
    dashboardEvents.removeEventListener('permits', receive);
    release();
  };
}

function connectDashboardEvents() {
  let source: EventSource | undefined;
  let connected = false;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  let read: AbortController | undefined;
  let subscription: AbortController | undefined;
  let revision = 0;
  let streamId = '';
  let scheduled = false;

  // While offline, use at most one short read at a time across the grid.
  async function snapshot() {
    fallback = undefined;
    if (connected || stopped || !watched.size || read) return;
    const controller = new AbortController();
    read = controller;
    for (const [id, listener] of [...watched]) {
      if (controller.signal.aborted) break;
      if (watched.get(id) !== listener) continue;
      try {
        const r = await fetch('/api/chats/' + encodeURIComponent(id) + '/progress?snapshot=1', {
          signal: screenSignal(controller.signal, 3000)
        });
        if (!r.ok) continue;
        const { active, view } = await r.json();
        if (controller.signal.aborted || watched.get(id) !== listener) continue;
        if (!active) finish(id);
        else if (view) listener.view(view);
      } catch {
        // A missed snapshot is not evidence that the answer ended.
      }
    }
    if (read === controller) read = undefined;
    if (!stopped && !connected && watched.size) poll();
  }
  function poll() {
    if (!fallback && !read && watched.size) fallback = setTimeout(snapshot, 1000);
  }

  function sync() {
    if (scheduled || stopped) return;
    if (!connected) return poll();
    scheduled = true;
    queueMicrotask(async () => {
      scheduled = false;
      if (stopped || !connected) return;
      const watch = [...watched.keys()];
      const cursors: Record<string, string> = {};
      try {
        for (const id of watch) {
          const cursor = sessionStorage.getItem(cursorKey(id));
          if (cursor) cursors[id] = cursor;
        }
      } catch {}
      subscription?.abort();
      const controller = new AbortController();
      subscription = controller;
      try {
        const response = await fetch('/api/events', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ streamId, watch, cursors, revision: ++revision }),
          signal: screenSignal(controller.signal, 5000)
        });
        if (!response.ok) throw Error('Subscription unavailable');
      } catch {
        if (!controller.signal.aborted) lost();
      }
    });
  }
  function lost() {
    if (stopped || !source) return;
    source.close();
    source = undefined;
    subscription?.abort();
    permitSnapshot = undefined;
    connected = false;
    dashboardEvents.dispatchEvent(new Event('error'));
    poll();
    retry = setTimeout(connect, 1000);
  }
  function connect() {
    if (stopped) return;
    if (typeof EventSource === 'undefined') return poll();
    streamId = crypto.randomUUID();
    const current = new EventSource('/api/events?id=' + streamId);
    source = current;
    current.onopen = () => {
      if (source !== current) return;
      connected = true;
      clearTimeout(fallback);
      fallback = undefined;
      read?.abort();
      if (watched.size) sync();
      dashboardEvents.dispatchEvent(new Event('open'));
    };
    current.onerror = () => {
      if (source === current) lost();
    };
    for (const name of ['kept', 'chat', 'model', 'awake', 'permits']) {
      current.addEventListener(name, (e) => {
        if (source !== current) return;
        const data = (e as MessageEvent<string>).data;
        if (name === 'permits') permitSnapshot = data;
        dashboardEvents.dispatchEvent(new MessageEvent(name, { data }));
      });
    }
    current.addEventListener('progress', (e) => {
      if (source !== current) return;
      const { chatId, view, cursor } = JSON.parse((e as MessageEvent).data);
      const listener = watched.get(chatId);
      if (!listener) return;
      listener.view(view);
      if (cursor) {
        try {
          sessionStorage.setItem(cursorKey(chatId), cursor);
        } catch {}
      }
    });
    current.addEventListener('progress-end', (e) => {
      if (source === current) finish(JSON.parse((e as MessageEvent).data).chatId);
    });
  }

  changed = sync;
  connect();
  return () => {
    stopped = true;
    permitSnapshot = undefined;
    changed = undefined;
    clearTimeout(retry);
    clearTimeout(fallback);
    read?.abort();
    subscription?.abort();
    source?.close();
    source = undefined;
  };
}
