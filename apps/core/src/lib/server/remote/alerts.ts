import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { Action, AlertMode, AlertRoute, Peer, Permit, Result } from '@uuli/remote-protocol';
import { watchSavedReplies } from '../chats.ts';
import { record } from '../diagnostics.ts';
import { assertActive } from './ledger.ts';

// A visible answer in the focused local window cancels the matching alert,
// even if the phone was asleep when the answer was written.
const localReads = new Set<(id: string) => void>();
export function replySeen(id: string) {
  for (const accept of localReads) accept(id);
}

type Kind = 'approval' | 'reply';
type Item = { chatId: string; item: string; kind: Kind };
export type AlertTransport = {
  peers: () => Peer[];
  trace?: (id: string, label: string) => void;
  sandbox?: {
    test: (id: string) => Promise<void>;
    register: (id: string, token?: string, previewKey?: string) => Promise<void>;
    track: (id: string, token: string) => void;
    update: (id: string, approvals: number | null) => Promise<void>;
  };
  send: (
    id: string,
    kind: Kind,
    route: AlertRoute,
    preview?: () => Promise<{ title: string; body: string } | undefined>
  ) => Promise<void>;
};

export function mobileAlerts(
  transport: AlertTransport,
  ready: (p?: Peer) => boolean,
  visible: (ids: string[]) => Promise<Set<string>>,
  cards: () => Promise<Permit[]>,
  delay = { decision: 2000, reply: 3000, workers: 15000 }
) {
  const pending = new Map<
    string,
    { events: Item[]; timer: ReturnType<typeof setTimeout>; device: string }
  >();
  const routes = new Map<string, Item & { device: string; expires: number }>();
  const groups = new Map<string, { group: string; sounded: number; expires: number }>();
  const seen = new Map<string, number>();
  function markSeen(item: string) {
    seen.set(item, Date.now() + 120000);
    if (seen.size > 2048) seen.delete(seen.keys().next().value!);
  }
  localReads.add(markSeen);
  const modes = new Map<string, AlertMode>();
  let current = new Set<string>();
  let closed = false;
  const name = (id: string) => 'phone-alerts-staging-' + id;
  const failure = () => record('phone.action', { operation: 'push', outcome: 'failed' }, 'warn');
  const active = (peer: Peer) => !closed && ready(peer);
  const drop = (key: string) => {
    const batch = pending.get(key);
    if (batch) clearTimeout(batch.timer);
    pending.delete(key);
  };
  function prune() {
    const now = Date.now();
    for (const [key, t] of seen) if (t <= now) seen.delete(key);
    for (const [key, r] of routes) if (r.expires <= now) routes.delete(key);
    for (const [key, g] of groups) if (g.expires <= now) groups.delete(key);
  }
  async function mode(peer: Peer) {
    const id = peer.deviceId;
    if (!modes.has(id)) {
      const value = await (await memory()).getSetting<AlertMode>(name(id));
      if (!modes.has(id)) modes.set(id, value ?? 'off');
    }
    return modes.get(id)!;
  }
  const eligible = (mode: AlertMode, kind: Kind) =>
    mode !== 'off' && (kind === 'approval' || mode !== 'decisions');
  // A different paired phone seeing the event is not a read on this device.
  function read(id: string, item: string) {
    return seen.has(item) || seen.has(id + ':' + item);
  }
  async function valid(event: Item, id: string) {
    if (read(id, event.item) || !(await visible([event.chatId])).has(event.chatId)) return false;
    if (event.kind === 'approval')
      return (await cards()).some((c) => c.chatId === event.chatId && c.approvalId === event.item);
    const { rows } = await (
      await memory()
    ).db.query("select 1 from chat_messages where id=$1 and chat_id=$2 and role='uuli'", [
      event.item,
      event.chatId
    ]);
    return rows.length > 0;
  }
  async function deliver(peer: Peer, events: Item[], thread: string, expected: AlertMode) {
    if (!active(peer)) return;
    prune();
    const id = peer.deviceId;
    // Prefer a parent summary. Fall back to the newest unread worker result.
    let event: Item | undefined;
    for (const entry of events.slice().reverse())
      if (await valid(entry, id)) {
        event = entry;
        break;
      }
    if (!event || (await mode(peer)) !== expected) {
      transport.trace?.(
        id,
        events.some((e) => seen.has(e.item))
          ? 'suppressed: desktop read'
          : events.some((e) => read(id, e.item))
            ? 'suppressed: phone read'
            : 'no longer eligible'
      );
      return;
    }
    await assertActive(() => active(peer));
    if (read(id, event.item) || modes.get(id) !== expected) return;
    const now = Date.now(),
      handle = randomUUID();
    const group = groups.get(thread) ?? { group: randomUUID(), sounded: 0, expires: 0 };
    const quiet = event.kind === 'approval' && group.sounded > 0 && now - group.sounded < 60000;
    group.expires = now + 3600000;
    if (!quiet) group.sounded = now;
    groups.set(thread, group);
    routes.set(handle, { ...event, device: id, expires: now + 86400000 });
    if (routes.size > 1024) routes.delete(routes.keys().next().value!);
    try {
      const selected = event;
      await transport.send(id, event.kind, { handle, quiet, group: group.group }, async () => {
        const { rows } = await (
          await memory()
        ).db.query<{ name: string | null; text: string | null }>(
          `select a.name, left(m.text, 500) as text from chats c
           left join agents a on c.context = 'agent:' || a.id::text and a.deleted_at is null
           left join chat_messages m on m.chat_id=c.id and m.id::text=$2 and m.role='uuli' and not m.failed
           where c.id=$1 and c.archived_at is null`,
          [selected.chatId, selected.item]
        );
        if (!rows.length) return;
        const approval = selected.kind === 'approval';
        const card = approval
          ? (await cards()).find(
              (c) => c.approvalId === selected.item && c.chatId === selected.chatId
            )
          : undefined;
        const raw = approval ? card?.questions?.[0]?.question || card?.title : rows[0].text;
        if (!raw || /password|api[_ -]?key|bearer |secret|token|https?:|[a-z0-9_-]{32}/i.test(raw))
          return;
        const clean = (s: string, n: number) =>
          Array.from(
            s
              .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
              .replace(/[*#]/g, '')
              .trim()
          )
            .slice(0, n)
            .join('');
        const body = clean(raw.split('`')[0], 135);
        if (!body) return;
        return {
          title: clean(rows[0].name || 'Uuli', 24) + (approval ? ' needs your input' : ' replied'),
          body
        };
      });
      record('phone.action', { operation: 'push', outcome: 'ok' });
    } catch {
      routes.delete(handle);
      if (!quiet && group.sounded === now) group.sounded = 0;
      failure();
    }
  }
  async function schedule(peer: Peer, event: Item) {
    const choice = await mode(peer);
    if (!eligible(choice, event.kind) || !active(peer)) {
      transport.trace?.(
        peer.deviceId,
        event.kind + ' skipped: ' + (active(peer) ? 'preference' : 'inactive')
      );
      return;
    }
    const { rows } = await (
      await memory()
    ).db.query<{ context: string | null }>(
      'select context from chats where id=$1 and archived_at is null',
      [event.chatId]
    );
    if (!rows.length || !active(peer) || modes.get(peer.deviceId) !== choice) return;
    const ctx = rows[0].context;
    const parent = ctx?.startsWith('handoff:') ? ctx.slice(8) : undefined;
    const thread = peer.deviceId + ':' + (parent || event.chatId) + ':' + event.kind;
    const grouped = choice === 'grouped' && event.kind === 'reply';
    const key = grouped ? thread : thread + ':' + event.item;
    const previous = pending.get(key);
    const events = previous?.events ?? [];
    if (events.some((e) => e.item === event.item)) return;
    events.push(event);
    if (previous && parent) return;
    drop(key);
    const ms =
      event.kind === 'approval' ? delay.decision : grouped && parent ? delay.workers : delay.reply;
    transport.trace?.(peer.deviceId, event.kind + ' queued ' + ms + 'ms');
    const timer = setTimeout(() => {
      pending.delete(key);
      void deliver(peer, events, thread, choice).catch(failure);
    }, ms);
    timer.unref();
    pending.set(key, { timer, events, device: peer.deviceId });
  }
  function queue(event: Item) {
    if (closed) return;
    for (const peer of transport.peers())
      if (active(peer)) void schedule(peer, event).catch(failure);
  }
  const off = watchSavedReplies((chatId, item) => queue({ chatId, item, kind: 'reply' }));
  function clear(id: string) {
    for (const [key, value] of pending) if (value.device === id) drop(key);
    for (const [key, value] of routes) if (value.device === id) routes.delete(key);
    for (const key of groups.keys()) if (key.startsWith(id + ':')) groups.delete(key);
  }
  return {
    update(permits: Permit[]) {
      for (const card of permits)
        if (!current.has(card.approvalId))
          queue({ kind: 'approval', chatId: card.chatId, item: card.approvalId });
      current = new Set(permits.map((c) => c.approvalId));
    },
    async action(
      peer: Peer,
      action: Extract<Action, { type: 'alerts.set' | 'alerts.open' | 'alerts.seen' }>
    ): Promise<Result> {
      const id = peer.deviceId;
      prune();
      if (action.type === 'alerts.set') {
        if (action.previewKey && !action.sandboxToken) throw Error();
        if (action.sandboxToken && (!transport.sandbox || action.mode === 'off')) throw Error();
        const mem = await memory();
        await assertActive(() => active(peer));
        await mem.setSetting(name(id), action.mode);
        if (!active(peer)) throw Error();
        if (action.mode !== modes.get(id)) clear(id);
        if (action.mode === 'off') modes.set(id, 'off');
        await transport.sandbox?.register(id, action.sandboxToken, action.previewKey);
        if (!active(peer)) throw Error();
        modes.set(id, action.mode);
        return {};
      }
      if (action.type === 'alerts.seen') {
        markSeen(id + ':' + action.item);
        return {};
      }
      const route = routes.get(action.handle);
      if (!route || route.device !== id || !(await visible([route.chatId])).has(route.chatId))
        return {};
      if (route.kind === 'approval' && !(await cards()).some((c) => c.approvalId === route.item))
        return {};
      return { chatId: route.chatId, alertItem: route.item };
    },
    forget(id: string) {
      void transport.sandbox?.register(id).catch(failure);
      clear(id);
      modes.set(id, 'off');
      void memory()
        .then((m) => m.setSetting(name(id), 'off'))
        .catch(failure);
    },
    close() {
      closed = true;
      localReads.delete(markSeen);
      off();
      for (const key of pending.keys()) drop(key);
      groups.clear();
      routes.clear();
      seen.clear();
    }
  };
}
