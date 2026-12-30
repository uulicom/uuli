// A chat's calendar tools on `/mcp/local`: add_event, move_event, rename_event and remove_event,
// each on one event of the user's own, through the same store the calendar is read from
// (`calendar-store.ts`). A change the user's own words this turn ask for is made at once, with
// Undo; any other waits on a card for their one-tap Yes. Every change is journaled with the event
// as it was, so Undo puts it back. Never an event someone else organised, never a calendar the
// user cannot change, never by opening Calendar. Every card, Done line and answer names the
// calendar. No code holds an event's words: the chat's AI is told who sees each calendar, as the
// person said it (`seenLines`), and applies their privacy rules to what it writes there. Nothing
// leaves the Mac: the ledger is not involved beyond the tool's own line back to the AI.
// docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
// docs/decisions/2026-12-09_an-event-is-checked-for-who-sees-its-calendar.md
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { addDays, clock, dayOf, startOfDay, type Day, type Due } from '@uuli/contract';
import { memory, uuliHome } from '@uuli/memory';
import { ownWords } from '../chat/own-words.ts';
import { judge } from '../core/door.ts';
import { calendarsSeen } from '../life/picks.ts';
import { calendarTitles, occurrences } from '../truth/now.ts';
import { sayDay } from '../watch/keepers.ts';
import { YOU } from '../you.ts';
import {
  calendarStore,
  WHY,
  type Answer,
  type CalendarStore,
  type EventImage,
  type EventPatch,
  type EventRef,
  type NewEvent,
  type StoreWhy
} from './calendar-store.ts';
import { followEvent, itemForEvent, readToolDue, type ListTurn } from './list.ts';
import type { LiveLine, LiveRead } from './lines.ts';

import { chatConsent, whyWaiting, type ToolCall } from './consent.ts';
import {
  type CalendarDone,
  type CalendarSource,
  type CalendarToolName,
  type CalendarTurn
} from './calendar-turn.ts';

export {
  calendarChangesOn,
  calendarTurn,
  type CalendarDone,
  type CalendarSource,
  type CalendarToolName,
  type CalendarTurn
} from './calendar-turn.ts';

/** The calendar tools, each its own way out with its own line in What left this Mac. */
export const CALENDAR_TOOL_NAMES: readonly CalendarToolName[] = [
  'add_event',
  'move_event',
  'rename_event',
  'remove_event'
];

// ---------------------------------------------------------------------------------------------
// The journal: every change with the event as it was and as Uuli left it.

/** What a change does, kept so a Yes can run it later and Undo can reverse it. */
export type Plan =
  | { op: 'add'; event: NewEvent }
  | { op: 'change'; ref: EventRef; patch: EventPatch }
  | { op: 'remove'; ref: EventRef };

export interface CalendarChange {
  id: string;
  at: string;
  chat: string | null;
  line: string | null;
  source: CalendarSource;
  /**
   * `retired`: a waiting card Uuli took back, because the event changed since or a newer card for
   * the same change replaced it (`why`).
   */
  state: 'waiting' | 'done' | 'undone' | 'declined' | 'retired';
  plan: Plan;
  /** The card's words: what it will do while it waits, what it did once done. */
  card: string;
  before: EventImage | null;
  after: EventImage | null;
  /** The list item an Add to Calendar came from. */
  item?: string;
  /** The calendar occurrence a Fix card is for (`calendar_ahead` id). */
  event?: string;
  /** Why a card was retired, in Uuli's words. */
  why?: string;
}

/** How long a change is kept for Undo. */
const KEEP_DAYS = 30;
const journalPath = () => join(uuliHome(), 'changes', 'calendar.json');

const offered = new Set<(id: string) => void>();
export function watchCalendarOffers(listener: (id: string) => void) {
  offered.add(listener);
  return () => offered.delete(listener);
}

export function calendarChanges(): CalendarChange[] {
  const p = journalPath();
  if (!existsSync(p)) return [];
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as CalendarChange[];
  } catch {
    return [];
  }
}

function saveChanges(all: CalendarChange[]): void {
  const cut = Date.now() - KEEP_DAYS * 86_400_000;
  const kept = all.filter((c) => Date.parse(c.at) >= cut || c.state === 'waiting');
  mkdirSync(join(uuliHome(), 'changes'), { recursive: true, mode: 0o700 });
  const tmp = `${journalPath()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(kept, null, 1), { mode: 0o600 });
  renameSync(tmp, journalPath());
}

function keepChange(c: CalendarChange): void {
  saveChanges([...calendarChanges().filter((x) => x.id !== c.id), c]);
}

export const changeOf = (id: string): CalendarChange | null =>
  calendarChanges().find((c) => c.id === id) ?? null;

/** An instant as one string, whatever form it came in. */
const instant = (at: string) => new Date(at).toISOString();
/** A calendar read's occurrence id with its start as `instant` writes it. */
const instantId = (id: string) => {
  const at = id.lastIndexOf('@');
  const start = at < 0 ? NaN : Date.parse(id.slice(at + 1));
  return Number.isNaN(start) ? id : `${id.slice(0, at)}@${new Date(start).toISOString()}`;
};

/**
 * The occurrence a change is about, as the calendar read names it (`<store id>@<start>`), or null
 * for a new event. A Fix card names it itself.
 */
function occurrenceOf(c: CalendarChange): string | null {
  if (c.event) return instantId(c.event);
  if (c.plan.op === 'add') return null;
  const ref = c.plan.ref;
  return `${ref.id ?? ref.title.trim().toLowerCase()}@${instant(ref.start)}`;
}

/** What kind of change a card makes: a Fix is a move. */
function kindOf(c: CalendarChange): 'add' | 'move' | 'rename' | 'remove' {
  if (c.plan.op !== 'change') return c.plan.op;
  return c.plan.patch.start ? 'move' : 'rename';
}

const RETIRED = {
  moved: 'Uuli changed that event since, so this card is gone.',
  newer: 'A newer card for the same event took its place.',
  gone: 'That event is not on your calendar as it was any more, so Uuli left it alone. Ask in a chat if it still needs changing.',
  there: 'Your calendar already has it at that time.'
};

/** A waiting card taken back: the journal keeps it, said as retired, and the card goes. */
async function retire(c: CalendarChange, why: string): Promise<void> {
  c.state = 'retired';
  c.why = why;
  keepChange(c);
  await dropCard(c);
}

/**
 * One card per change to an event: once a change is made, the waiting cards it made stale go (a
 * move makes every waiting move or Fix for that occurrence stale; a removal, every card for it),
 * and a new waiting card replaces an older one of the same kind. A waiting card of another kind
 * stays and follows the event by its id on Yes (`confirmChange`).
 */
async function retireStale(c: CalendarChange): Promise<void> {
  const at = occurrenceOf(c);
  if (!at) return;
  const kind = kindOf(c);
  for (const o of calendarChanges()) {
    if (o.id === c.id || o.state !== 'waiting' || occurrenceOf(o) !== at) continue;
    if (c.state === 'done' && (kind === 'remove' || kindOf(o) === kind))
      await retire(o, RETIRED.moved);
    else if (c.state === 'waiting' && kindOf(o) === kind) await retire(o, RETIRED.newer);
  }
}

// ---------------------------------------------------------------------------------------------
// Words.

const quoted = (t: string) => `"${t.length > 70 ? `${t.slice(0, 69).trimEnd()}…` : t}"`;

/** A calendar as a card says it: "the Work calendar", or "your calendar" when the store gave no name. */
const onCalendar = (name: string | null | undefined) =>
  name?.trim() ? `the ${name.trim()} calendar` : 'your calendar';

/** The calendar a plan is on: the one an add goes to, else the event's own. */
const planCalendar = (plan: Plan): string =>
  (plan.op === 'add' ? plan.event.calendar : plan.ref.calendar)?.trim() ?? '';

/** The calendar a change is on, as the store last named it. */
const calendarOf = (c: CalendarChange): string =>
  c.after?.calendar || c.before?.calendar || planCalendar(c.plan);

/** When an event is, in words: "Sat 6 Dec, 11:00 AM" or "Sat 6 Dec, all day". */
export function whenSaid(e: { start: string; allDay: boolean }, now: Date): string {
  if (e.allDay) return `${sayDay({ day: dayOf(new Date(e.start)) }, now)}, all day`;
  return sayDay({ at: e.start }, now);
}

/** What a plan will do, as its waiting card says it, naming the calendar. */
function planWords(plan: Plan, title: string, now: Date): string {
  const on = onCalendar(planCalendar(plan));
  if (plan.op === 'add')
    return `Add ${quoted(plan.event.title)} to ${on}, ${whenSaid(plan.event, now)}?`;
  if (plan.op === 'remove') return `Take ${quoted(title)} off ${on}?`;
  if (plan.patch.title && !plan.patch.start)
    return `Rename ${quoted(title)} on ${on} to ${quoted(plan.patch.title)}?`;
  return `Move ${quoted(title)} on ${on} to ${whenSaid({ start: plan.patch.start!, allDay: false }, now)}?`;
}

/** What a change did, as its card and the Done line say it once done, naming the calendar. */
function doneWords(c: CalendarChange, now: Date): string {
  const p = c.plan;
  const on = onCalendar(calendarOf(c));
  if (p.op === 'add' && c.after)
    return `Added ${quoted(c.after.title)} to ${on}, ${whenSaid(c.after, now)}`;
  if (p.op === 'remove' && c.before) return `Took ${quoted(c.before.title)} off ${on}`;
  if (p.op === 'change' && c.before && c.after) {
    if (c.after.title !== c.before.title && c.after.start === c.before.start)
      return `Renamed ${quoted(c.before.title)} to ${quoted(c.after.title)} on ${on}`;
    return `Moved ${quoted(c.after.title)} to ${whenSaid(c.after, now)}, on ${on}`;
  }
  return c.card;
}

// ---------------------------------------------------------------------------------------------
// Running, confirming and undoing a change.

/** The store's answer said why nothing changed, in Uuli's words. */
export const whyWords = (why: StoreWhy, detail?: string) =>
  why === 'failed' && detail ? `${WHY.failed} (${detail.slice(0, 160)})` : WHY[why];

/**
 * After a change, the calendar is read again, so every answer and screen reads it as it is now.
 * EventKit writes Calendar's own store a moment later.
 */
export async function readCalendarAgain(store: CalendarStore, now = new Date()): Promise<void> {
  if (store.kind === 'mac') await new Promise((r) => setTimeout(r, 1_500));
  try {
    const [{ readSource }, { calendarSource, CALENDAR_READ_KIND }, { PROCESSORS }, { inLogTurn }] =
      await Promise.all([
        import('../sources/read.ts'),
        import('../sources/calendar.ts'),
        import('../processors/index.ts'),
        import('../processors/run.ts')
      ]);
    // The last read's events leave the log first, as a sweep's do once every listener passed them:
    // an event still logged is not logged again, and the read would then hold none of it. A
    // listener that has not run (noting is off) has nothing to lose: each read logs the window
    // afresh.
    const mem = await memory();
    await inLogTurn(async () => {
      const head = await mem.headSeq();
      await mem.pruneEvents('calendar-event', head);
      await mem.pruneEvents(CALENDAR_READ_KIND, head);
    });
    await readSource(calendarSource, { now, processors: PROCESSORS });
  } catch (e) {
    console.error('uuli: could not read the calendar again after a change', e);
  }
}

/** The id the calendar read gives an occurrence now, found by its start and title. */
export async function aheadIdOf(e: EventImage): Promise<string | null> {
  const r = await (
    await memory()
  ).db.query<{ id: string }>(
    `select id from calendar_ahead where at = $1 and lower(title) = lower($2) order by id limit 1`,
    [e.start, e.title]
  );
  return r.rows[0]?.id ?? null;
}

/** Runs a change's plan on the store, journals it with the event as it was, and reads again. */
async function run(c: CalendarChange, store: CalendarStore, now: Date): Promise<Answer<object>> {
  let r: Answer<{ before?: EventImage; event?: EventImage }>;
  if (c.plan.op === 'add') r = await store.add(c.plan.event);
  else if (c.plan.op === 'change') r = await store.change(c.plan.ref, c.plan.patch);
  else r = await store.remove(c.plan.ref);
  if (!r.ok) return r;
  c.before = r.before ?? null;
  c.after = r.event ?? null;
  c.state = 'done';
  c.card = doneWords(c, now);
  keepChange(c);
  await retireStale(c);
  // The scan's copy of the occurrence as it was goes before the read: it would say the old time
  // or title to every reader of Memory (a blind run, 8 Dec: six testers' next answers did).
  if (c.before) await forgetScanCopy(c.before, c.after);
  await readCalendarAgain(store, now);
  if (c.after) await pairWithItems(c.after, now);
  return { ok: true };
}

/**
 * After a move, the items linked to the event keep their link: when the moved occurrence has a new
 * id (one occurrence of a repeat, or the calendar wrote it again), the items take it (`handLink`).
 * Runs after the items followed the event, which find them by the old id (Jodie, eval 16: the item
 * kept the old id and read another week's occurrence).
 */
async function handOver(c: CalendarChange): Promise<void> {
  if (c.plan.op !== 'change' || !c.plan.patch.start || !c.before || !c.after) return;
  try {
    const from = c.plan.ref.id;
    const id = await aheadIdOf(c.after);
    if (!from || !id) return;
    const { eventRefOf, handLink } = await import('../truth/linked-event.ts');
    const fall = (e: EventImage) => ({
      at: new Date(e.start).toISOString(),
      allDay: e.allDay,
      ...(e.allDay ? { day: dayOf(new Date(e.start)) } : {})
    });
    await handLink((await memory()).db, from, eventRefOf(id), fall(c.before), fall(c.after));
  } catch (err) {
    console.error('uuli: the list could not keep its link to a moved event', err);
  }
}

/**
 * After an event was added or moved, the open items due exactly when it now falls that are about
 * it are linked to it and on your calendar (`pairAfterChange`): Callum's CW2 and Bron's van
 * service, eval 14, still said "heard once" after the event moved to their time.
 */
async function pairWithItems(e: EventImage, now: Date): Promise<void> {
  try {
    const id = await aheadIdOf(e);
    if (!id) return;
    const { eventRefOf, pairAfterChange } = await import('../truth/linked-event.ts');
    await pairAfterChange(
      {
        ref: eventRefOf(id),
        title: e.title,
        at: new Date(e.start).toISOString(),
        allDay: e.allDay,
        ...(e.allDay ? { day: dayOf(new Date(e.start)) } : {})
      },
      now
    );
  } catch (err) {
    console.error('uuli: the list could not pair with a changed event', err);
  }
}

/**
 * Deletes the scan's Memory node for the occurrence `e` was, found by its start and title, and
 * moves its title passage to where the change left it (`after`), or deletes it on a rename or a
 * removal, so recall and search_memory read only the new time.
 */
async function forgetScanCopy(e: EventImage, after: EventImage | null): Promise<void> {
  try {
    const mem = await memory();
    const id = await aheadIdOf(e);
    if (id) await mem.forgetScanCopies([id]);
    await mem.settleScanTitle(
      { title: e.title, at: e.start },
      after ? { title: after.title, at: after.start } : null
    );
  } catch (err) {
    console.error('uuli: could not forget the scan copy of a changed event', err);
  }
}

/** A card under the user's line: what changed with Undo, or what waits with Yes and Not now. */
export interface CalendarCard {
  id: string;
  text: string;
  fresh: false;
  cares: [];
  tool: CalendarSource;
  /** The change's id in the journal. */
  calendar: string;
  eventTitle?: string;
  eventWhen?: string;
  /** The calendar the event is on, or goes on, as the store names it. */
  on?: string;
  waiting?: true;
}

const cardId = (change: string) => `calendar:${change}`;

async function putCard(c: CalendarChange): Promise<void> {
  if (!c.line) return;
  const on = calendarOf(c);
  const plan = c.plan;
  const event =
    c.after ??
    (plan.op === 'add'
      ? plan.event
      : plan.op === 'change'
        ? { ...plan.ref, ...plan.patch }
        : plan.ref);
  const card: CalendarCard = {
    eventTitle: event.title,
    eventWhen: whenSaid(
      { start: event.start, allDay: 'allDay' in event && event.allDay === true },
      new Date(c.at)
    ),
    id: cardId(c.id),
    text: c.card,
    fresh: false,
    cares: [],
    tool: c.source,
    calendar: c.id,
    ...(on ? { on } : {}),
    ...(c.state === 'waiting' ? { waiting: true as const } : {})
  };
  const db = (await memory()).db;
  const r = await db.query<{ noted: CalendarCard[] | null }>(
    `select noted from chat_messages where id = $1`,
    [c.line]
  );
  const rest = (r.rows[0]?.noted ?? []).filter((n) => n.id !== card.id);
  await db.query(`update chat_messages set noted = $2::jsonb where id = $1 and role = 'you'`, [
    c.line,
    JSON.stringify([...rest, card])
  ]);
  if (c.chat) (await import('../chats.ts')).cardChanged(c.chat);
  for (const listener of offered) listener(c.id);
}

async function dropCard(c: CalendarChange): Promise<void> {
  if (!c.line) return;
  const db = (await memory()).db;
  const r = await db.query<{ noted: { id: string }[] | null }>(
    `select noted from chat_messages where id = $1`,
    [c.line]
  );
  const rest = (r.rows[0]?.noted ?? []).filter((n) => n.id !== cardId(c.id));
  await db.query(`update chat_messages set noted = $2::jsonb where id = $1`, [
    c.line,
    rest.length ? JSON.stringify(rest) : null
  ]);
  for (const listener of offered) listener(c.id);
}

/** Why nothing changed; with the calendars there are, when the one named is not among them. */
type Refused = { why: string; calendars?: string[] };

/** The same calendar: the whole title, case folded, as the store finds one by name. */
const sameCalendar = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The calendar a new event goes on: the one named, by its whole title in any case, else the
 * store's default, with every calendar it may go on. A name no calendar has is refused with the
 * names there are, so the AI can pick one. When the store cannot list them, the name as given.
 */
async function calendarFor(
  store: CalendarStore,
  named: string | null | undefined
): Promise<{ title: string; all: string[] } | Refused> {
  const want = named?.trim() ?? '';
  const r = await store.calendars();
  if (!r.ok) return { title: want, all: [] };
  const mine = r.calendars.filter((c) => c.writable);
  const all = mine.map((c) => c.title);
  if (!want) return { title: (mine.find((c) => c.default) ?? mine[0])?.title ?? '', all };
  const found = mine.find((c) => sameCalendar(c.title, want));
  if (found) return { title: found.title, all };
  return {
    why: `no calendar is called ${quoted(want)}. Pass one of their calendars below as calendar, or leave it out for their default.`,
    calendars: all
  };
}

/** The plan as it will run: an add names the calendar it goes on. */
async function settled(store: CalendarStore, plan: Plan): Promise<{ plan: Plan } | Refused> {
  if (plan.op !== 'add') return { plan };
  const where = await calendarFor(store, plan.event.calendar);
  if ('why' in where) return where;
  return {
    plan: { ...plan, event: { ...plan.event, ...(where.title ? { calendar: where.title } : {}) } }
  };
}

/** The day a change leaves its event on: an add's or a move's new day, else the event's own. */
function dayOfPlan(plan: Plan): Day {
  if (plan.op === 'add') return dayOf(new Date(plan.event.start));
  if (plan.op === 'change' && plan.patch.start) return dayOf(new Date(plan.patch.start));
  return dayOf(new Date(plan.ref.start));
}

/** A new change: made now when asked, or kept waiting for the user's Yes. Gives its record. */
export async function newChange(
  opts: {
    source: CalendarSource;
    plan: Plan;
    title: string;
    now: boolean;
    chat?: string | null;
    line?: string | null;
    item?: string;
    event?: string;
    card?: string;
  },
  at: Date
): Promise<{ change: CalendarChange } | Refused> {
  const store = calendarStore();
  // A store that can never take it says so now, not after the Yes.
  if (store.never) return { why: WHY[store.never] };
  const ready = await settled(store, opts.plan);
  if ('why' in ready) return ready;
  const c: CalendarChange = {
    id: randomUUID(),
    at: at.toISOString(),
    chat: opts.chat ?? null,
    line: opts.line ?? null,
    source: opts.source,
    state: 'waiting',
    plan: ready.plan,
    card: opts.card ?? planWords(ready.plan, opts.title, at),
    before: null,
    after: null,
    ...(opts.item ? { item: opts.item } : {}),
    ...(opts.event ? { event: opts.event } : {})
  };
  if (!opts.now) {
    keepChange(c);
    await retireStale(c);
    await putCard(c);
    return { change: c };
  }
  const r = await run(c, store, at);
  if (!r.ok) return { why: whyWords(r.why, r.detail) };
  await putCard(c);
  return { change: c };
}

// A phone and the window can press Yes on the same card in the same instant.
const answering = new Set<string>();

/** The Yes on a waiting card: the same change, run now. */
export async function confirmChange(
  id: string,
  now = new Date()
): Promise<{ ok: true; text: string } | { ok: false; why: string }> {
  if (answering.has(id)) return { ok: false, why: 'That change is already being answered.' };
  answering.add(id);
  try {
    return await finishChange(id, now);
  } finally {
    answering.delete(id);
  }
}

async function finishChange(
  id: string,
  now: Date
): Promise<{ ok: true; text: string } | { ok: false; why: string }> {
  const c = changeOf(id);
  if (!c) return { ok: false, why: 'That change is no longer here.' };
  if (c.state !== 'waiting') return { ok: false, why: 'That change was already answered.' };
  const store = calendarStore();
  const gone = await followTheEvent(c, store);
  if (gone) {
    await retire(c, gone);
    return { ok: false, why: gone };
  }
  const r = await run(c, store, now);
  if (!r.ok) return { ok: false, why: whyWords(r.why, r.detail) };
  await putCard(c);
  // Its list items follow, as they do when a change is made at once (`withItems`).
  await itemsFollow(c, now).catch((e: unknown) =>
    console.error('uuli: the list did not follow a calendar change', e)
  );
  await handOver(c);
  return { ok: true, text: c.card };
}

/**
 * Before a waiting change runs, the event as it is now: a card keeps the start the event had when
 * it was made, and the store finds an event by its start, so one moved since is found again by its
 * id (one occurrence only) and the card's change goes to where it is now. Gives why the card should
 * go instead: the event is gone, or a move's time is already its time.
 */
async function followTheEvent(c: CalendarChange, store: CalendarStore): Promise<string | null> {
  if (c.plan.op === 'add') return null;
  const ref = c.plan.ref;
  const found = await store.find(ref);
  if (found.ok || found.why !== 'not-found') return null;
  if (!ref.id) return RETIRED.gone;
  const rows = (
    await (
      await memory()
    ).db.query<{ at: string | Date; title: string; calendar: string | null }>(
      `select at, title, calendar from calendar_ahead where split_part(id, '@', 1) = $1`,
      [ref.id]
    )
  ).rows;
  if (rows.length !== 1) return RETIRED.gone;
  const is = new Date(rows[0].at).toISOString();
  const p = c.plan;
  if (
    p.op === 'change' &&
    p.patch.start &&
    !p.patch.title &&
    Math.abs(Date.parse(is) - Date.parse(p.patch.start)) < 60_000
  )
    return RETIRED.there;
  c.plan = { ...p, ref: { ...ref, title: rows[0].title, start: is, calendar: rows[0].calendar } };
  return null;
}

/**
 * After a Yes on a move or a removal, the list items linked to the event follow it, each with its
 * own card and Undo under the user's line (`followEvent`), as they do for a change made at once.
 * No AI reads what follows a Yes, so an item that may be about the event, not linked, gets its own
 * "Move this too?" card under the line, with Move and Not now (Noor, eval 14).
 */
async function itemsFollow(c: CalendarChange, now: Date): Promise<void> {
  if (c.plan.op === 'add' || !c.before || kindOf(c) === 'rename') return;
  const b = c.before;
  const was: Due = b.allDay ? { day: dayOf(new Date(b.start)) } : { at: b.start };
  const to: Due | null = c.after
    ? c.after.allDay
      ? { day: dayOf(new Date(c.after.start)) }
      : { at: c.after.start }
    : null;
  const list: ListTurn = { chat: c.chat, line: c.line, own: ownWords(''), done: [] };
  await followEvent(list, { ref: c.plan.ref.id ?? b.id, title: b.title, was, to }, now, {
    offer: true
  });
}

/** Not now on a waiting card: nothing changes and the card goes. */
export async function declineChange(id: string): Promise<boolean> {
  if (answering.has(id)) return false;
  const c = changeOf(id);
  if (!c || c.state !== 'waiting') return false;
  c.state = 'declined';
  keepChange(c);
  await dropCard(c);
  return true;
}

const refOf = (e: EventImage): EventRef => ({
  id: e.id,
  title: e.title,
  start: e.start,
  calendar: e.calendar
});

/**
 * Undo: the event back as it was. A change since by anyone else is left alone, and said: an event
 * moved again, renamed or taken off since stays as it is now.
 */
export async function undoChange(
  id: string,
  now = new Date()
): Promise<{ ok: true } | { ok: false; why: string }> {
  const c = changeOf(id);
  if (!c) return { ok: false, why: 'That change is no longer here.' };
  if (c.state !== 'done') return { ok: false, why: 'That change is not in place to undo.' };
  const store = calendarStore();
  let r: Answer<object>;
  if (c.plan.op === 'add' && c.after) r = await store.remove(refOf(c.after));
  else if (c.plan.op === 'remove' && c.before)
    r = await store.add({
      title: c.before.title,
      start: c.before.start,
      end: c.before.end,
      allDay: c.before.allDay,
      calendar: c.before.calendar,
      ...(c.before.notes ? { notes: c.before.notes } : {})
    });
  else if (c.plan.op === 'change' && c.before && c.after) {
    const is = await store.find(refOf(c.after));
    if (!is.ok)
      return {
        ok: false,
        why: 'The event is not where Uuli left it any more, so Uuli left it as it is.'
      };
    r = await store.change(refOf(c.after), {
      start: c.before.start,
      end: c.before.end,
      ...(c.before.title !== c.after.title ? { title: c.before.title } : {})
    });
  } else return { ok: false, why: 'That change cannot be undone.' };
  if (!r.ok)
    return {
      ok: false,
      why:
        r.why === 'not-found'
          ? 'The event is not where Uuli left it any more, so Uuli left it as it is.'
          : whyWords(r.why, r.detail)
    };
  c.state = 'undone';
  keepChange(c);
  await dropCard(c);
  await readCalendarAgain(store, now);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// The tools.

const nothing = (note: string): LiveRead => ({ heading: '', lines: [], notes: [note] });
const bareId = (id: string) => id.trim().replace(/^(?:calendar:)?event:/, '');

/** Who sees a calendar, as a line says each group the person named. */
const GROUP_WORDS: Record<string, string> = {
  work: 'people they work with',
  family: 'their family',
  clients: 'their clients',
  friends: 'their friends'
};

const inWords = (all: readonly string[]): string =>
  all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;

/**
 * Who sees each calendar, as the person said it (`life/picks.ts`), one plain line each, for the
 * chat's AI: an event on a calendar others see is written for them, so the AI applies their
 * privacy rules to it. `titles`: these calendars only; left out, every calendar the read names and
 * every one the person said, each once. Lines, so the names are judged on the way out like any line.
 * docs/decisions/2026-12-09_an-event-is-checked-for-who-sees-its-calendar.md
 */
export async function seenLines(titles?: readonly string[]): Promise<LiveLine[]> {
  const seen = await calendarsSeen();
  const named = titles ?? [
    ...(await calendarTitles().catch(() => [] as string[])),
    ...Object.values(seen).map((c) => c.title)
  ];
  const each = new Map<string, string>();
  for (const t of named)
    if (t.trim() && !each.has(t.trim().toLowerCase())) each.set(t.trim().toLowerCase(), t.trim());
  return [...each].map(([key, title]) => {
    const groups = seen[key]?.groups;
    const who = !groups
      ? 'they never said who sees it'
      : !groups.length
        ? 'only they see it'
        : `${inWords(groups.map((g) => GROUP_WORDS[g] ?? g))} see it`;
    return {
      cite: 'calendar:calendars',
      text: `${title}: ${who}`,
      label: 'Who sees each calendar'
    };
  });
}

/** A read with who sees each calendar after its own lines (`seenLines`): read_calendar's. */
export async function withSeen(read: LiveRead): Promise<LiveRead> {
  const lines = await seenLines();
  return lines.length ? { ...read, lines: [...read.lines, ...lines] } : read;
}

/**
 * Nothing changed, and why. The calendars there are go as lines, with who sees each, judged on the
 * way out like any line, never inside Uuli's own note.
 */
async function refused(r: Refused): Promise<LiveRead> {
  return {
    heading: r.calendars?.length ? 'Their calendars, and who sees each' : '',
    lines: r.calendars?.length ? await seenLines(r.calendars) : [],
    notes: [`Nothing changed: ${r.why}`]
  };
}

/** What the AI is told of a change that waits on its card: why, and what to say. */
const waits = (why: string) =>
  `Not changed yet. ${why} Uuli shows a card under their message to say Yes. Tell them it waits for their Yes; never say it is done.`;

/** One occurrence by the id read_calendar gave: the calendar's own row and how it stands. */
async function eventById(raw: string) {
  const id = bareId(raw);
  const mem = await memory();
  const [row] = await mem.calendarAhead({ ids: [id] });
  if (!row) return null;
  const [now] = await occurrences({ ids: [id] });
  return { id, row, now: now ?? null };
}

/** The calendar's own row as a ref the store finds. The row's id begins with the store's own. */
const rowRef = (row: {
  id: string;
  title: string;
  at: string;
  calendar: string | null;
}): EventRef => ({
  id: row.id.split('@')[0],
  title: row.title,
  start: row.at,
  calendar: row.calendar
});

/** The line back to the AI: what changed, and the event's id as the calendar now reads it. */
async function doneLine(c: CalendarChange): Promise<LiveRead> {
  const id = c.after ? await aheadIdOf(c.after) : null;
  const line: LiveLine = {
    cite: `calendar:change-${c.id}`,
    text: `${c.card}.${id ? ` Its id is now ${id}.` : ''} Uuli shows it under their message with Undo.`,
    label: calendarOf(c) || 'Their calendar'
  };
  return { heading: 'What changed on their calendar', lines: [line], notes: [] };
}

/**
 * One change from a tool: at once when the consent gate lets it act (the user's own words this
 * turn hold the call's `because`; every calendar change can be undone), else a card to say Yes.
 * The card is the offer.
 */
async function change(
  t: CalendarTurn,
  tool: CalendarToolName,
  plan: Plan,
  title: string,
  now: Date,
  call: ToolCall
): Promise<LiveRead> {
  const verdict = chatConsent(call.turn, t.typed, {
    kind: 'calendar',
    tool,
    undoable: true,
    ...(call.because !== undefined ? { because: call.because } : {}),
    ...(call.said ? { said: call.said } : {})
  });
  const asked = tool !== 'remove_event' && verdict.act === 'act';
  const made = await newChange(
    { source: tool, plan, title, now: asked, chat: t.chat, line: t.line },
    now
  );
  if ('why' in made) return refused(made);
  t.done.push({
    tool,
    change: made.change.id,
    waiting: !asked,
    ...(verdict.because ? { because: verdict.because } : {}),
    day: dayOfPlan(made.change.plan)
  });
  if (!asked)
    return {
      waiting: true,
      heading: '',
      lines: [],
      notes: [
        waits(
          tool === 'remove_event'
            ? 'Confirm the removal on the calendar card.'
            : whyWaiting(verdict)
        )
      ]
    };
  return doneLine(made.change);
}

/** A time the AI gave, as an instant; a bare day keeps `keep`'s time of day, or midnight. */
function instantOf(
  when: string,
  zone: string | undefined,
  keep: Date | null
): { at: Date; day: boolean } | { why: string } {
  const read = readToolDue(when, zone);
  if ('why' in read) return read;
  if (!read.due) return { why: 'Give a date, such as 2026-12-10 or 2026-12-10T11:30.' };
  const due: Due = read.due;
  if ('at' in due) return { at: new Date(due.at), day: false };
  const d = startOfDay(due.day as Day);
  if (keep) d.setHours(keep.getHours(), keep.getMinutes(), 0, 0);
  return { at: d, day: !keep };
}

/**
 * add_event: a new event, in the calendar named or the user's default. With `item`, the id of the
 * list item the AI says the event is for, that item takes the event's time once the event is made
 * (`itemForEvent`); a change still waiting for Yes leaves the list as it is.
 */
export async function addEvent(
  t: CalendarTurn,
  a: {
    title: string;
    start: string;
    end?: string;
    zone?: string;
    calendar?: string;
    notes?: string;
    item?: string;
  },
  now: Date,
  call: ToolCall = {},
  list: ListTurn | null = null
): Promise<LiveRead> {
  const title = a.title.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!title) return nothing('Nothing changed: the title was empty.');
  const door = await judge(YOU, { title });
  if (door.action === 'drop')
    return nothing('Nothing changed: a rule in Settings keeps those words out of Uuli.');
  const s = instantOf(a.start, a.zone, null);
  if ('why' in s) return nothing(s.why);
  let end: Date;
  if (a.end) {
    const e = instantOf(a.end, a.zone, null);
    if ('why' in e) return nothing(e.why);
    end = s.day ? startOfDay(addDays(dayOf(e.at), 1)) : e.at;
  } else end = s.day ? startOfDay(addDays(dayOf(s.at), 1)) : new Date(s.at.getTime() + 3_600_000);
  if (end <= s.at) return nothing('Nothing changed: the end is not after the start.');
  const plan: Plan = {
    op: 'add',
    event: {
      title,
      start: s.at.toISOString(),
      end: end.toISOString(),
      allDay: s.day,
      ...(a.calendar ? { calendar: a.calendar.slice(0, 80) } : {}),
      ...(a.notes?.trim() ? { notes: a.notes.trim().slice(0, 2_000) } : {})
    }
  };
  const read = await change(t, 'add_event', plan, title, now, call);
  const item = a.item?.trim();
  const last = t.done.at(-1);
  if (!item || !read.lines.length || !last || last.waiting) {
    return item && last?.waiting
      ? {
          ...read,
          notes: [...read.notes, 'The list item stays as it is until the event is made.']
        }
      : read;
  }
  const made = changeOf(last.change)?.after;
  const id = made ? await aheadIdOf(made) : null;
  if (!made || !id) return read;
  const at: Due = made.allDay
    ? { day: dayOf(new Date(made.start)) }
    : { at: new Date(made.start).toISOString() };
  const note = await itemForEvent(list, item, { ref: id.split('@')[0], at }, now).catch(
    (e: unknown) => {
      console.error('uuli: the list item did not follow its new event', e);
      return 'The list item did not change. Say so.';
    }
  );
  return { ...read, notes: [...read.notes, note] };
}

/** The event a change tool names, if it may be changed: else what the AI is told. */
async function changeable(
  raw: string
): Promise<NonNullable<Awaited<ReturnType<typeof eventById>>> | string> {
  const ev = await eventById(raw);
  if (!ev)
    return `No event on the calendar has the id ${bareId(raw)}. Call read_calendar for the ids.`;
  if (ev.row.invited) return `Nothing changed: ${WHY.invited}`;
  return ev;
}

/** move_event: a new start (and end), the exact minutes said, one occurrence of a repeat. */
export async function moveEvent(
  t: CalendarTurn,
  a: { id: string; start: string; end?: string; zone?: string },
  now: Date,
  list: ListTurn | null = null,
  call: ToolCall = {}
): Promise<LiveRead> {
  const ev = await changeable(a.id);
  if (typeof ev === 'string') return nothing(ev);
  const was = new Date(ev.row.at);
  const s = instantOf(a.start, a.zone, ev.row.allDay ? null : was);
  if ('why' in s) return nothing(s.why);
  const at = ev.row.allDay ? startOfDay(dayOf(s.at)) : s.at;
  const patch: EventPatch = { start: at.toISOString() };
  if (a.end) {
    const e = instantOf(a.end, a.zone, null);
    if ('why' in e) return nothing(e.why);
    if (e.at <= at) return nothing('Nothing changed: the end is not after the start.');
    patch.end = e.at.toISOString();
  }
  if (patch.start === ev.row.at && !patch.end)
    return nothing(`Nothing changed: ${quoted(ev.row.title)} is already at that time.`);
  const read = await change(
    t,
    'move_event',
    { op: 'change', ref: rowRef(ev.row), patch },
    ev.row.title,
    now,
    call
  );
  const to: Due = ev.row.allDay ? { day: dayOf(at) } : { at: at.toISOString() };
  return withItems(t, read, ev.row, to, list, now);
}

/**
 * A change made at once takes the list items about its event with it (`followEvent`): a linked
 * item moves too, with its own card; one that may be about it is named to the AI. A change still
 * waiting for Yes, or one that failed, changes nothing on the list.
 */
async function withItems(
  t: CalendarTurn,
  read: LiveRead,
  row: { id: string; title: string; at: string; allDay: boolean; day?: string | null },
  to: Due | null,
  list: ListTurn | null,
  now: Date
): Promise<LiveRead> {
  const last = t.done.at(-1);
  if (!read.lines.length || !last || last.waiting) return read;
  const was: Due = row.allDay
    ? { day: (row.day ?? dayOf(new Date(row.at))) as Day }
    : { at: row.at };
  const notes = await followEvent(
    list,
    { ref: row.id.split('@')[0], title: row.title, was, to },
    now
  ).catch((e: unknown) => {
    console.error('uuli: the list did not follow a calendar change', e);
    return [] as string[];
  });
  const made = changeOf(last.change);
  if (made) await handOver(made);
  return notes.length ? { ...read, notes: [...read.notes, ...notes] } : read;
}

/** rename_event: what one event is called. */
export async function renameEvent(
  t: CalendarTurn,
  a: { id: string; title: string },
  now: Date,
  call: ToolCall = {}
): Promise<LiveRead> {
  const ev = await changeable(a.id);
  if (typeof ev === 'string') return nothing(ev);
  const title = a.title.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!title) return nothing('Nothing changed: the new title was empty.');
  if (title === ev.row.title) return nothing('Nothing changed: it is already called that.');
  const door = await judge(YOU, { title });
  if (door.action === 'drop')
    return nothing('Nothing changed: a rule in Settings keeps those words out of Uuli.');
  return change(
    t,
    'rename_event',
    { op: 'change', ref: rowRef(ev.row), patch: { title } },
    ev.row.title,
    now,
    call
  );
}

/** remove_event: one occurrence off the calendar, kept whole for Undo. */
export async function removeEvent(
  t: CalendarTurn,
  a: { id: string },
  now: Date,
  list: ListTurn | null = null,
  call: ToolCall = {}
): Promise<LiveRead> {
  const ev = await changeable(a.id);
  if (typeof ev === 'string') return nothing(ev);
  const read = await change(
    t,
    'remove_event',
    { op: 'remove', ref: rowRef(ev.row) },
    ev.row.title,
    now,
    call
  );
  return withItems(t, read, ev.row, null, list, now);
}

// ---------------------------------------------------------------------------------------------
// What the chat's AI hears of its cards.

/** How a card stands, as the next answer is told. */
const STANDS: Record<CalendarChange['state'], string> = {
  waiting: 'still waiting for their Yes: not changed',
  done: 'done',
  undone: 'they pressed Undo: back as it was',
  declined: 'they said Not now: not changed',
  retired: 'taken back by Uuli: not changed'
};

/** The most cards one chat's next answer hears about, newest kept. */
const CARDS_MOST = 12;

/**
 * The calendar cards under the user's lines in one chat, each with how it stands now, oldest
 * first: the conversation is text only, so a Yes, Not now or Undo pressed on a card reaches the
 * next answer only this way. Each is one line, judged by the chat's gate like any line.
 */
export function cardStates(chat: string): string[] {
  return calendarChanges()
    .filter((c) => c.chat === chat)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(-CARDS_MOST)
    .map((c) => `- ${c.card.replace(/\?$/, '')}: ${STANDS[c.state]}.`);
}

// ---------------------------------------------------------------------------------------------
// One-tap Fix: an answer that rests on an event whose calendar time is stale.

/** At most this many Fix cards under one message. */
const FIXES_MAX = 3;

/**
 * For each event an answer rested on whose calendar time differs from the time that stands (the
 * user told Uuli another, or a newer message moved it), a Fix card under the user's line: the same
 * move, run on their click. Once per event in a chat, and never beside a card that already waits
 * for that event or a change this turn made to it; never an event someone else organised. The card
 * says the calendar's day too when it is another day.
 */
export async function offerFixes(
  t: CalendarTurn,
  refs: readonly string[],
  now: Date
): Promise<number> {
  if (!t.line) return 0;
  const ids = [...new Set(refs.filter((r) => r.startsWith('event:')).map((r) => r.slice(6)))];
  if (!ids.length) return 0;
  const mem = await memory();
  const rows = new Map((await mem.calendarAhead({ ids })).map((r) => [r.id, r]));
  const settled = await occurrences({ ids });
  const thisTurn = new Set(t.done.map((d) => d.change));
  const offered = new Set(
    calendarChanges()
      .filter(
        (c) =>
          (c.chat === t.chat && c.event) ||
          c.state === 'waiting' ||
          (thisTurn.has(c.id) && c.state === 'done')
      )
      .map(occurrenceOf)
  );
  let made = 0;
  for (const e of settled) {
    if (made >= FIXES_MAX) break;
    const id = e.ref.slice(6);
    const row = rows.get(id);
    if (!row || row.invited || row.allDay || !e.on || offered.has(instantId(id))) continue;
    if (Math.abs(Date.parse(e.at) - Date.parse(row.at)) < 60_000) continue;
    const patch: EventPatch = { start: e.at, ...(e.end ? { end: e.end } : {}) };
    const was = new Date(row.at);
    const still =
      dayOf(was) === dayOf(new Date(e.at))
        ? clock(was)
        : whenSaid({ start: row.at, allDay: false }, now);
    const card = `${quoted(row.title)} is ${whenSaid({ start: e.at, allDay: false }, now)}; ${onCalendar(row.calendar)} still says ${still}`;
    const r = await newChange(
      {
        source: 'fix',
        plan: { op: 'change', ref: rowRef(row), patch },
        title: row.title,
        now: false,
        chat: t.chat,
        line: t.line,
        event: id,
        card
      },
      now
    );
    if ('change' in r) {
      t.done.push({ tool: 'fix', change: r.change.id, waiting: true });
      made++;
    }
  }
  return made;
}
