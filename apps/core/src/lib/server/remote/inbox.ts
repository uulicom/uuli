import { createHash } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { Action, AlertMode, AlertSettings, Inbox, Peer, Permit } from '@uuli/remote-protocol';
import { z } from 'zod';
import { markedPrivate } from '../chat-privacy.ts';

// Only IDs and clocks are durable. The chat, message and live approval remain
// authoritative. A route is a pointer for one pairing, never a permission.
export const pairing = (p: Peer) =>
  createHash('sha256')
    .update(JSON.stringify([p.deviceId, p.identityPubKey, p.dhPubKey]))
    .digest('hex');
const settingsKey = 'phone-alert-schedule';
const modeKey = (id: string) => 'phone-alerts-staging-' + id;
const listeners = new Set<() => void>();
export function watchInbox(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function inboxChanged() {
  for (const listener of listeners) listener();
}

const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const quietHours = z
  .strictObject({ start: clock, end: clock })
  .refine((h) => h.start !== h.end)
  .nullable();
export const alertChanges = [
  z.strictObject({ type: z.literal('alerts.pause'), paused: z.boolean() }),
  z.strictObject({ type: z.literal('alerts.quiet'), hours: quietHours }),
  z.strictObject({
    type: z.literal('alerts.mute'),
    chatId: z.uuid(),
    runId: z.uuid(),
    muted: z.boolean()
  })
] as const;
type Preference = { mode: AlertMode; pairing: string; previews: boolean };
type Schedule = Omit<AlertSettings, 'zone'> & { primary?: string };
export async function schedule() {
  const value = await (await memory()).getSetting<Schedule>(settingsKey);
  return {
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    quiet: value?.quiet ?? null,
    pausedUntil: (value?.pausedUntil ?? 0) > Date.now() ? value!.pausedUntil : 0,
    primary: value?.primary
  };
}
export function quietNow(
  schedule: Pick<AlertSettings, 'quiet' | 'pausedUntil'>,
  time = new Date()
) {
  if (time.getTime() < schedule.pausedUntil) return true;
  if (!schedule.quiet) return false;
  const { start, end } = schedule.quiet;
  const local = [time.getHours(), time.getMinutes()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
  return start < end ? local >= start && local < end : local >= start || local < end;
}
export async function preference(id: string): Promise<Preference | undefined> {
  const pref = await (await memory()).getSetting<Preference | AlertMode>(modeKey(id));
  // Old preferences did not bind consent to keys. Re-register on verified reconnect.
  return pref && typeof pref === 'object' ? pref : undefined;
}
export async function alertMode(peer: Peer): Promise<AlertMode> {
  const pref = await preference(peer.deviceId);
  return pref?.pairing === pairing(peer) ? pref.mode : 'off';
}
export async function registerMode(peer: Peer, mode: AlertMode, previews: boolean) {
  await (
    await memory()
  ).setSetting(modeKey(peer.deviceId), { mode, pairing: pairing(peer), previews });
  inboxChanged();
}
export async function revokeAlerts(id: string) {
  const mem = await memory();
  await mem.setSetting(modeKey(id), 'off');
  await mem.db.query('delete from phone_alerts where device=$1', [id]);
  inboxChanged();
}
export async function enabledDevices(peers: Peer[]) {
  const choices = await Promise.all(
    peers.map(async (p) => ({ peer: p, mode: await alertMode(p) }))
  );
  return choices
    .filter((c) => c.mode !== 'off')
    .sort((a, b) => a.peer.deviceId.localeCompare(b.peer.deviceId));
}
export async function setPrimary(key: string) {
  await (await memory()).mergeSetting(settingsKey, { primary: key });
  inboxChanged();
}
export async function alertDelivery(
  peer: Peer,
  peers: Peer[],
  kind: 'approval' | 'reply' | 'reminder'
) {
  const prefs = await schedule();
  if (quietNow(prefs)) return;
  const devices = await enabledDevices(peers);
  const current = devices.find((d) => pairing(d.peer) === pairing(peer));
  if (!current || (kind === 'reply' && current.mode === 'decisions')) return;
  const primary = devices.find((d) => pairing(d.peer) === prefs.primary) ?? devices[0];
  return { quiet: primary !== current, mode: current.mode };
}
export async function unread() {
  const { rows } = await (
    await memory()
  ).db.query<{ id: string; title_private: boolean | null; item: string; count: number }>(
    `select c.id,c.title_private,(array_agg(m.id order by m.created_at,m.id))[1] as item,
       count(*)::int as count from chat_messages m join chats c on c.id=m.chat_id
       where m.inbox_unread and c.archived_at is null and m.role='uuli' and not m.failed
       group by c.id order by max(m.created_at) desc`
  );
  const hidden = await markedPrivate(rows);
  const all = rows.filter((r) => !hidden.has(r.id));
  return {
    total: all.reduce((n, r) => n + r.count, 0),
    replies: all.slice(0, 200).map(({ id, item, count }) => ({ chatId: id, item, count }))
  };
}
export async function markReplyRead(item: string) {
  const { rows } = await (
    await memory()
  ).db.query(
    'update chat_messages set inbox_unread=false where id=$1 and inbox_unread returning id',
    [item]
  );
  if (rows.length) inboxChanged();
}
export async function activeRuns() {
  const { rows } = await (
    await memory()
  ).db.query<{
    id: string;
    title_private: boolean | null;
    run: string;
    muted: boolean;
    parent: string;
  }>(
    `select distinct c.id,c.title_private,r.id as run,r.alerts_muted as muted,r.parent_chat_id as parent
     from workflow_runs r join chats c on (c.id=r.parent_chat_id or c.id in
       (select child_chat_id from workflow_tasks t where t.run_id=r.id))
     where r.status not in ('failed','cancelled','completed') and c.archived_at is null`
  );
  const hidden = await markedPrivate(rows);
  return rows
    .filter((r) => !hidden.has(r.id) && !hidden.has(r.parent))
    .map((r) => ({ chatId: r.id, runId: r.run, muted: r.muted }));
}
export async function runMuted(chatId: string) {
  const { rows } = await (
    await memory()
  ).db.query(
    `select 1 from workflow_runs r where r.alerts_muted and (
       exists(select 1 from workflow_tasks t where t.run_id=r.id and t.child_chat_id=$1)
       or (r.parent_chat_id=$1 and r.status not in ('completed','failed','cancelled')
        and not exists(select 1 from workflow_runs other where other.parent_chat_id=$1
          and other.status not in ('completed','failed','cancelled') and not other.alerts_muted))) limit 1`,
    [chatId]
  );
  return !!rows.length;
}
export async function changeAlerts(
  action: Extract<Action, { type: 'alerts.pause' | 'alerts.quiet' | 'alerts.mute' }>,
  live = () => true
) {
  const mem = await memory();
  if (!live()) throw Error();
  if (action.type === 'alerts.mute') {
    const runs = await activeRuns();
    if (!live() || !runs.some((r) => r.runId === action.runId && r.chatId === action.chatId))
      throw Error();
    const { rows } = await mem.db.query(
      "update workflow_runs set alerts_muted=$1 where id=$2 and status not in ('failed','cancelled','completed') returning id",
      [action.muted, action.runId]
    );
    if (!rows.length) throw Error();
  } else if (action.type === 'alerts.quiet') {
    await mem.mergeSetting(settingsKey, { quiet: action.hours });
  } else {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(8, 0, 0, 0);
    await mem.mergeSetting(settingsKey, { pausedUntil: action.paused ? tomorrow.getTime() : 0 });
  }
  inboxChanged();
}

export async function inbox(
  peer: Peer,
  peers: Peer[],
  permits: Permit[],
  visible: (ids: string[]) => Promise<Set<string>>
): Promise<Inbox> {
  const mem = await memory();
  const key = pairing(peer);
  const { rows } = await mem.db.query<{
    item: string;
    handle: string;
    id: string | null;
    kind: string;
    retired: boolean;
    unread: boolean;
  }>(
    `select a.item,a.handle,a.chat_id as id,a.kind,
      (a.retired or a.sent_at <= now()-interval '1 day') as retired,m.inbox_unread as unread
      from phone_alerts a left join chat_messages m on m.id=a.item and m.chat_id=a.chat_id
      where pairing=$1 and handle is not null order by sent_at desc limit 512`,
    [key]
  );
  const allowed = await visible(rows.flatMap((r) => (r.id ? [r.id] : [])));
  const handles: string[] = [],
    retired: string[] = [];
  for (const row of rows) {
    const current =
      !row.retired &&
      row.id &&
      allowed.has(row.id) &&
      (row.kind === 'reply'
        ? row.unread
        : permits.some((p) => p.approvalId === row.item && p.chatId === row.id));
    (current ? handles : retired).push(row.handle);
  }
  if (retired.length)
    await mem.db.query(
      'update phone_alerts set retired=true where pairing=$1 and handle=any($2::text[]) and not retired',
      [key, retired]
    );
  const { primary, ...settings } = await schedule();
  const devices = await enabledDevices(peers);
  const first = devices.find((d) => pairing(d.peer) === primary) ?? devices[0];
  const pref = await preference(peer.deviceId);
  return {
    ...settings,
    mode: pref?.pairing === key ? pref.mode : undefined,
    ...(await unread()),
    runs: (await activeRuns()).slice(0, 180),
    handles,
    retired,
    primary: !!first && pairing(first.peer) === key,
    devices: devices.length
  };
}

export const desktopAlertChoice = z.discriminatedUnion('type', [
  ...alertChanges,
  z.strictObject({ type: z.literal('settings') }),
  z.strictObject({ type: z.literal('runs') }),
  z.strictObject({ type: z.literal('unread') }),
  z.strictObject({ type: z.literal('primary'), deviceId: z.uuid() }),
  z.strictObject({
    type: z.literal('mode'),
    deviceId: z.uuid(),
    mode: z.enum(['grouped', 'decisions', 'all', 'off'])
  })
]);
export type DesktopAlertChoice = z.output<typeof desktopAlertChoice>;
export async function desktopAlerts(peers: Peer[], action: DesktopAlertChoice) {
  if (action.type === 'unread') return { unread: await unread() };
  if (action.type === 'runs') return { runs: await activeRuns() };
  if (action.type === 'mode' || action.type === 'primary') {
    const peer = peers.find((p) => p.deviceId === action.deviceId);
    const pref = await preference(action.deviceId);
    // A desktop can never turn on a phone that has not granted permission.
    if (!peer || !pref || pref.pairing !== pairing(peer) || pref.mode === 'off') throw Error();
    if (action.type === 'primary') await setPrimary(pref.pairing);
    else {
      await registerMode(peer, action.mode, action.mode !== 'off' && pref.previews);
      if (action.mode === 'off')
        await (
          await memory()
        ).db.query('update phone_alerts set retired=true where pairing=$1', [pref.pairing]);
    }
  } else if (action.type !== 'settings') {
    await changeAlerts(action);
    if (action.type === 'alerts.mute') return { runs: await activeRuns() };
  }
  const { primary, ...data } = await schedule();
  const enabled = await enabledDevices(peers);
  const first = enabled.find((d) => pairing(d.peer) === primary) ?? enabled[0];
  const phones = await Promise.all(
    peers.map(async (p) => {
      const pref = await preference(p.deviceId);
      const match = pref?.pairing === pairing(p);
      return {
        id: p.deviceId,
        label: p.label,
        mode: match ? pref.mode : ('off' as const),
        previews: match && pref.previews
      };
    })
  );
  return { settings: { ...data, phones, primary: first?.peer.deviceId } };
}
