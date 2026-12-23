// A list item and its calendar event stay linked (docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md).
// Here in the truth layer: the event is read as it stands (`occurrences`, a move the user or its
// organiser made settled in), and the item as `listRow` gives it.
// The item keeps the calendar's own id for its event (`keepers.event_ref`), set when the sorter
// names the event a line is about (`keep`, by an id it was shown), when the watcher
// pairs a plan with an event, when Add to Calendar puts the item there, when an event a chat
// added or changed now falls when an item about it is due (`pairAfterChange`), and when a chat
// changed the item's date (`pairItem`). One matcher pairs them all (`eventsFor`): the same title,
// exactly, at the same time; no words or meaning are read. Anything else is linked by id, when the
// AI or the person names the other. A move that gives the event a new id hands the new id to its
// items (`handLink`), and a link whose event is gone is replaced (`linkEvent`).
// The list pairs with the event as it stands (`calendarAsItStands`); "Your calendar still says"
// compares the item with the calendar's own entry, and names who moved it when a message did. A
// Fix changes the one the user picks: the item, or the event, the event only through the calendar
// switch's rules (`calendarChangesOn`) and never one someone else organised.
// docs/decisions/2026-12-08_the-list-and-the-calendar-read-one-time.md,
// docs/decisions/2026-12-09_every-screen-reads-the-one-item-state.md
import {
  addDays,
  DAY_MS,
  HOUR_MS,
  dayOf,
  dueDay,
  dueFrom,
  dueStart,
  startOfDay,
  type AccessChoice,
  type Day,
  type Due
} from '@uuli/contract';
import { memory, type Db } from '@uuli/memory';
import { available } from '@uuli/platform';
import type { CalendarDiffers } from '#lib/keepers/types.ts';
import { calendarChangesOn } from '../live/calendar-turn.ts';
import { sameTextKey } from './held-about.ts';
import { listRow } from './list.ts';
import { events, occurrences, type EventNow } from './now.ts';
import { sayDue } from './say.ts';

/** The calendar's own id for an event, from an occurrence's id (`<event id>@<start>`). */
export const eventRefOf = (aheadId: string): string => aheadId.split('@')[0];

/**
 * Links an item to its calendar event. A link the item already has is kept while its event is still
 * on the calendar; one whose event is gone (removed, or moved to a new id) is replaced, so an item
 * never stays tied to an event that no longer is (Jodie, eval 16).
 */
export async function linkEvent(db: Db, id: string, ref: string): Promise<void> {
  await db.query(
    `update keepers set event_ref = $2 where id = $1 and (event_ref is null
       or not exists (select 1 from calendar_ahead where split_part(calendar_ahead.id, '@', 1) = keepers.event_ref))`,
    [id, ref]
  );
}

/**
 * After a move gave an event a new id (one occurrence of a repeat moved, or the calendar wrote it
 * again), the items linked to the old id take the new one: every one when the old id has no
 * occurrence left, else those due when the moved occurrence was or now is. Gives the ids it moved.
 */
export async function handLink(
  db: Db,
  from: string,
  to: string,
  was: Falls,
  now: Falls
): Promise<string[]> {
  if (!from || !to || from === to) return [];
  const left = await db.query(
    `select 1 from calendar_ahead where split_part(id, '@', 1) = $1 limit 1`,
    [from]
  );
  const r = await db.query<{ id: string; due: string | Date | null; due_day: string | null }>(
    `select id, due, due_day::text as due_day from keepers where event_ref = $1`,
    [from]
  );
  const moved = r.rows.filter((k) => {
    if (!left.rows.length) return true;
    const due = dueFrom(
      k.due ? new Date(k.due).toISOString() : null,
      k.due_day ? (k.due_day.slice(0, 10) as Day) : null
    );
    return !!due && (!disagree(due, was) || !disagree(due, now));
  });
  if (moved.length)
    await db.query(`update keepers set event_ref = $2 where id = any($1)`, [
      moved.map((k) => k.id),
      to
    ]);
  return moved.map((k) => k.id);
}

/** How far from an item's due a calendar is read for its event, and a repeat's occurrence is its. */
const PAIR_REACH_MS = 1.5 * DAY_MS;

/** An item as the matcher reads it. */
export interface PairItem {
  id: string;
  title: string;
  due: Due;
}

/** An event as the matcher reads it. */
export interface PairEvent {
  start: string;
  title: string;
  cancelled?: boolean;
  allDay?: boolean;
  day?: Day;
}

/**
 * The calendar event each item is, by item id: not cancelled, within a day and a half of its due
 * (`PAIR_REACH_MS`), the same title exactly (case, spacing and punctuation aside, `sameTextKey`);
 * the nearest when there are several. No words are matched and no meaning read: an item and an
 * event with other titles are linked only by id, when the AI's tool or the person names the other
 * (`docs/decisions/2026-12-09_a-match-is-an-id-the-ai-named.md`). The one matcher: the watcher's
 * `refresh`, an event a chat made or moved (`pairAfterChange`) and a chat's change to an item
 * (`pairItem`) all ask it, so the list and the calendar agree.
 */
export async function eventsFor<E extends PairEvent>(
  items: readonly PairItem[],
  events: readonly E[]
): Promise<Map<string, E>> {
  const out = new Map<string, { e: E; apart: number }>();
  for (const k of items) {
    const at = dueStart(k.due).getTime();
    const title = sameTextKey(k.title);
    for (const e of events) {
      if (e.cancelled || !title || sameTextKey(e.title) !== title) continue;
      const apart = Math.abs(new Date(e.start).getTime() - at);
      if (apart > PAIR_REACH_MS) continue;
      const best = out.get(k.id);
      if (!best || apart < best.apart) out.set(k.id, { e, apart });
    }
  }
  return new Map([...out].map(([id, x]) => [id, x.e]));
}

/**
 * After a chat changed an item's date, the item pairs with the calendar event it now is, by the
 * one matcher (`eventsFor`), and is linked to it: "Add to Calendar" no longer shows, and a later
 * move of either one is seen (Ray, eval 16: his fix in chat linked nothing until a new message
 * came). An item already linked to an event still on the calendar keeps it. Gives the event's id
 * it linked, or null.
 */
export async function pairItem(id: string, now = new Date()): Promise<string | null> {
  const k = await listRow(id, { now });
  if (!k || k.kind === 'scam' || (k.status !== 'open' && k.status !== 'maybe-changed')) return null;
  const due = dueFrom(k.due ? new Date(k.due).toISOString() : null, (k.due_day as Day) ?? null);
  if (!due) return null;
  const at = dueStart(due).getTime();
  const near = await calendarAsItStands(
    new Date(at - PAIR_REACH_MS),
    new Date(at + PAIR_REACH_MS),
    now
  ).catch(() => [] as StandingEvent[]);
  const [ev] = (await eventsFor([{ id, title: k.title, due }], near)).values();
  if (ev?.eventId === undefined) return null;
  const ref = String(ev.eventId);
  const db = (await memory()).db;
  await linkEvent(db, id, ref);
  const r = await db.query<{ event_ref: string | null }>(
    `select event_ref from keepers where id = $1`,
    [id]
  );
  return r.rows[0]?.event_ref === ref ? ref : null;
}

/** When something falls on the calendar: its start, and its day when it is all day. */
type Falls = { at: string; allDay: boolean; day?: Day | null };

/** When an occurrence falls, as an item's due would: its day when all day, else its start. */
const dueOfRow = (row: Falls): Due =>
  row.allDay ? { day: (row.day ?? dayOf(new Date(row.at))) as Day } : { at: row.at };

/**
 * An occurrence as the link reads it: its id and when the calendar's own entry has it, and, when a
 * message or the user's word moved it, when it stands and who moved it.
 */
type Occurrence = Pick<EventNow, 'at' | 'allDay' | 'day' | 'invited'> & {
  id: string;
  stands?: { at: string; day: Day | null; said: string };
};

/**
 * The calendar's own start for an occurrence, from its id (`<event id>@<start>`, as the calendar
 * read writes it): where the entry is before any move a message or the user's word settled in.
 */
function entryStart(id: string): string | null {
  const at = Date.parse(id.slice(id.lastIndexOf('@') + 1));
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

/**
 * Who moved an occurrence from its calendar entry, and to when, in Uuli's words ("A message on Tue
 * 8 Dec moved it to Sun 13 Dec, 1 PM."), or null when it stands where the calendar has it.
 */
export function movedWords(e: EventNow, now: Date): string | null {
  const id = e.ref.slice('event:'.length);
  const entry = entryStart(id);
  const by = e.slots['event.start']?.by;
  if (!entry || !by?.claim) return null;
  const moved = e.allDay
    ? !!e.day && e.day !== dayOf(new Date(entry))
    : Math.abs(Date.parse(e.at) - Date.parse(entry)) > 60_000;
  if (!moved) return null;
  const to = sayDue(e.allDay && e.day ? { day: e.day } : { at: e.at }, now);
  const on =
    by.at && !Number.isNaN(Date.parse(by.at)) ? sayDue({ day: dayOf(new Date(by.at)) }, now) : null;
  if (by.source === 'you') return `You told Uuli${on ? ` on ${on}` : ''} it is ${to}.`;
  if (by.source.startsWith('person:'))
    return `A message${on ? ` on ${on}` : ''} moved it to ${to}.`;
  return `Uuli read that it moved to ${to}.`;
}

/**
 * Whether an item's due and its event's time disagree: another day for a day item or an all-day
 * event, more than a minute apart for two times.
 */
export function disagree(due: Due, row: Falls): boolean {
  const theirs = dueOfRow(row);
  if ('day' in due || 'day' in theirs) return dueDay(due) !== dueDay(theirs);
  return Math.abs(dueStart(due).getTime() - Date.parse(row.at)) > 60_000;
}

/**
 * The occurrence of each linked event nearest each item's due, by item id, as the calendar's own
 * entry has it, with where it stands when a message or the user's word moved it. A repeating event
 * has one row per occurrence: the nearest one, at either time, is the item's.
 */
async function occurrencesOf(
  db: Db,
  items: { id: string; event_ref: string; due: Due }[],
  now: Date
): Promise<Map<string, Occurrence>> {
  if (!items.length) return new Map();
  const refs = [...new Set(items.map((k) => k.event_ref))];
  const r = await db.query<{ id: string }>(
    `select id from calendar_ahead where split_part(id, '@', 1) = any($1)`,
    [refs]
  );
  const rows: Occurrence[] = (await occurrences({ ids: r.rows.map((x) => x.id) }))
    .filter((e) => e.on)
    .map((e) => {
      const id = e.ref.slice('event:'.length);
      const said = movedWords(e, now);
      const entry = entryStart(id);
      if (!said || !entry) return { ...e, id };
      // The calendar's own entry, and where it stands beside it.
      const entryDay = e.allDay ? dayOf(new Date(entry)) : null;
      return { ...e, id, at: entry, day: entryDay, stands: { at: e.at, day: e.day, said } };
    });
  const out = new Map<string, Occurrence>();
  for (const k of items) {
    const at = dueStart(k.due).getTime();
    const apart = (row: Occurrence) =>
      Math.min(
        Math.abs(Date.parse(row.at) - at),
        row.stands ? Math.abs(Date.parse(row.stands.at) - at) : Infinity
      );
    // One occurrence is the item's wherever it went; of a repeat, only one within the reach a pair
    // is made in, so a week's other occurrence never says the item's day is wrong (Jodie, eval 16).
    const series = rows.filter((row) => eventRefOf(row.id) === k.event_ref);
    const near = series
      .filter((row) => series.length === 1 || apart(row) <= PAIR_REACH_MS)
      .sort((a, b) => apart(a) - apart(b))[0];
    if (near) out.set(k.id, near);
  }
  return out;
}

/**
 * Each row with `calendar_differs` laid over it: where the calendar's own entry has its linked
 * event, when that is not when the item is due, and who moved it when a message or the user's
 * word did. Rows with no link, no date, or that agree with the entry get null.
 */
export async function withCalendar<
  K extends {
    id: string;
    due: string | null;
    due_day: Day | string | null;
    event_ref?: string | null;
  }
>(rows: K[], now = new Date()): Promise<(K & { calendar_differs: CalendarDiffers | null })[]> {
  // A restored event is historical. Without a calendar reader there is no current time to compare.
  if (!available('calendar')) return rows.map((k) => ({ ...k, calendar_differs: null }));
  const linked = rows.flatMap((k) => {
    const due = dueFrom(k.due ? new Date(k.due).toISOString() : null, (k.due_day as Day) ?? null);
    return k.event_ref && due ? [{ id: k.id, event_ref: k.event_ref, due }] : [];
  });
  if (!linked.length) return rows.map((k) => ({ ...k, calendar_differs: null }));
  const mem = await memory();
  const found = await occurrencesOf(mem.db, linked, now).catch(() => new Map());
  const canChange = calendarChangesOn(await mem.getSetting<AccessChoice>('access'));
  const dues = new Map(linked.map((k) => [k.id, k.due]));
  return rows.map((k) => {
    const row = found.get(k.id);
    const due = dues.get(k.id);
    if (!row || !due || !disagree(due, row)) return { ...k, calendar_differs: null };
    return {
      ...k,
      calendar_differs: {
        event: row.id,
        at: row.allDay ? (row.day ?? dayOf(new Date(row.at))) : row.at,
        allDay: row.allDay,
        canMove: canChange && !row.invited,
        invited: row.invited,
        ...(row.stands ? { movedBy: row.stands.said } : {})
      }
    };
  });
}

/**
 * The calendar ahead as the list pairs with it: each occurrence where it stands (a move a message
 * or the user's word settled in), with who moved it when that is not where the calendar has it.
 * The watcher's `refresh` reads this, so the list and "Your calendar" never read two times
 * (Arjun, eval 14: the list kept the calendar's Saturday while a message had moved it to Sunday).
 */
export async function calendarAsItStands(
  from: Date,
  to: Date,
  now = new Date()
): Promise<StandingEvent[]> {
  return (await events(from, to, { now })).map((e) => {
    const said = movedWords(e, now);
    return {
      eventId: eventRefOf(e.ref.slice('event:'.length)),
      title: e.title ?? '',
      start: e.at,
      allDay: e.allDay,
      ...(e.allDay && e.day ? { day: e.day } : {}),
      cancelled: !e.on,
      ...(said ? { movedBy: said } : {})
    };
  });
}

/** How far back and ahead the list reads the calendar: as far as the calendar ahead keeps it. */
const LIST_BACK_DAYS = 2;
const LIST_AHEAD_DAYS = 120;

/**
 * The calendar ahead as it stands, for the watcher's `refresh`, read only when an open plan has a
 * date: each pass pairs with the whole calendar Uuli keeps, not only the events a read just
 * logged, so a plan finds its event after a chat moved it too.
 */
export async function calendarForList(db: Db, now = new Date()): Promise<StandingEvent[]> {
  if (!available('calendar')) return [];
  const r = await db.query(
    `select 1 from keepers where kind = 'plan' and status in ('open', 'maybe-changed')
       and (due is not null or due_day is not null) limit 1`
  );
  if (!r.rows.length) return [];
  return calendarAsItStands(
    new Date(now.getTime() - LIST_BACK_DAYS * DAY_MS),
    new Date(now.getTime() + LIST_AHEAD_DAYS * DAY_MS),
    now
  ).catch((e: unknown) => {
    console.error('uuli: the list could not read the calendar as it stands', e);
    return [];
  });
}

/** An occurrence as the list pairs an item with it (`refresh`, `eventsFor`). */
export interface StandingEvent {
  /** The calendar's own id for the event, as `keepers.event_ref` keeps it. */
  eventId?: string | number;
  title: string;
  start: string;
  allDay?: boolean;
  day?: Day;
  cancelled?: boolean;
  /** Who moved it from the calendar's own entry, in Uuli's words; absent when it stands there. */
  movedBy?: string;
}

/**
 * After a chat or Add to Calendar added or moved an event, the open items it now is are linked to
 * it, on your calendar, and a question about their day is settled: an item due exactly when the
 * event now falls (the same day for a day), the same thing by the one matcher (`eventsFor`). Callum and Bron, eval 14: the event moved to the item's time and the
 * item still said "heard once" and asked which Monday. Gives the ids it linked.
 */
export async function pairAfterChange(
  ev: { ref: string; title: string; at: string; allDay: boolean; day?: Day | null },
  now = new Date()
): Promise<string[]> {
  const db = (await memory()).db;
  const r = await db.query<{
    id: string;
    title: string;
    due: string | Date | null;
    due_day: string | null;
    confidence: string;
    ask_again: boolean;
  }>(
    `select id, title, due, due_day::text as due_day, confidence, ask_again from keepers
     where status in ('open', 'maybe-changed') and kind <> 'scam' and event_ref is null
       and (due is not null or due_day is not null)`
  );
  const at = ev.allDay ? { ...ev, day: ev.day ?? dayOf(new Date(ev.at)) } : ev;
  const when = r.rows.flatMap((k) => {
    const due = dueFrom(
      k.due ? new Date(k.due).toISOString() : null,
      k.due_day ? (k.due_day.slice(0, 10) as Day) : null
    );
    return due && !disagree(due, at) ? [{ k, due }] : [];
  });
  if (!when.length) return [];
  const partner = {
    start: ev.at,
    title: ev.title,
    allDay: ev.allDay,
    ...(at.day ? { day: at.day } : {})
  };
  const paired = await eventsFor(
    when.map(({ k, due }) => ({ id: k.id, title: k.title, due })),
    [partner]
  );
  const linked: string[] = [];
  for (const { k } of when.filter((x) => paired.has(x.k.id))) {
    await linkEvent(db, k.id, ev.ref);
    linked.push(k.id);
    if (k.confidence === 'on-calendar' && !k.ask_again) continue;
    // On the calendar now: a question about its day is answered, and the AI's Undo of that
    // question goes with it, as `refresh` does for a plan the calendar confirms.
    await db.query(
      `update keepers set confidence = 'on-calendar', ask_again = false, checked = $2,
         ai_change = case when ask_again then null else ai_change end,
         history = history || $3::jsonb
       where id = $1`,
      [
        k.id,
        now.toISOString(),
        JSON.stringify([
          { at: now.toISOString(), change: `On your calendar, ${sayDue(dueOfRow(at), now)}` }
        ])
      ]
    );
  }
  return linked;
}

/** What following an item's move on its calendar event did. */
export type Followed =
  | { moved: true; change: string; card: string }
  | { moved: false; why: string; at: string; allDay: boolean };

/**
 * After the user moved an item, its linked event follows when it disagrees: the same change a
 * chat's move_event makes, at once, with a card and Undo under their line, because their own words
 * asked for the move. With the calendar switch off, or an event someone else organised, nothing on
 * the calendar changes and the answer says why. Null when the item has no linked event, or it
 * already agrees.
 */
export async function followOnCalendar(
  id: string,
  opts: { chat: string | null; line: string | null },
  now = new Date()
): Promise<Followed | null> {
  const k = await listRow(id, { now });
  if (!k?.event_ref) return null;
  const [row] = await withCalendar([k], now);
  const differs = row?.calendar_differs;
  if (!differs) return null;
  if (!differs.canMove)
    return {
      moved: false,
      why: differs.invited
        ? 'someone else organised the event, so only they can move it'
        : '"Change your calendar when you ask" is off in Settings',
      at: differs.at,
      allDay: differs.allDay
    };
  const due = dueFrom(k.due ? new Date(k.due).toISOString() : null, (k.due_day as Day) ?? null)!;
  const made = await moveEventTo(differs.event, due, { ...opts, item: id }, now);
  if ('why' in made) return { moved: false, why: made.why, at: differs.at, allDay: differs.allDay };
  return { moved: true, change: made.change, card: made.card };
}

/**
 * Moves one calendar occurrence to an item's due, keeping its length: the event's Fix on Your list
 * and a chat's move of a linked item. Journaled with Undo (`live/calendar.ts`).
 */
export async function moveEventTo(
  event: string,
  due: Due,
  opts: { chat?: string | null; line?: string | null; item?: string },
  now = new Date()
): Promise<{ change: string; card: string } | { why: string }> {
  const [row] = await (await memory()).calendarAhead({ ids: [event] });
  if (!row) return { why: 'That event is not on your calendar any more.' };
  if (row.invited) return { why: 'Someone else organised that event, so only they can move it.' };
  const cal = await import('../live/calendar.ts');
  const length = row.end ? Date.parse(row.end) - Date.parse(row.at) : HOUR_MS;
  const allDay = row.allDay || 'day' in due;
  const start = allDay ? startOfDay(dueDay(due)) : dueStart(due);
  const end = allDay
    ? startOfDay(addDays(dueDay(due), Math.max(1, Math.round(length / DAY_MS))))
    : new Date(start.getTime() + length);
  const made = await cal.newChange(
    {
      source: 'move_event',
      plan: {
        op: 'change',
        ref: { id: eventRefOf(row.id), title: row.title, start: row.at, calendar: row.calendar },
        patch: { start: start.toISOString(), end: end.toISOString() }
      },
      title: row.title,
      now: true,
      chat: opts.chat ?? null,
      line: opts.line ?? null,
      ...(opts.item ? { item: opts.item } : {}),
      event
    },
    now
  );
  if ('why' in made) return made;
  return { change: made.change.id, card: made.change.card };
}
