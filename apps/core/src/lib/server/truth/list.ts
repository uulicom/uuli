// The list as the user's own screens show it (docs/decisions/2026-12-07_one-truth-layer.md): each
// row as it stands after settling, and every slot left open said as a question with its sides.
// Home, Your list and `/api/keepers` read here, never the keepers table on their own.
import {
  dateWords,
  type ClaimId,
  type Day,
  type JsonValue,
  type Slot,
  type SlotValues,
  type SubjectId
} from '@uuli/contract';
import { memory } from '@uuli/memory';
import { aboutKey } from '../reads/key.ts';
import type { Keeper } from '../watch/keepers.ts';
import { items, type ItemNow, type TruthRead } from './now.ts';
import type { Side, SlotNow } from './settle.ts';

/** One value an open slot could take, as the screen says it, and who gave it. */
export interface AskSide {
  value: JsonValue | null;
  /** The value in words: "Thu 10 Dec, 10:20 AM", "done", "not going". */
  label: string;
  /** Who gave it: "You told Uuli", "Your calendar", "Your list", "They said". */
  by: string;
  claim: ClaimId | null;
}

/**
 * A slot `settle` left open: the screen shows every side and asks. `yesNo` slots (whether it is
 * on, going or done) ask Yes / It moved / Forget it; the others offer each value and Forget it.
 */
export interface SlotAsk {
  subject: SubjectId;
  slot: Slot;
  yesNo: boolean;
  sides: AskSide[];
}

/** A list row as it stands: the row's own fields, with what settling decided laid over them. */
export type KeeperNow = Keeper & {
  /** The item's subject id, `item:<id>`, as every press and cite names it. */
  subject: `item:${string}`;
  /** The item in the user's own terms, when they gave one. */
  summary: string | null;
  /** The slots left open, each with its sides. Empty when everything settled. */
  asks: SlotAsk[];
};

/** Slots whose question is whether, not what. */
const YES_NO: readonly Slot[] = ['event.on', 'event.attending', 'item.status'];

/** Who gave a side, in the user's words. */
function sideBy(s: Side): string {
  if (s.source === 'you') return 'You told Uuli';
  if (s.source === 'calendar') return 'Your calendar';
  if (s.source === 'record') return 'Tasks';
  return 'They said';
}

/** A slot's value in words, for a button. */
export function valueWords(slot: Slot, value: JsonValue | null, now = new Date()): string {
  if (value === null) return 'nothing';
  switch (slot) {
    case 'event.start': {
      const v = value as SlotValues['event.start'];
      return 'day' in v ? dateWords({ day: v.day }, now) : dateWords({ at: v.at }, now);
    }
    case 'item.due': {
      const v = value as SlotValues['item.due'];
      return v.due ? dateWords(v.due, now) : 'no date';
    }
    case 'event.on':
      return (value as SlotValues['event.on']).on ? 'on' : 'cancelled';
    case 'event.attending':
      return (value as SlotValues['event.attending']).going ? 'going' : 'not going';
    case 'item.status': {
      const s = (value as SlotValues['item.status']).status;
      return s === 'open' ? 'still open' : s;
    }
    case 'item.owner': {
      const o = (value as SlotValues['item.owner']).owner;
      return o === 'you' ? 'you do it' : 'they do it';
    }
    case 'event.place':
      return (value as SlotValues['event.place']).place;
    case 'item.summary':
      return (value as SlotValues['item.summary']).summary;
    default:
      return JSON.stringify(value);
  }
}

/** The open slots of one subject as questions with their sides. */
export function asksOf(
  subject: SubjectId,
  slots: Partial<Record<Slot, SlotNow>>,
  now = new Date()
): SlotAsk[] {
  return (Object.values(slots) as SlotNow[])
    .filter((s) => s.contested && s.sides.length > 1)
    .map((s) => ({
      subject,
      slot: s.slot,
      yesNo: YES_NO.includes(s.slot),
      sides: s.sides.map((x) => ({
        value: x.value,
        label: valueWords(s.slot, x.value, now),
        by: sideBy(x),
        claim: x.claim ?? null
      }))
    }));
}

/** A read made for the item as it was: its key names another date or wording. One with no key is kept. */
const stale = (
  k: Pick<Keeper, 'about' | 'about_key' | 'kind' | 'title' | 'detail' | 'who' | 'due' | 'due_day'>
) => !!k.about && !!k.about_key && k.about_key !== aboutKey(k);

/**
 * A row with its settled item laid over it. Uuli's read of it (`about`) shows only while it was
 * made from the item as it stands now (`aboutKey`): a read from before a move says the old date.
 */
function overlay(row: Keeper, it: ItemNow | undefined, now: Date): KeeperNow {
  const subject = `item:${row.id}` as const;
  const fresh = (k: Keeper): Keeper => (stale(k) ? { ...k, about: null } : k);
  if (!it) return { ...fresh(row), subject, summary: null, asks: [] };
  const due = it.due;
  const status =
    it.status === 'open' && row.status === 'maybe-changed' ? 'maybe-changed' : it.status;
  return {
    ...fresh({
      ...row,
      due: due && 'at' in due ? due.at : null,
      due_day: due && 'day' in due ? due.day : null
    }),
    status,
    committed: it.owner === null ? row.committed : it.owner === 'you',
    subject,
    summary: it.summary,
    asks: asksOf(subject, it.slots, now)
  };
}

/**
 * Which rows a screen asks for: the open list, everything, what is closed, rows by id, or what
 * one day holds (found, or due as it stands, between `from` and `to`, or on `day`), less what was
 * put away.
 */
export type ListQuery =
  | { status: 'open' | 'all' | 'done'; unsure?: true }
  | { ids: string[] }
  | { during: { from: Date; to: Date; day: Day } };

/** When a row falls, for ordering: its due's start, or none. */
const fallsAt = (k: Keeper): number | null =>
  k.due
    ? new Date(k.due).getTime()
    : k.due_day
      ? new Date(`${String(k.due_day).slice(0, 10)}T00:00:00`).getTime()
      : null;

/** The list's order: asked again first, then dated before undated, soonest first, newest found. */
function listOrder(a: Keeper, b: Keeper): number {
  if (a.ask_again !== b.ask_again) return a.ask_again ? -1 : 1;
  const [x, y] = [fallsAt(a), fallsAt(b)];
  if ((x === null) !== (y === null)) return x === null ? 1 : -1;
  if (x !== null && y !== null && x !== y) return x - y;
  return new Date(b.found).getTime() - new Date(a.found).getTime();
}

const isOpen = (s: Keeper['status']) => s === 'open' || s === 'maybe-changed';

/** Whether a row as it stands was found or falls due in a day. */
function inDay(k: Keeper, d: { from: Date; to: Date; day: Day }): boolean {
  const at = (v: string | Date | null) => (v === null ? null : new Date(v).getTime());
  const within = (t: number | null) => t !== null && t >= d.from.getTime() && t < d.to.getTime();
  return within(at(k.found)) || within(at(k.due)) || String(k.due_day ?? '').slice(0, 10) === d.day;
}

/**
 * List rows as they stand, in the list's order (asked-again first, then by when they fall). A row
 * the truth layer settled as done leaves the open list, and one it reopened joins it.
 */
export async function listRows(q: ListQuery, opts: TruthRead = {}): Promise<KeeperNow[]> {
  return (await listRowsSettled(q, opts)).rows;
}

/** `listRows`, with each row's settled item (`items`), for a reader that says its slots too. */
export async function listRowsSettled(
  q: ListQuery,
  opts: TruthRead = {}
): Promise<{ rows: KeeperNow[]; settled: Map<string, ItemNow> }> {
  const now = opts.now ?? new Date();
  const db = (await memory()).db;
  // The open list reads every row that might be open now: a closed row a later word reopened too.
  // A day reads every row found or due in it, and any whose due a word may have moved into it.
  const settledIn = (slot: string) =>
    `'item:' || id in (select subject from claims where slot = '${slot}'
       and status in ('standing', 'contested'))`;
  const where =
    'ids' in q
      ? 'id = any($1)'
      : 'during' in q
        ? `(found >= $1 and found < $2) or (due >= $1 and due < $2) or due_day = $3
             or ${settledIn('item.due')}`
        : q.status === 'open'
          ? `status in ('open', 'maybe-changed') or ${settledIn('item.status')}`
          : 'true';
  const r = await db.query<Keeper>(
    `select * from keepers where ${where} order by found desc limit 400`,
    'ids' in q
      ? [q.ids]
      : 'during' in q
        ? [q.during.from.toISOString(), q.during.to.toISOString(), q.during.day]
        : []
  );
  if (!r.rows.length) return { rows: [], settled: new Map() };
  const settled = new Map(
    (await items({ ids: r.rows.map((k) => k.id) }, opts)).map((i) => [i.id, i])
  );
  const rows = r.rows
    // Through a gate, a row whose title the rules hold back is not shown.
    .filter((k) => !opts.gate || settled.has(k.id))
    .map((k) => overlay(k, settled.get(k.id), now));
  // An item Uuli is not sure is the user's is no reader's to say as theirs: only a read by id,
  // or one that asks for them (`unsure`: Your list's own order, the sorter), gets it.
  const sure = (k: KeeperNow) => !k.unsure || ('status' in q && q.unsure === true);
  const shown =
    'ids' in q
      ? rows
      : 'during' in q
        ? rows.filter((k) => sure(k) && k.status !== 'dismissed' && inDay(k, q.during))
        : q.status === 'all'
          ? rows.filter(sure)
          : rows.filter(
              (k) => sure(k) && (q.status === 'open' ? isOpen(k.status) : !isOpen(k.status))
            );
  // A read made before the item changed is read again now, by the rules, on the Mac.
  if (r.rows.some(stale))
    void import('../reads/index.ts').then((m) => m.refreshReads(now, { ai: false }));
  return { rows: shown.sort(listOrder), settled };
}

/** One list row as it stands, or null. */
/**
 * The ids of the open list items made from these messages (`keepers.evidence`), by the messages'
 * ids: what a telling or a correction that names a message bears on (`live/bearing.ts`).
 */
export async function openItemsFromEvents(events: readonly string[]): Promise<string[]> {
  if (!events.length) return [];
  const r = await (
    await memory()
  ).db.query<{ id: string }>(
    `select id from keepers where status in ('open', 'maybe-changed') and evidence ?| $1::text[]`,
    [[...new Set(events)]]
  );
  return r.rows.map((x) => x.id);
}

export async function listRow(id: string, opts: TruthRead = {}): Promise<KeeperNow | null> {
  return (await listRows({ ids: [id] }, opts))[0] ?? null;
}

/**
 * The places whose items the user called "Not for me" at least `least` times: each app and
 * conversation in it, with its name and the count, over every kept row (`watch/muted.ts`).
 */
export async function notMinePlaces(
  least: number
): Promise<{ app: string | null; conversation: string; name: string; count: number }[]> {
  const r = await (
    await memory()
  ).db.query<{ app: string | null; conversation: string; name: string | null; count: number }>(
    `select app, conversation, coalesce(max(channel), max(who)) as name, count(*)::int as count
       from keepers
      where status = 'dismissed' and reason = 'not-mine' and conversation is not null
      group by app, conversation
     having count(*) >= $1`,
    [least]
  );
  return r.rows.map((p) => ({ ...p, name: p.name ?? p.conversation }));
}

/** Older sends closed only the row. Find a stale Still on only when the last
 * history entry matches that exact send and no later decision exists. */
export async function staleSentItems() {
  const { db } = await memory();
  const old = await db.query<{ item_id: string; sent_at: string }>(
    `select r.item_id, r.sent_at from ready r join keepers k on k.id=r.item_id
     where r.id not like 'task:%' and r.status='sent' and r.result='sent' and k.status='done'
       and k.history->-1->>'change' = 'You sent a reply in Messages through Uuli'
       and k.history->-1->>'at' = to_char(r.sent_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
       and exists (select 1 from claims c where c.subject='item:' || k.id
         and c.slot='item.status' and c.status='standing' and c.value->>'status'='open')
       and not exists (select 1 from claims c where c.subject='item:' || k.id
         and c.slot='item.status' and c.said_at >= r.sent_at)`
  );
  return old.rows;
}
