import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { Action, AlertMode, AlertRoute, Peer, Permit, Result } from '@uuli/remote-protocol';
import { watchSavedReplies } from '../chats.ts';
import { record } from '../diagnostics.ts';
import {
  alertDelivery,
  alertMode,
  pairing,
  registerMode,
  markReplyRead,
  revokeAlerts,
  runMuted,
  preference
} from './inbox.ts';
import { assertActive } from './ledger.ts';

// A visible answer in the focused local window cancels the matching alert,
// even if the phone was asleep when the answer was written.
const localReads = new Set<(id: string) => void>();
export async function replySeen(id: string) {
  for (const accept of localReads) accept(id);
  await markReplyRead(id);
}

type Kind = 'approval' | 'reply';
type Item = { chatId: string; item: string; kind: Kind; queued?: number };
const lifetime = (kind: Kind) => (kind === 'reply' ? 900000 : 300000);
const remaining = (e: Item) =>
  lifetime(e.kind) - Math.max(0, Date.now() - (e.queued ?? Date.now()));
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
    kind: Kind | 'reminder',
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

  const groups = new Map<string, { group: string; sounded: number; expires: number }>();
  const seen = new Map<string, number>();
  function markSeen(item: string) {
    seen.set(item, Date.now() + 120000);
    if (seen.size > 2048) seen.delete(seen.keys().next().value!);
  }
  localReads.add(markSeen);
  const changes = new Map<string, number>();
  let current = new Set<string>();
  let closed = false;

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

    for (const [key, g] of groups) if (g.expires <= now) groups.delete(key);
  }
  const eligible = (mode: AlertMode, kind: Kind) =>
    mode !== 'off' && (kind === 'approval' || mode !== 'decisions');
  // Seeing a card only quiets that device. A read answer clears every Inbox.
  function read(id: string, item: string) {
    return seen.has(item) || seen.has(id + ':' + item);
  }
  async function valid(event: Item, id: string) {
    if (
      remaining(event) <= 0 ||
      read(id, event.item) ||
      !(await visible([event.chatId])).has(event.chatId)
    )
      return false;
    if (event.kind === 'approval')
      return (await cards()).some((c) => c.chatId === event.chatId && c.approvalId === event.item);
    const { rows } = await (
      await memory()
    ).db.query(
      "select 1 from chat_messages where id=$1 and chat_id=$2 and role='uuli' and inbox_unread and not failed",
      [event.item, event.chatId]
    );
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
    const delivery = event && (await alertDelivery(peer, transport.peers(), event.kind));
    if (!event || delivery?.mode !== expected || (await runMuted(event.chatId))) {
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
    if (remaining(event) < 1000 || read(id, event.item)) return;
    const now = Date.now(),
      handle = randomUUID();
    const group = groups.get(thread) ?? { group: randomUUID(), sounded: 0, expires: 0 };
    const quiet =
      delivery.quiet ||
      (event.kind === 'approval' && group.sounded > 0 && now - group.sounded < 60000);
    group.expires = now + 3600000;
    if (!quiet) group.sounded = now;
    groups.set(thread, group);
    // Persist the route before any external delivery. A restart never sends a
    // second copy of a notification that may already be on the lock screen.
    const { rows: claimed } = await (
      await memory()
    ).db.query(
      'update phone_alerts set handle=$3,sent_at=now() where pairing=$1 and item=$2 and not retired and handle is null returning handle',
      [pairing(peer), event.item, handle]
    );
    if (!claimed.length || !active(peer) || read(id, event.item) || remaining(event) < 1000) return;
    try {
      const selected = event;
      await transport.send(
        id,
        event.kind,
        { handle, quiet, group: group.group, ttl: Math.floor(remaining(event) / 1000) },
        async () => {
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
          if (
            !raw ||
            /password|api[_ -]?key|bearer |secret|token|https?:|[a-z0-9_-]{32}/i.test(raw)
          )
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
            title:
              clean(rows[0].name || 'Uuli', 24) + (approval ? ' needs your input' : ' replied'),
            body
          };
        }
      );
      record('phone.action', { operation: 'push', outcome: 'ok' });
    } catch {
      // A lost acknowledgement may follow a successful delivery. Keep the route.
      if (!quiet && group.sounded === now) group.sounded = 0;
      failure();
    }
  }
  async function schedule(peer: Peer, event: Item) {
    const generation = changes.get(peer.deviceId);
    const choice = await alertMode(peer);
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
    if (!rows.length || !active(peer) || generation !== changes.get(peer.deviceId)) return;
    if (event.queued === undefined) {
      const db = (await memory()).db;
      const result = await db.query(
        'insert into phone_alerts(device,pairing,item,chat_id,kind) values($1,$2,$3,$4,$5) on conflict do nothing returning item',
        [peer.deviceId, pairing(peer), event.item, event.chatId, event.kind]
      );
      if (!result.rows.length) return;
      event = { ...event, queued: Date.now() };
    }
    if (!active(peer) || generation !== changes.get(peer.deviceId) || remaining(event) < 1000)
      return;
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
    const grace =
      event.kind === 'approval' ? delay.decision : grouped && parent ? delay.workers : delay.reply;
    const ms = Math.max(0, grace - (Date.now() - event.queued!));
    transport.trace?.(peer.deviceId, event.kind + ' queued ' + ms + 'ms');
    const timer = setTimeout(() => {
      pending.delete(key);
      void deliver(peer, events, thread, choice)
        .finally(async () => {
          if (!active(peer)) return;
          await (
            await memory()
          ).db.query(
            'update phone_alerts set retired=true where pairing=$1 and item=any($2::text[]) and handle is null',
            [pairing(peer), events.map((e) => e.item)]
          );
        })
        .catch(failure);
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
    changes.set(id, (changes.get(id) ?? 0) + 1);
    for (const key of groups.keys()) if (key.startsWith(id + ':')) groups.delete(key);
  }
  return {
    async resume() {
      const db = (await memory()).db;
      if (!ready() || closed) return;
      const peers = transport.peers().filter(active);
      await db.query(
        `delete from phone_alerts where
        pairing<>all($1::text[]) or coalesce(sent_at,queued_at)<now()-interval '2 days'
        or (handle is null and (chat_id is null or retired or queued_at<=now()-
          case when kind='reply' then interval '15 minutes' else interval '5 minutes' end))`,
        [peers.map(pairing)]
      );
      const permits = await cards();
      current = new Set(permits.map((p) => p.approvalId));
      for (const peer of peers) {
        const { rows } = await db.query<Item & { queuedAt: Date }>(
          `select chat_id as "chatId",kind,item,queued_at as "queuedAt" from phone_alerts
          where pairing=$1 and handle is null and not retired and chat_id is not null order by queued_at`,
          [pairing(peer)]
        );
        for (const row of rows) {
          const event = { ...row, queued: new Date(row.queuedAt).getTime() };
          if (await valid(event, peer.deviceId)) await schedule(peer, event);
        }
      }
    },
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
        if (
          action.refresh &&
          (await preference(id))?.pairing === pairing(peer) &&
          (await alertMode(peer)) !== action.mode
        )
          throw Error();
        const previous = await alertMode(peer);
        if (action.mode === 'off') await registerMode(peer, 'off', false);
        if (!active(peer)) throw Error();
        if (action.mode !== previous) {
          clear(id);
          await mem.db.query(
            'update phone_alerts set retired=true where pairing=$1 and (handle is null or $2)',
            [pairing(peer), action.mode === 'off']
          );
        }
        await transport.sandbox?.register(id, action.sandboxToken, action.previewKey);
        if (!active(peer)) throw Error();
        if (action.mode !== 'off') await registerMode(peer, action.mode, !!action.previewKey);
        return {};
      }
      if (action.type === 'alerts.seen') {
        markSeen(id + ':' + action.item);
        return {};
      }
      const {
        rows: [route]
      } = await (
        await memory()
      ).db.query<Item & { device: string }>(
        `select device,kind,chat_id as "chatId",item from phone_alerts where pairing=$1 and handle=$2
          and not retired and chat_id is not null and sent_at>now()-interval '1 day'`,
        [pairing(peer), action.handle]
      );
      if (!route || route.device !== id || !(await visible([route.chatId])).has(route.chatId))
        return {};
      if (route.kind === 'approval') {
        if (
          !(await cards()).some(
            (card) => card.chatId === route.chatId && card.approvalId === route.item
          )
        )
          return {};
      } else if (!(await valid(route, id))) return {};
      return { chatId: route.chatId, alertItem: route.item };
    },
    forget(id: string) {
      void transport.sandbox?.register(id).catch(failure);
      clear(id);
      void revokeAlerts(id).catch(failure);
    },
    close() {
      closed = true;
      localReads.delete(markSeen);
      off();
      for (const key of pending.keys()) drop(key);
      groups.clear();

      seen.clear();
    }
  };
}
