// The one reader of what stands now (docs/decisions/2026-12-07_one-truth-layer.md): claims,
// subjects, the agenda, events, list items and built text, each settled by `settle` as it is
// read. With a gate, what may not leave by that exit is left out here, before the caller builds
// its lines; the gate still seals what leaves.
import {
  addDays,
  atHour,
  dayOf,
  daysBetween,
  dueStart,
  weekdayOf,
  type Claim,
  type ClaimId,
  type Day,
  type Due,
  type Holder,
  type ItemAnswer,
  type ItemSection,
  type Slot,
  type SlotValues,
  type SubjectId
} from '@uuli/contract';
import { memory, type CalendarAheadRow, type ClaimQuery, type Memory } from '@uuli/memory';
import { sectionOf, stateOf, type StateLine } from '#lib/keepers/item-state.ts';
import { maySayClashTitle } from '../gate/calendar.ts';
import { FORGOTTEN_ORIGIN } from '../item-marks.ts';
import type { Gate } from '../gate/index.ts';
import type { OutboundLine } from '../gate/types.ts';
import {
  basesOf,
  claimsInPlay,
  eventBase,
  eventClaims,
  itemBase,
  keeperRows,
  type KeeperBase
} from './base.ts';
import { holdsOn } from './holds.ts';
import { queueRebuild } from './rebuild.ts';
import { settle, type Base, type SlotNow } from './settle.ts';

/** How a read is made: through the caller's gate when it is for an exit, at a time. */
export interface TruthRead {
  gate?: Gate;
  now?: Date;
}

/**
 * Whether a claim holds at `at` by the window a telling gave it (`truth/holds.ts`). A start no
 * later than when the line was said is when it was said, not a window: a line kept now with a
 * reader's clock set earlier, as a test's is, still holds.
 */
export const holdsAt = (c: Pick<Claim, 'validFrom' | 'validTo' | 'saidAt'>, at: Date): boolean =>
  holdsOn(
    {
      validFrom: c.validFrom && c.saidAt && c.validFrom > c.saidAt ? c.validFrom : null,
      validTo: c.validTo
    },
    at
  );

/** The lines among `claims` that hold at `at`, by `holdsAt`. */
export const heldAt = <T extends Pick<Claim, 'validFrom' | 'validTo' | 'saidAt'>>(
  claims: readonly T[],
  at: Date
): T[] => claims.filter((c) => holdsAt(c, at));

/** The lines a gate lets out, as a set of keys; everything, with no gate. */
async function letOut<T>(items: T[], line: (t: T) => OutboundLine, gate?: Gate): Promise<Set<T>> {
  if (!gate) return new Set(items);
  const lines = items.map((t) => ({ ...line(t), item: t }));
  return new Set((await gate.keep(lines)).map((l) => l.item));
}

/** A claim as a line the gate judges: the user's own words judged only by their own rules. */
const claimLine = (c: Claim): OutboundLine => ({
  text: [c.text, c.words].filter(Boolean).join('\n'),
  ...(c.wordsBy === 'you' ? { mine: true as const } : {})
});

/** Count removals as well as additions without loading note text into the prompt. */
export async function noteRevision() {
  const { rows } = await (
    await memory()
  ).db.query<{ latest: string; total: string }>(
    "select coalesce(max(seq),0)::text as latest, count(*)::text as total from claims where source='you' and slot is null and status='standing'"
  );
  return rows[0].latest + '/' + rows[0].total;
}

/**
 * The claims that stand now (or sit open), in the order they were said, through the gate. A
 * contested claim is one side of an open slot.
 */
export async function standing(
  q: Omit<ClaimQuery, 'statuses'> = {},
  opts: TruthRead = {}
): Promise<Claim[]> {
  const mem = await memory();
  const found = await mem.claims({ ...q, statuses: ['standing', 'contested'] });
  const kept = await letOut(found, claimLine, opts.gate);
  return found.filter((c) => kept.has(c));
}

/**
 * The claims that stopped being true (`ended`), through the gate: what held once, only for a
 * question about a time or what changed.
 */
export async function ended(
  q: Omit<ClaimQuery, 'statuses'> = {},
  opts: TruthRead = {}
): Promise<Claim[]> {
  const mem = await memory();
  const found = await mem.claims({ ...q, statuses: ['ended'] });
  const kept = await letOut(found, claimLine, opts.gate);
  return found.filter((c) => kept.has(c));
}

/** Every claim under these handles, whatever its status but undone: each line's whole history. */
export async function everyUnder(handles: readonly string[]): Promise<Claim[]> {
  if (!handles.length) return [];
  const found = await (await memory()).claims({ handles: [...new Set(handles)] });
  return found.filter((c) => c.status !== 'undone');
}

/** Claims by id, whatever their status: what a card that carries a claim's id names. */
export async function claimsById(ids: readonly string[]): Promise<Claim[]> {
  return ids.length ? (await memory()).claims({ ids: [...ids] }) : [];
}

/**
 * The user's own lines resting on a telling whose event id starts with `prefix`, whatever their
 * status: the thoughts an import brought in (`you:import:`).
 */
export async function ownLinesFrom(prefix: string): Promise<Claim[]> {
  const mine = await (await memory()).claims({ sources: ['you'] });
  return mine.filter((c) => c.status !== 'undone' && c.evidence.some((e) => e.startsWith(prefix)));
}

/**
 * Everything a writer said that the user did not replace, standing, ended or retired, through the
 * gate: so a writer moves past all it said before (the Mirror's earlier insights).
 */
export async function saidBefore(
  q: Omit<ClaimQuery, 'statuses'> = {},
  opts: TruthRead = {}
): Promise<Claim[]> {
  const mem = await memory();
  const found = await mem.claims({
    ...q,
    statuses: ['standing', 'contested', 'ended', 'retired']
  });
  const kept = await letOut(found, claimLine, opts.gate);
  return found.filter((c) => kept.has(c));
}

/** A subject as it stands: its record, each slot settled, and what else is said about it. */
export interface SubjectNow {
  subject: SubjectId;
  base: Base;
  slots: Partial<Record<Slot, SlotNow>>;
  /** Standing prose claims about it, as subject or named in `about`. */
  prose: Claim[];
  /** The slots left open: each surface shows both sides and asks. */
  contested: Slot[];
}

/** Drops slots whose holding or open claims the gate holds back. */
async function gateSlots(
  slots: Partial<Record<Slot, SlotNow>>,
  claims: Claim[],
  gate?: Gate
): Promise<Partial<Record<Slot, SlotNow>>> {
  if (!gate) return slots;
  const kept = await letOut(claims, claimLine, gate);
  const held = new Set(claims.filter((c) => !kept.has(c)).map((c) => c.id));
  const out: Partial<Record<Slot, SlotNow>> = {};
  for (const [slot, now] of Object.entries(slots) as [Slot, SlotNow][]) {
    if (now.by?.claim && held.has(now.by.claim)) continue;
    out[slot] = { ...now, sides: now.sides.filter((s) => !s.claim || !held.has(s.claim)) };
  }
  return out;
}

const openSlots = (slots: Partial<Record<Slot, SlotNow>>): Slot[] =>
  (Object.values(slots) as SlotNow[]).filter((s) => s.contested).map((s) => s.slot);

/** One subject as it stands now, or null when it has neither a record nor a claim. */
export async function subjectNow(
  subject: SubjectId,
  opts: TruthRead = {}
): Promise<SubjectNow | null> {
  const mem = await memory();
  const now = opts.now ?? new Date();
  const base = (await basesOf(mem, [subject], now)).get(subject) as Base;
  const event = subject.startsWith('event:')
    ? (await mem.calendarAhead({ ids: [subject.slice('event:'.length)] }))[0]
    : undefined;
  const subjects: SubjectId[] = event?.series ? [subject, `series:${event.series}`] : [subject];
  const inPlay = await claimsInPlay(mem, subjects);
  const claims = event ? eventClaims(event.id, event.series, inPlay) : (inPlay.get(subject) ?? []);
  // Prose that holds at the time asked: a told line with a window shows only on its days.
  const prose = heldAt(await standing({ touching: [subject] }, opts), now).filter(
    (c) => c.slot === null
  );
  if (!claims.length && !prose.length && !Object.keys(base.slots).length) return null;
  const slots = await gateSlots(settle(base, claims).slots, claims, opts.gate);
  return { subject, base, slots, prose, contested: openSlots(slots) };
}

/** A calendar occurrence as it stands. */
export interface EventNow {
  kind: 'event';
  ref: `event:${string}`;
  series: string | null;
  /** The scan's Memory node for the same occurrence, when known. */
  node: string | null;
  /** Null where the gate may not carry a calendar title. */
  title: string | null;
  /** Someone else organised it: its title is their words, fenced when it leaves. */
  invited: boolean;
  at: string;
  end: string | null;
  allDay: boolean;
  day: Day | null;
  place: string | null;
  /** False: cancelled or declined. */
  on: boolean;
  /** Null: the user has not said. */
  going: boolean | null;
  slots: Partial<Record<Slot, SlotNow>>;
  contested: Slot[];
}

/** A list item with a date, as it stands. */
export interface ItemNow {
  kind: 'item';
  ref: `item:${string}`;
  id: string;
  itemKind: string;
  title: string;
  titleBy: 'you' | 'them' | 'ai';
  who: string | null;
  status: SlotValues['item.status']['status'];
  due: Due | null;
  /** When it falls: its due's start, for ordering an agenda. Null with no date. */
  at: string | null;
  owner: SlotValues['item.owner']['owner'] | null;
  summary: string | null;
  slots: Partial<Record<Slot, SlotNow>>;
  /** Standing prose claims about it. */
  prose: Claim[];
  contested: Slot[];
  /** Who has it and where the user stands, as the one reader reads them (`stateOf`). */
  holder: Holder;
  answer: ItemAnswer;
  /** Where it sits, by the one reader (`sectionOf`): every line about it says the same. */
  section: ItemSection;
}

/** One day a routine the user stated falls on, laid out by code. */
export interface RoutineNow {
  kind: 'routine';
  ref: `claim:${ClaimId}`;
  subject: SubjectId;
  title: string;
  day: Day;
  /** Its time on that day; with no time, the day's start. */
  at: string;
  timed: boolean;
  minutes: number | null;
  /** The user's own words: it came from them. */
  mine: boolean;
}

export type AgendaEntry = EventNow | ItemNow | RoutineNow;

/** Everything timed in a window, after settling, and where the read behind it stops. */
export interface Agenda {
  from: string;
  to: string;
  entries: AgendaEntry[];
  /** When the calendar was last read; null when it never was, or was forgotten. */
  calendarReadAt: string | null;
  /** Where the calendar read stops; null when there is none. */
  readTo: string | null;
  /** Whether the read reaches the end of the window. */
  complete: boolean;
}

/** An occurrence settled with its own and its series' claims. */
function eventNow(row: CalendarAheadRow, claims: Claim[], titled: boolean): EventNow {
  const slots = settle(eventBase(row), claims).slots;
  const start = slots['event.start']?.value as SlotValues['event.start'] | null | undefined;
  const at = start && 'at' in start ? start.at : row.at;
  const end = start && 'at' in start ? (start.end ?? null) : row.end;
  const day = start && 'day' in start ? start.day : row.day;
  const place = slots['event.place']?.value as SlotValues['event.place'] | null | undefined;
  const on = slots['event.on']?.value as SlotValues['event.on'] | null | undefined;
  const going = slots['event.attending']?.value as SlotValues['event.attending'] | null | undefined;
  return {
    kind: 'event',
    ref: `event:${row.id}`,
    series: row.series,
    node: row.node ?? null,
    title: titled ? row.title : null,
    invited: row.invited,
    at,
    end,
    allDay: row.allDay,
    day,
    place: place?.place ?? null,
    on: on?.on ?? true,
    going: going?.going ?? null,
    slots,
    contested: openSlots(slots)
  };
}

/** The window's occurrences, plus any a claim moved into it from outside. */
async function windowRows(mem: Memory, from: Date, to: Date): Promise<CalendarAheadRow[]> {
  const rows = await mem.calendarAhead({ from, to });
  const moved = (await mem.claims({ slots: ['event.start'], statuses: ['standing'] })).filter(
    (c) => {
      const v = c.value as SlotValues['event.start'] | null;
      if (!v || !c.subject.startsWith('event:')) return false;
      const t = 'at' in v ? Date.parse(v.at) : atHour(v.day, 0).getTime();
      return t >= from.getTime() && t < to.getTime();
    }
  );
  const have = new Set(rows.map((r) => r.id));
  const missing = moved.map((c) => c.subject.slice('event:'.length)).filter((id) => !have.has(id));
  return missing.length ? [...rows, ...(await mem.calendarAhead({ ids: missing }))] : rows;
}

/** Rows settled with their own and their series' claims, through the gate, soonest first. */
async function settledRows(
  mem: Memory,
  rows: CalendarAheadRow[],
  opts: TruthRead
): Promise<EventNow[]> {
  const subjects: SubjectId[] = [
    ...rows.map((r) => `event:${r.id}` as const),
    ...new Set(rows.flatMap((r) => (r.series ? [`series:${r.series}` as const] : [])))
  ];
  const inPlay = await claimsInPlay(mem, subjects);
  const titled = !opts.gate || maySayClashTitle(opts.gate);
  let found = rows.map((r) => eventNow(r, eventClaims(r.id, r.series, inPlay), titled));
  if (opts.gate) {
    // Only an occurrence with words to judge can be held; a bare time always goes.
    const worded = found.filter((e) => e.title || e.place);
    const kept = await letOut(
      worded,
      (e) => ({ text: [e.title, e.place].filter(Boolean).join('\n') }),
      opts.gate
    );
    found = found.filter((e) => !worded.includes(e) || kept.has(e));
  }
  return found.sort((a, b) => a.at.localeCompare(b.at) || a.ref.localeCompare(b.ref));
}

/** The names of the user's own calendars the calendar read has seen, each once; never an invite's. */
export async function calendarTitles(): Promise<string[]> {
  const r = await (
    await memory()
  ).db.query<{ calendar: string }>(
    `select distinct calendar from calendar_ahead where coalesce(calendar, '') <> '' and not invited`
  );
  return r.rows.map((x) => x.calendar);
}

/** Calendar occurrences between `from` and `to` as they stand, soonest first. */
export async function events(from: Date, to: Date, opts: TruthRead = {}): Promise<EventNow[]> {
  const mem = await memory();
  const found = await settledRows(mem, await windowRows(mem, from, to), opts);
  // A moved event that left the window is not in it.
  return found.filter(
    (e) => Date.parse(e.at) < to.getTime() && Date.parse(e.end ?? e.at) >= from.getTime()
  );
}

/**
 * Occurrences named by id, or by the Memory node the scan keeps for each, as they stand: what a
 * recall line or a cite names, wherever it falls.
 */
export async function occurrences(
  q: { ids: string[] } | { nodes: string[] },
  opts: TruthRead = {}
): Promise<EventNow[]> {
  const named = 'ids' in q ? q.ids : q.nodes;
  if (!named.length) return [];
  const mem = await memory();
  return settledRows(mem, await mem.calendarAhead(q), opts);
}

/**
 * Which of these claims the user said still hold: each answered by a standing claim of theirs
 * ("Still right?" yes). Such a claim is no longer only Uuli's guess.
 */
export async function heldByYou(ids: string[]): Promise<Set<ClaimId>> {
  if (!ids.length) return new Set();
  const mem = await memory();
  const links = (await mem.claimLinks({ ids, kinds: ['answers'] })).filter((l) =>
    ids.includes(l.to)
  );
  if (!links.length) return new Set();
  const answers = await mem.claims({
    ids: links.map((l) => l.from),
    statuses: ['standing'],
    sources: ['you']
  });
  const yes = new Set(answers.map((c) => c.id));
  return new Set(links.filter((l) => yes.has(l.from)).map((l) => l.to));
}

/**
 * Which of these claims replaced another: each the `from` of a `supersedes` link. A "not right"
 * with no words that replaced one of Uuli's guesses is no line the user told (`learned.ts`).
 */
export async function replacedOne(ids: string[]): Promise<Set<ClaimId>> {
  if (!ids.length) return new Set();
  const links = await (await memory()).claimLinks({ ids, kinds: ['supersedes'] });
  return new Set(links.filter((l) => ids.includes(l.from)).map((l) => l.from));
}

/** The action that added each claim (`told`, `chat-fix`, `ai-save`, ...), for where it came from. */
export async function addedBy(ids: string[]): Promise<Map<ClaimId, string>> {
  if (!ids.length) return new Map();
  const r = await (
    await memory()
  ).db.query<{ id: string; action: string }>(
    `select distinct on (c.id) c.id, t.action from unnest($1::text[]) as c(id)
     join truth_changes t on t.undo->'added' ? c.id
     order by c.id, t.seq`,
    [ids]
  );
  return new Map(r.rows.map((x) => [x.id as ClaimId, x.action]));
}

/**
 * The handles whose claim the user replaced: what a Memory node or topic built from that claim may
 * no longer say. A handle with no claim, or only a standing one, is not here.
 */
export async function handlesReplaced(handles: string[]): Promise<Set<string>> {
  if (!handles.length) return new Set();
  const found = await (await memory()).claims({ handles, statuses: ['superseded', 'contested'] });
  return new Set(found.flatMap((c) => (c.handle ? [c.handle] : [])));
}

/**
 * The handle each Memory node's claim was formed under, by id: an observation's through the claim
 * kept on its node (`facts.claim`), a topic's through its topic (`facts.topic`). A node with
 * neither has no claim and is not here.
 */
export async function handlesOfNodes(ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const mem = await memory();
  const r = await mem.db.query<{
    id: string;
    type: string;
    claim: string | null;
    topic: string | null;
  }>(
    `select id, type, facts->>'claim' as claim, facts->>'topic' as topic from nodes
     where id = any($1) and type in ('observation', 'topic')`,
    [[...new Set(ids)]]
  );
  const claims = r.rows.flatMap((n) => (n.type === 'observation' && n.claim ? [n.claim] : []));
  const handleOf = new Map((await claimsById(claims)).map((c) => [c.id as string, c.handle]));
  for (const n of r.rows) {
    const handle =
      n.type === 'topic' ? (n.topic ? `topic:${n.topic}` : null) : handleOf.get(n.claim ?? '');
    if (handle) out.set(n.id, handle);
  }
  return out;
}

/** A list row settled with its claims and prose. */
/** The row fields the one reader places an item by, beyond the base record. */
interface StateCols {
  waiting_on: string | null;
  reply: string | null;
  history: StateLine[] | null;
}

function itemNow(
  row: KeeperBase,
  claims: Claim[],
  prose: Claim[],
  cols: StateCols | undefined
): ItemNow {
  const slots = settle(itemBase(row), claims).slots;
  const status = slots['item.status']?.value as SlotValues['item.status'] | null | undefined;
  const due = slots['item.due']?.value as SlotValues['item.due'] | null | undefined;
  const owner = slots['item.owner']?.value as SlotValues['item.owner'] | null | undefined;
  const summary = slots['item.summary']?.value as SlotValues['item.summary'] | null | undefined;
  const d = due?.due ?? null;
  // Placed as it stands: a settled close, a told owner, a moved due.
  const committed = owner?.owner ? owner.owner === 'you' : row.committed;
  const settledStatus = status?.status ?? 'open';
  const state = stateOf({
    status: settledStatus === 'dismissed' ? 'dismissed' : settledStatus,
    kind: row.kind,
    committed,
    title: row.title,
    due: null,
    due_day: null,
    waiting_on: cols?.waiting_on ?? null,
    reply: cols?.reply ?? null,
    history: cols?.history ?? []
  });
  return {
    kind: 'item',
    ref: `item:${row.id}`,
    id: row.id,
    itemKind: row.kind,
    title: row.title,
    titleBy: row.title_by,
    who: row.who,
    status: status?.status ?? 'open',
    due: d,
    at: d ? dueStart(d).toISOString() : null,
    owner: owner?.owner ?? null,
    summary: summary?.summary ?? null,
    slots,
    prose,
    contested: openSlots(slots),
    holder: state.holder,
    answer: state.answer,
    section: sectionOf({ ...state, kind: row.kind })
  };
}

/**
 * List items as they stand: those named, or the open ones. Through the gate, an item whose title
 * the rules hold back is left out.
 */
export async function items(
  q: { ids: string[] } | { open: true; from?: Date; to?: Date },
  opts: TruthRead = {}
): Promise<ItemNow[]> {
  const mem = await memory();
  const rows = await keeperRows(mem.db, q);
  const subjects = rows.map((r) => `item:${r.id}` as const);
  const inPlay = await claimsInPlay(mem, subjects);
  const prose = subjects.length
    ? heldAt(await standing({ touching: subjects }, opts), opts.now ?? new Date()).filter(
        (c) => c.slot === null
      )
    : [];
  const cols = rows.length
    ? new Map(
        (
          await mem.db.query<StateCols & { id: string }>(
            `select id, waiting_on, reply, history from keepers where id = any($1)`,
            [rows.map((r) => r.id)]
          )
        ).rows.map((c) => [c.id, c])
      )
    : new Map<string, StateCols>();
  let found = rows.map((r) =>
    itemNow(
      r,
      inPlay.get(`item:${r.id}`) ?? [],
      prose.filter((c) => c.subject === `item:${r.id}` || c.about.includes(`item:${r.id}`)),
      cols.get(r.id)
    )
  );
  // The open ones, in the window, as they stand: a move or a close said since the row was written
  // counts, so every reader of a window has the day the list shows.
  if ('open' in q) {
    const [from, to] = [q.from?.toISOString(), q.to?.toISOString()];
    found = found.filter(
      (i) =>
        i.status === 'open' &&
        (!from || (i.at !== null && i.at >= from)) &&
        (!to || (i.at !== null && i.at < to))
    );
  }
  if (opts.gate) {
    const kept = await letOut(
      found,
      (i) => ({ text: i.title, ...(i.titleBy === 'you' ? { mine: true as const } : {}) }),
      opts.gate
    );
    found = found.filter((i) => kept.has(i));
  }
  return found;
}

/** Whether a routine falls on `day`: its weekday, inside its dates, on its week of the rhythm. */
function routineOn(v: SlotValues['routine.when'], day: Day): boolean {
  if (!v.weekdays.includes(weekdayOf(day))) return false;
  if (v.from && day < v.from) return false;
  if (v.until && day > v.until) return false;
  if (v.everyWeeks && v.everyWeeks > 1 && v.from) {
    const weeks = Math.floor(daysBetween(v.from, day) / 7);
    if (weeks % v.everyWeeks !== 0) return false;
  }
  return true;
}

/** Whether a standing `activity.state` stops the activity on `day`. */
function stoppedOn(stops: SlotValues['activity.state'][], day: Day): boolean {
  return stops.some(
    (s) => !s.active && (!s.since || day >= s.since) && (!s.until || day <= s.until)
  );
}

/** The days in `from` to `to` each standing routine falls on, by code. */
async function routines(mem: Memory, from: Date, to: Date, gate?: Gate): Promise<RoutineNow[]> {
  const found = await mem.claims({ slots: ['routine.when'], statuses: ['standing'] });
  const kept = await letOut(found, claimLine, gate);
  const states = await mem.claims({ slots: ['activity.state'], statuses: ['standing'] });
  const out: RoutineNow[] = [];
  const first = dayOf(from);
  const days = daysBetween(first, dayOf(new Date(to.getTime() - 1)));
  for (const c of found) {
    if (!kept.has(c)) continue;
    const v = c.value as SlotValues['routine.when'];
    const slug = c.subject.slice('routine:'.length);
    const stops = states
      .filter((s) => s.subject === `activity:${slug}`)
      .map((s) => s.value as SlotValues['activity.state']);
    const [h, m] = v.time ? v.time.split(':').map(Number) : [0, 0];
    for (let i = 0; i <= days; i++) {
      const day = addDays(first, i);
      if (!routineOn(v, day) || stoppedOn(stops, day)) continue;
      const at = new Date(atHour(day, h).getTime() + m * 60_000);
      const end = new Date(at.getTime() + (v.minutes ?? 0) * 60_000);
      // A timed one counts while it runs; an untimed one on any day of the window.
      if (v.time && (end < from || at >= to)) continue;
      out.push({
        kind: 'routine',
        ref: `claim:${c.id}`,
        subject: c.subject,
        title: v.title ?? c.text,
        day,
        at: at.toISOString(),
        timed: !!v.time,
        minutes: v.minutes ?? null,
        mine: c.source === 'you'
      });
    }
  }
  return out;
}

/**
 * Everything timed between `from` and `to` after settling: calendar occurrences, list items with
 * a date, and the routines the user stated, laid out on their days. The one reader of timed
 * things. It also says where the calendar read stops, so an answer never claims past it.
 */
export async function agenda(from: Date, to: Date, opts: TruthRead = {}): Promise<Agenda> {
  const mem = await memory();
  const [evs, its, rts, read] = await Promise.all([
    events(from, to, opts),
    items({ open: true, from, to }, opts),
    routines(mem, from, to, opts.gate),
    mem.calendarRead()
  ]);
  const entries: AgendaEntry[] = [...evs, ...its.filter((i) => i.at !== null), ...rts];
  const when = (e: AgendaEntry) => e.at ?? '';
  entries.sort((a, b) => when(a).localeCompare(when(b)) || a.ref.localeCompare(b.ref));
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    entries,
    calendarReadAt: read?.readAt ?? null,
    readTo: read?.to ?? null,
    complete: !!read && Date.parse(read.to) >= to.getTime()
  };
}

/** A timed entry a gate held from an agenda: when it is, and nothing of what it says. */
export interface HeldSlot {
  kind: AgendaEntry['kind'];
  at: string;
  /** Its end, for an occurrence that has one. */
  end: string | null;
  allDay: boolean;
  /** Its day, for one that has a day of its own (an all-day occurrence, a routine). */
  day: Day | null;
}

/**
 * The entries of `from` to `to` that the gate held from `kept` (an `agenda` read through it), each
 * as its time alone: so a reader can say something private is there, never that the time is free.
 */
export async function heldSlots(
  from: Date,
  to: Date,
  kept: Agenda,
  now?: Date
): Promise<HeldSlot[]> {
  const all = await agenda(from, to, { now });
  const seen = new Set(kept.entries.map((e) => `${e.ref}@${e.at ?? ''}`));
  return all.entries
    .filter((e) => e.at !== null && !seen.has(`${e.ref}@${e.at ?? ''}`))
    .map((e) => ({
      kind: e.kind,
      at: e.at!,
      end: e.kind === 'event' ? (e.end ?? null) : null,
      allDay: e.kind === 'event' ? !!e.allDay : e.kind === 'routine' ? !e.timed : false,
      day: e.kind === 'item' ? null : e.day
    }));
}

/**
 * The receipt on a reveal question's bare yes or no (`answerLine`): it keeps no words, and its
 * text is the fact it answered, which shows in the line's place.
 */
export const ANSWERED = 'answered';

/** A claim that replaced one a part rests on, shown in the part's place. */
export interface Replacement {
  claim: ClaimId;
  text: string;
  /** The user's own word: shown as "You told Uuli". */
  mine: boolean;
  /**
   * Their own words came with it, or the fact a bare yes or no answered (`ANSWERED`): not only
   * "not right" or "forget this".
   */
  worded: boolean;
  /** An explicit Forget of the original line. */
  forgotten?: true;
}

/** One part of built text as it stands. */
export interface PartNow {
  text: string;
  rests_on: ClaimId[];
  /** The writer's own name for it (`RenderingPart.id`). */
  id?: string;
  stands: boolean;
  /** For a part that no longer stands: the standing claims that replaced what it rests on. */
  replacedBy: Replacement[];
}

/**
 * The claims of these writers that the user replaced, each with what replaced it, in the order they
 * were said: what a screen lists as "You corrected". Through the gate.
 */
export async function correctedOf(
  sources: readonly string[],
  opts: TruthRead = {}
): Promise<HeldNow[]> {
  const mem = await memory();
  const found = await mem.claims({ sources: [...sources], statuses: ['superseded'] });
  const kept = await letOut(found, claimLine, opts.gate);
  const replaced = await replacements(
    found.map((c) => c.id),
    opts
  );
  return found
    .filter((c) => kept.has(c))
    .map((c) => ({ claim: c, stands: false, kept: [], replacedBy: replaced.get(c.id) ?? [] }))
    .filter((h) => h.replacedBy.some((r) => r.mine));
}

/** Built text as it stands: each part, whether every claim under it stands, and what shows. */
export interface RenderingNow {
  key: string;
  builtAt: string;
  /** Every part still rests on standing claims. Stale text is rebuilt (`rebuild.ts`). */
  fresh: boolean;
  parts: PartNow[];
  /** The parts that show: those whose claims all stand, through the gate. */
  shown: string[];
}

/**
 * The standing claims that replaced each of `ids` (by a `supersedes` link), through the gate. A
 * claim that still stands, or was taken down with nothing in its place, has none.
 */
export async function replacements(
  ids: readonly ClaimId[],
  opts: TruthRead = {}
): Promise<Map<ClaimId, Replacement[]>> {
  const out = new Map<ClaimId, Replacement[]>();
  if (!ids.length) return out;
  const mem = await memory();
  const asked = new Set<string>(ids);
  const links = (await mem.claimLinks({ ids: [...asked], kinds: ['supersedes'] })).filter((l) =>
    asked.has(l.to)
  );
  if (!links.length) return out;
  const by = await mem.claims({
    ids: [...new Set(links.map((l) => l.from))],
    statuses: ['standing', 'contested']
  });
  const kept = await letOut(by, claimLine, opts.gate);
  const of = new Map(by.filter((c) => kept.has(c)).map((c) => [c.id, c]));
  for (const l of links) {
    const c = of.get(l.from);
    if (!c) continue;
    const list = out.get(l.to) ?? [];
    if (!list.some((r) => r.claim === c.id))
      list.push({
        claim: c.id,
        text: c.text,
        mine: c.source === 'you',
        worded: !!c.words || c.receipts.some((r) => r.detail === ANSWERED),
        ...(c.origin === FORGOTTEN_ORIGIN ? { forgotten: true as const } : {})
      });
    out.set(l.to, list);
  }
  return out;
}

/** What a writer formed under one handle, as it stands now. */
export interface HeldNow {
  /** The claim formed under the handle: the first, or the one that took a retired one's place. */
  claim: Claim;
  /** It still stands (or sits open). */
  stands: boolean;
  /** Claims of the same writer under the same handle that stand: what "Not right?" kept of it. */
  kept: Claim[];
  /** What replaced it, when it no longer stands. */
  replacedBy: Replacement[];
}

/**
 * Each handle's claim as it stands: whether it still holds, the part of it the user kept, and what
 * replaced it. By the writer's own handle and the links, never by words. Through the gate, a claim
 * the rules hold back is left out with its handle.
 */
export async function heldUnder(
  handles: readonly string[],
  opts: TruthRead = {}
): Promise<Map<string, HeldNow>> {
  const out = new Map<string, HeldNow>();
  if (!handles.length) return out;
  const mem = await memory();
  const all = (await mem.claims({ handles: [...new Set(handles)] })).filter(
    (c) => c.status !== 'undone'
  );
  const byHandle = new Map<string, Claim[]>();
  for (const c of all) byHandle.set(c.handle!, [...(byHandle.get(c.handle!) ?? []), c]);
  // A claim retired for a later one under its handle (formed again, or built again) gives way.
  const chains = new Map(
    [...byHandle].map(([handle, cs]) => {
      let at = 0;
      while (cs[at].status === 'retired' && at < cs.length - 1) at++;
      return [handle, cs.slice(at)] as const;
    })
  );
  const firsts = [...chains.values()].map((cs) => cs[0]);
  const kept = await letOut(firsts, claimLine, opts.gate);
  const replaced = await replacements(
    firsts.map((c) => c.id),
    opts
  );
  for (const [handle, cs] of chains) {
    const [first, ...rest] = cs;
    if (!kept.has(first)) continue;
    const stands = first.status === 'standing' || first.status === 'contested';
    out.set(handle, {
      claim: first,
      stands,
      kept: stands ? [] : rest.filter((c) => c.source === first.source && c.status === 'standing'),
      replacedBy: stands ? [] : (replaced.get(first.id) ?? [])
    });
  }
  return out;
}

/** One rendering as it stands, or null when nothing is built under that key. */
export async function rendering(key: string, opts: TruthRead = {}): Promise<RenderingNow | null> {
  const mem = await memory();
  const r = await mem.rendering(key);
  if (!r) return null;
  const ids = [...new Set(r.parts.flatMap((p) => p.rests_on))];
  const held = ids.length ? await mem.claims({ ids }) : [];
  const stands = new Set(held.filter((c) => c.status === 'standing').map((c) => c.id));
  const down = ids.filter((id) => !stands.has(id));
  const replaced = await replacements(down, opts);
  const parts: PartNow[] = r.parts.map((p) => {
    const ok = p.rests_on.every((id) => stands.has(id));
    const replacedBy: Replacement[] = [];
    if (!ok)
      for (const id of p.rests_on)
        for (const x of replaced.get(id) ?? [])
          if (!replacedBy.some((y) => y.claim === x.claim)) replacedBy.push(x);
    return { ...p, stands: ok, replacedBy };
  });
  const standingParts = parts.filter((p) => p.stands);
  const kept = await letOut(standingParts, (p) => ({ text: p.text }), opts.gate);
  const fresh = parts.every((p) => p.stands);
  // Stale text is built again once, a little later, so several corrections make one rebuild.
  if (!fresh) queueRebuild(key);
  return {
    key,
    builtAt: r.builtAt,
    fresh,
    parts,
    shown: standingParts.filter((p) => kept.has(p)).map((p) => p.text)
  };
}
