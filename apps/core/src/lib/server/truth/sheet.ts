// One fact sheet for a window of time (docs/decisions/2026-12-09_every-answer-reads-one-fact-sheet.md).
// Every answer and screen about a window reads the same projection: the list items as they stand
// (`listRows`, placed by the one reader `sectionOf`), the calendar's occurrences as they stand
// (`events`), what the user told Uuli about any of them (by id), and per thread the last word: who
// spoke last in the conversation an item came from. Nothing here judges words. A reader that sends
// it to an AI passes each line through its gate (`recall/sheet-lines.ts`); a screen reads it whole.
import {
  addDays,
  dayOf,
  dueDay,
  dueStart,
  startOfDay,
  type Claim,
  type Day,
  type Due,
  type ItemSection,
  type ItemState
} from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { CalendarDiffers } from '#lib/keepers/types.ts';
import { sectionOf, stateOf } from '#lib/keepers/item-state.ts';
import { eventRefOf, withCalendar } from './linked-event.ts';
import type { Keeper } from '../watch/keepers.ts';
import { listRowsSettled, type KeeperNow } from './list.ts';
import { events, standing, type EventNow, type ItemNow, type TruthRead } from './now.ts';
import { slotNotes } from './say.ts';

const DAY_MS = 86_400_000;

/** A window of time: from its start up to, not including, its end. */
export interface SheetWindow {
  from: Date;
  to: Date;
}

/** Who spoke last in an item's thread, and when. */
export interface LastWord {
  /** The user, or the other side. */
  from: 'you' | 'them';
  /** The other side's name as the message keeps it; null for the user or when none is known. */
  who: string | null;
  at: string;
}

/**
 * The other side's newest message on an item: the newest of its evidence messages the user did not
 * write, in their words. It goes on the item's line, fenced, so a plan has the place and the hours
 * a title leaves out (round 2b, Shape G).
 */
export interface TheirNewest {
  /** The message's passage id (`msg:<id>`), so the same message is not said twice. */
  id: string;
  /** Who wrote it, as the message keeps it; else whoever the item is with. */
  who: string | null;
  text: string;
  at: string;
}

/** One list item on the sheet: its row as it stands, its state and section, and what hangs off it. */
export interface SheetItem {
  ref: `item:${string}`;
  id: string;
  row: KeeperNow;
  state: ItemState;
  section: ItemSection;
  /** Its due falls in the window. False for an open item with no date or another date. */
  inWindow: boolean;
  /** It is the asked person's (`factSheet`'s `person`), by id, wherever its due falls. */
  ofPerson: boolean;
  /** The other side's newest message on it, or null when there is none at or before now. */
  theirs: TheirNewest | null;
  /** Who spoke last in the conversation it came from; null with no conversation or person. */
  lastWord: LastWord | null;
  /**
   * What the user answered it with, in their own words: the reply on its row, else their own
   * newest message among its evidence. Null when they have not answered.
   */
  answered: string | null;
  /** The user has a standing word of their own on it (a time, taking it on, a date). */
  toldOn: boolean;
  /**
   * What stands beside the list's own values, in Uuli's words (`slotNotes`): a value the user told
   * Uuli beside the row's, or an open slot with both sides and "Ask which stands". Empty when none.
   */
  notes: string;
  /** Its linked event's own calendar entry is somewhere else: the event can be offered the move. */
  calendar: CalendarDiffers | null;
}

/** The fact sheet for one window. */
export interface FactSheet {
  from: string;
  to: string;
  /** Open items due in the window, soonest first; with `wholeList`, every open item after them. */
  items: SheetItem[];
  /** The calendar's occurrences in the window as they stand, soonest first. */
  events: EventNow[];
  /** What the user told Uuli about an item or event on the sheet, by id, oldest first. */
  told: Claim[];
  /** Where the calendar read stops; null when it never was read. */
  readTo: string | null;
  /** Whether the calendar read reaches the window's end, so a day past it is never called free. */
  complete: boolean;
}

/**
 * The window a question that names none gets: today from its start, and the day ahead. A chat
 * with no window keeps what it had (`docs/decisions/2026-12-06_the-list-and-calendar-always-fit.md`).
 */
export function dayAhead(now: Date): SheetWindow {
  return { from: startOfDay(now), to: startOfDay(addDays(dayOf(now), 2)) };
}

/** The most days a window for one item reaches either side of today (`toDue`). */
export const TO_DUE_DAYS = 14;

/**
 * The window for one item (Get it ready): from today to the end of the day after its due, so a
 * plan for Friday reads every day up to Friday and the day the job may spill into; never less
 * than today and the day ahead. A due gone by starts the window on its own day. Each side reaches
 * at most `TO_DUE_DAYS` from today. No due: today and the day ahead.
 */
export function toDue(due: Due | null, now: Date): SheetWindow {
  const today = dayOf(now);
  const day = due ? dueDay(due) : today;
  const earliest = addDays(today, -TO_DUE_DAYS);
  const latest = addDays(today, TO_DUE_DAYS + 1);
  const from = day >= today ? today : day < earliest ? earliest : day;
  const end = addDays(day, 2) > addDays(today, 2) ? addDays(day, 2) : addDays(today, 2);
  return { from: startOfDay(from), to: startOfDay(end > latest ? latest : end) };
}

/** Whether a due falls in a window: an instant inside it, or a day that overlaps it. */
export function dueIn(due: Due | null, w: SheetWindow): boolean {
  if (!due) return false;
  if ('at' in due) {
    const t = Date.parse(due.at);
    return t >= w.from.getTime() && t < w.to.getTime();
  }
  const start = new Date(`${due.day}T00:00:00`).getTime();
  return start < w.to.getTime() && start + DAY_MS > w.from.getTime();
}

/** Whether an occurrence falls in a window: a start inside it, or an all-day day that overlaps it. */
export function eventIn(e: Pick<EventNow, 'at' | 'allDay' | 'day'>, w: SheetWindow): boolean {
  if (e.allDay) return dueIn({ day: (e.day ?? dayOf(new Date(e.at))) as Day }, w);
  return dueIn({ at: e.at }, w);
}

/** What stands beside an item's own values, every slot but its words (`item.summary`). */
const notesOf = (it: ItemNow | undefined, now: Date): string =>
  it
    ? slotNotes(
        Object.fromEntries(Object.entries(it.slots).filter(([slot]) => slot !== 'item.summary')),
        now
      )
    : '';

/** A list row's due as it stands. */
const dueOfRow = (k: KeeperNow): Due | null => stateOf(k).due;

/** When an item falls, for ordering: its due's start, or never. */
const fallsAt = (k: KeeperNow): number => {
  const due = dueOfRow(k);
  return due ? dueStart(due).getTime() : Infinity;
};

/**
 * The last word in each conversation an item came from: the newest kept message at or before
 * `now`, and the user's own answer on the row when that is newer. One query for every item.
 */
async function lastWords(rows: readonly KeeperNow[], now: Date): Promise<Map<string, LastWord>> {
  const out = new Map<string, LastWord>();
  const convs = [...new Set(rows.flatMap((k) => (k.conversation ? [k.conversation] : [])))];
  const newest = new Map<string, LastWord>();
  if (convs.length) {
    const r = await (
      await memory()
    ).db.query<{ conversation: string; from_me: boolean | null; who: string | null; at: Date }>(
      `select distinct on (conversation) conversation, from_me, who, at from passages
        where source in ('messages', 'mail') and kind = 'message' and conversation = any($1)
          and at <= $2
        order by conversation, at desc`,
      [convs, now.toISOString()]
    );
    for (const m of r.rows)
      newest.set(m.conversation, {
        from: m.from_me ? 'you' : 'them',
        who: m.from_me ? null : m.who,
        at: new Date(m.at).toISOString()
      });
  }
  for (const k of rows) {
    // A thread is only a thread with someone on the other side.
    if (!k.who && !k.conversation) continue;
    const said = k.conversation ? newest.get(k.conversation) : undefined;
    const answered =
      k.reply?.trim() && k.reply_at
        ? { from: 'you' as const, who: null, at: new Date(k.reply_at).toISOString() }
        : null;
    const last =
      said && answered
        ? Date.parse(answered.at) > Date.parse(said.at)
          ? answered
          : said
        : (said ?? answered);
    if (last) out.set(k.id, last);
  }
  return out;
}

/**
 * What the user answered each item with when no reply is on its row: their own newest message
 * among its evidence, in their words.
 */
async function ownAnswers(rows: readonly KeeperNow[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const k of rows) if (k.reply?.trim()) out.set(k.id, k.reply.trim());
  const want = rows.filter((k) => !k.reply?.trim() && k.evidence?.length);
  if (!want.length) return out;
  const r = await (
    await memory()
  ).db.query<{ id: string; text: string }>(
    `select id, text from passages where id = any($1) and from_me = true order by at`,
    [want.flatMap((k) => k.evidence.map((e) => `msg:${e}`))]
  );
  const text = new Map(r.rows.map((p) => [p.id, p.text.trim()]));
  for (const k of want)
    for (const e of k.evidence) {
      const t = text.get(`msg:${e}`);
      if (t) out.set(k.id, t);
    }
  return out;
}

/** The most characters of their newest message an item's line carries. */
export const THEIR_NEWEST_CHARS = 280;

/**
 * The other side's newest message on each item, by id: the newest of its evidence messages the
 * user did not write, at or before `now`. One query for every item. A message is matched to its
 * item by the evidence ids the watcher stored, never by its words.
 */
export async function theirNewest(
  ids: readonly string[],
  now: Date
): Promise<Map<string, TheirNewest>> {
  const out = new Map<string, TheirNewest>();
  if (!ids.length) return out;
  const r = await (
    await memory()
  ).db.query<{ item: string; id: string; text: string; who: string | null; at: Date }>(
    `select distinct on (k.id) k.id as item, p.id, p.text, coalesce(p.who, k.who) as who, p.at
       from keepers k
       cross join lateral jsonb_array_elements_text(k.evidence) as e(mid)
       join passages p on p.id = 'msg:' || e.mid
      where k.id = any($1) and p.from_me is not true and p.at <= $2
      order by k.id, p.at desc, p.id`,
    [ids, now.toISOString()]
  );
  for (const m of r.rows)
    if (m.text.trim())
      out.set(m.item, {
        id: m.id,
        who: m.who,
        text: m.text.trim().slice(0, THEIR_NEWEST_CHARS),
        at: new Date(m.at).toISOString()
      });
  return out;
}

/** The person a row is with, by thing id (`keepers.person`), when the watcher found one. */
export const personOf = (k: Keeper): string | null =>
  (k as Keeper & { person?: string | null }).person ?? null;

/** Each picked row as a sheet item, with what hangs off it, read in one pass for all of them. */
async function sheetItems(
  picked: readonly KeeperNow[],
  settled: ReadonlyMap<string, ItemNow>,
  now: Date,
  read: TruthRead,
  placed: { inWindow: (k: KeeperNow) => boolean; ofPerson: (k: KeeperNow) => boolean }
): Promise<SheetItem[]> {
  const subjects = picked.map((k) => k.subject);
  const [words, answers, theirs, theirOwn, cal] = await Promise.all([
    lastWords(picked, now),
    ownAnswers(picked),
    theirNewest(
      picked.map((k) => k.id),
      now
    ),
    subjects.length
      ? standing({ subjects, sources: ['you'] }, read).then(
          (cs) => new Set(cs.map((c) => c.subject))
        )
      : new Set<string>(),
    withCalendar(
      picked.map((k) => ({
        id: k.id,
        due: k.due ? new Date(k.due).toISOString() : null,
        due_day: k.due_day,
        event_ref: k.event_ref ?? null
      })),
      now
    ).catch(() => [])
  ]);
  const differs = new Map(cal.map((c) => [c.id, c.calendar_differs]));
  return picked.map((k): SheetItem => {
    const state = stateOf(k);
    return {
      ref: k.subject,
      id: k.id,
      row: k,
      state,
      section: sectionOf({ ...state, kind: k.kind }),
      inWindow: placed.inWindow(k),
      ofPerson: placed.ofPerson(k),
      lastWord: words.get(k.id) ?? null,
      answered: answers.get(k.id) ?? null,
      theirs: theirs.get(k.id) ?? null,
      toldOn: theirOwn.has(k.subject),
      notes: notesOf(settled.get(k.id), now),
      calendar: differs.get(k.id) ?? null
    };
  });
}

/**
 * One list item as the sheet has it, as it stands at `now`, by id: what a change answers the AI
 * with, so a change that goes against the other side's newest words is seen in the same turn.
 * Null when no such item is on the list.
 */
export async function sheetItem(
  id: string,
  now: Date,
  opts: TruthRead = {}
): Promise<SheetItem | null> {
  const read: TruthRead = { now, ...(opts.gate ? { gate: opts.gate } : {}) };
  const { rows, settled } = await listRowsSettled({ ids: [id] }, read);
  if (!rows.length) return null;
  const [item] = await sheetItems(rows.slice(0, 1), settled, now, read, {
    inWindow: () => false,
    ofPerson: () => false
  });
  return item;
}

/**
 * The fact sheet for a window, as it stands at `now`. Items are the open list's rows due in the
 * window (with `wholeList`, every open item after them), each placed by `sectionOf`; events are
 * the occurrences in the window; told lines are the user's own standing words about any of them.
 * With a gate, what the rules hold back is left out (a screen passes none). Scam items never come.
 *
 * With `person` (a thing id), that person's other open items come too wherever their due falls,
 * and the occurrences their items are on in the next `TO_DUE_DAYS`, all by id (Get it ready).
 *
 * With `day`, the window is that user day as Your day reads it: every row found or due on it,
 * done ones too but never dismissed ones (`listRows` `during`), and every occurrence that overlaps
 * it, one that started the night before included.
 */
export async function factSheet(
  now: Date,
  window: SheetWindow,
  opts: TruthRead & { wholeList?: boolean; day?: Day; person?: string } = {}
): Promise<FactSheet> {
  const read: TruthRead = { now, ...(opts.gate ? { gate: opts.gate } : {}) };
  const day = opts.day;
  // A day before the window too: an overnight shift that started then is the window's.
  const [{ rows, settled }, evs, calRead] = await Promise.all([
    listRowsSettled(
      day ? { during: { from: window.from, to: window.to, day } } : { status: 'open' },
      read
    ),
    day
      ? events(window.from, window.to, read)
      : events(new Date(window.from.getTime() - DAY_MS), window.to, read),
    memory().then((m) => m.calendarRead())
  ]);
  const open = day ? rows : rows.filter((k) => k.kind !== 'scam');
  const inWindow = open.filter((k) => dueIn(dueOfRow(k), window));
  const person = !day && opts.person ? opts.person : null;
  const theirs = (k: KeeperNow) => !!person && personOf(k) === person;
  const rest =
    opts.wholeList || day
      ? open.filter((k) => !inWindow.includes(k))
      : open.filter((k) => !inWindow.includes(k) && theirs(k));
  const picked = [...inWindow.sort((a, b) => fallsAt(a) - fallsAt(b)), ...rest];
  const items = await sheetItems(picked, settled, now, read, {
    inWindow: (k) => inWindow.includes(k),
    ofPerson: theirs
  });
  const inside = (day ? evs : evs.filter((e) => eventIn(e, window))).sort((a, b) =>
    a.at.localeCompare(b.at)
  );
  const linked = person ? await personEvents(picked.filter(theirs), inside, now, read) : [];
  const shown = [...inside, ...linked].sort((a, b) => a.at.localeCompare(b.at));
  const refs = [...items.map((i) => i.ref), ...shown.map((e) => e.ref)];
  const told = refs.length
    ? (await standing({ touching: refs, sources: ['you'], slots: [null] }, read)).sort((a, b) =>
        a.saidAt.localeCompare(b.saidAt)
      )
    : [];
  return {
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    items,
    events: shown,
    told,
    readTo: calRead?.to ?? null,
    complete: !!calRead && Date.parse(calRead.to) >= window.to.getTime()
  };
}

/**
 * The occurrences a person's items are on (`keepers.event_ref`, the calendar's own id), from today
 * to `TO_DUE_DAYS` ahead, as they stand: by id, never by title. None already in `inside`.
 */
async function personEvents(
  rows: readonly KeeperNow[],
  inside: readonly EventNow[],
  now: Date,
  read: TruthRead
): Promise<EventNow[]> {
  const refs = new Set(rows.flatMap((k) => (k.event_ref ? [k.event_ref] : [])));
  if (!refs.size) return [];
  const from = startOfDay(dayOf(now));
  const ahead = await events(from, startOfDay(addDays(dayOf(now), TO_DUE_DAYS + 1)), read);
  const have = new Set(inside.map((e) => e.ref));
  return ahead.filter(
    (e) => !have.has(e.ref) && refs.has(eventRefOf(e.ref.slice('event:'.length)))
  );
}

/** The facts every reader must agree on for one item: where it sits, its due day, its status. */
export interface ItemFacts {
  section: ItemSection;
  due: Day | null;
  status: ItemState['status'];
}

/** An item's facts as the sheet holds them, for a reader to be checked against. */
export const factsOf = (i: SheetItem): ItemFacts => ({
  section: i.section,
  due: i.state.due ? dueDay(i.state.due) : null,
  status: i.state.status
});
