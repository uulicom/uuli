// The fact sheet as lines for an AI (docs/decisions/2026-12-09_every-answer-reads-one-fact-sheet.md).
// One formatter for every answer about a window: a chat's Coming up (`ahead.ts`), Get it ready
// (`ready/index.ts`) and `read_calendar`. Each item says where it sits by the one reader
// (`sectionOf`), so a line never calls an ask the user took on "asked of them"; each says who had
// the last word in its thread, and when its calendar event still says another time. An item
// carries the other side's newest message on it, so a plan has the place and hours its title
// leaves out (round 2b, Shape G). Other people's words ride in slots for the gate to fence, and
// what the rules hold leaves as a stand-in with its kind and time (`gate.standIn`), so a clash
// with it is still raised.
import { clock, dueStart, startOfDay, type Day } from '@uuli/contract';
import type { Gate } from '../gate/index.ts';
import type { PassagePart } from '../gate/types.ts';
import { findClashes, notSorted, timedOf, type Timed } from '../clashes.ts';
import {
  sheetItem,
  type FactSheet,
  type SheetItem,
  type SheetWindow,
  type TheirNewest
} from '../truth/sheet.ts';
import type { EventNow } from '../truth/now.ts';
import { sayDue } from '../truth/say.ts';
import { dueSetMark } from '../watch/due-set.ts';
import { repliedOn, SLOT, titleIsUsersOwn, titleWords } from '../watch/context.ts';
import {
  eventNotes,
  eventWhen,
  invitedOf,
  maySayEvent,
  sectionLead,
  untilNextDay
} from './truth-lines.ts';
import { cite, type CitePrefix, type Fenced } from './prompt.ts';

/** One sheet line, as a prompt part carries it. */
export interface SheetLine {
  text: string;
  /** The line with its words and names as stored: what the gate judges. */
  whole: string;
  cite: string;
  label?: string;
  at?: string;
  handles?: string[];
  theirs?: Fenced[];
  /** The list item or occurrence the line states (`item:<id>`, `event:<id>`). */
  refs?: string[];
  /** What leaves in its place when the rules hold it: a stand-in with its kind and time. */
  heldAs?: string;
  /** The messages whose words the line carries (`msg:<id>`), so none is said twice. */
  carries?: string[];
}

/** The sheet as lines, in the order a budget cuts them last. */
export interface SheetLines {
  /** Two timed things that overlap on one day, first so a plan raises them unasked. */
  clashes: SheetLine[];
  /** Asks, promises and anything with a time. */
  firm: SheetLine[];
  /** The calendar. */
  calendar: SheetLine[];
  /** All-day plans with no ask or promise in them, at most `loose`. */
  loose: SheetLine[];
  /** The messages behind each item said, so the same message is not said again. */
  shownMsgs: Set<string>;
}

/** How a line names a person: the gate's namer for a prompt line, as stored for a judged one. */
type Namer = (who: string) => string;

/** How a line opens for a sheet item: by its section (`sectionLead`). */
const lead = (i: SheetItem, name: Namer): string =>
  sectionLead({ ...i.state, section: i.section, kind: i.row.kind, who: i.row.who }, name);

/** Who had the last word in an item's thread, as a line ends with it. */
function lastWordOf(i: SheetItem, name: Namer, now: Date): string {
  const w = i.lastWord;
  if (!w) return '';
  const when = sayDue({ at: w.at }, now);
  if (w.from === 'you') return `; the last word in that thread is theirs, ${when}`;
  const by = w.who ? name(w.who) : 'the other side';
  return `; the last word in that thread is from ${by}, ${when}`;
}

/** Its calendar event still says another time: the move can be offered, never made unasked. */
function calendarOf(i: SheetItem, now: Date): string {
  const c = i.calendar;
  if (!c) return '';
  const at = c.allDay ? sayDue({ day: c.at as Day }, now) : sayDue({ at: c.at }, now);
  return `; its calendar event still says ${at}${c.canMove ? ', and Uuli can move it if they ask' : ''}`;
}

/**
 * The other side's newest message on an item, as a line ends with it: when, then their words in a
 * slot. Nothing when it is the title itself, which the line already carries.
 */
export function theirNewestPart(
  t: TheirNewest | null,
  title: string,
  now: Date
): { said: string; words: string; theirs: Fenced } | null {
  if (!t || t.text === title.trim()) return null;
  const said = `; their newest message on it, ${sayDue({ at: t.at }, now)}: `;
  return { said, words: t.text, theirs: { who: t.who, words: t.text, quoted: true } };
}

/**
 * One item as a line: where it sits, who, when, the title (another's fenced), what the user
 * answered in their own words, the last word in its thread, its calendar event, what is open,
 * and the other side's newest message on it, fenced. With `theirWords` false another's title and
 * words stay out and the line says what kind it is.
 */
export function sheetItemLine(
  i: SheetItem,
  gate: Gate,
  opts: { now: Date; theirWords: boolean; past?: string; prefix?: CitePrefix }
): SheetLine {
  const k = i.row;
  const due = i.state.due;
  const when = due ? `, ${sayDue(due, opts.now)}${dueSetMark(k)}${opts.past ?? ''}` : '';
  const answer = i.answered;
  // With the day they said it, so a day word in it is read from then, never from the due.
  const on = k.reply?.trim() ? repliedOn(k, opts.now) : '';
  const replied =
    answer && answer !== k.title ? `; they answered: "${answer.slice(0, 200)}"${on}` : '';
  const own = titleIsUsersOwn(k);
  const fenced = !own && opts.theirWords;
  // Their newest message goes only where others' words go, fenced in its own slot.
  const newest = opts.theirWords ? theirNewestPart(i.theirs, k.title, opts.now) : null;
  // The prompt's line names people as the gate does; the judged one as stored, their words in.
  const line = (name: Namer, what: string, last: string) =>
    `${lead(i, name)}${when}${what}${replied}${lastWordOf(i, name, opts.now)}${calendarOf(i, opts.now)}${i.notes}${last} (their list)`;
  // The user's own words go as theirs, never as the person's the item is with.
  const theirs: Fenced[] = [
    ...(fenced
      ? [k.title_by === 'you' ? titleWords(k) : { who: null, words: k.title, quoted: false }]
      : []),
    ...(newest ? [newest.theirs] : [])
  ];
  return {
    text: line(
      gate.name,
      own ? `: ${k.title}` : fenced ? `: ${SLOT}` : '',
      newest ? `${newest.said}${SLOT}` : ''
    ),
    whole: line(
      (w) => w,
      own || fenced ? `: ${k.title}` : '',
      newest ? `${newest.said}"${newest.words}"` : ''
    ),
    cite: cite(opts.prefix ?? 'ahead', `keeper:${k.id}`),
    refs: [i.ref],
    ...(k.who ? { handles: [k.who] } : {}),
    ...(theirs.length ? { theirs } : {}),
    ...(newest && i.theirs ? { carries: [i.theirs.id] } : {})
  };
}

/**
 * One item's line as it stands now, read fresh by id, through the gate: what a change answers the
 * AI with (`change_item`, `move_event`), so a change that goes against the other side's newest
 * words is seen in the same turn. Null when the item is not on the list or the rules hold it.
 */
export async function itemLineNow(
  id: string,
  gate: Gate,
  now: Date,
  prefix: CitePrefix = 'ahead'
): Promise<SheetLine | null> {
  const i = await sheetItem(id, now, { gate });
  if (!i) return null;
  const line = sheetItemLine(i, gate, { now, theirWords: true, prefix });
  const { kept } = await gate.sift([line]);
  return kept[0] ?? null;
}

/** One occurrence as a line: when, its title (another's fenced) and how it stands. */
export function sheetEventLine(
  e: EventNow,
  gate: Gate,
  opts: { now: Date; past?: string; prefix?: CitePrefix }
): SheetLine {
  const title = e.title ?? 'An event';
  const theirs = invitedOf(e, title, gate);
  const line = (t: string) =>
    `Calendar, ${eventWhen(e, opts.now)}${untilNextDay(e)}${opts.past ?? ''}: ${t}${eventNotes(e, opts.now)}`;
  return {
    text: line(theirs ? SLOT : title),
    whole: line(title),
    cite: cite(opts.prefix ?? 'ahead', e.ref),
    at: e.at,
    refs: [e.ref],
    ...(theirs ? { theirs: [theirs] } : { label: title })
  };
}

/** When a held occurrence is, as its stand-in says it. */
const heldWhen = (e: EventNow, now: Date): string =>
  `${eventWhen(e, now)}${e.end && !e.allDay ? ` to ${clock(new Date(e.end))}` : ''}`;

/** The end of an item's due or an occurrence, for "already past". */
const endOf = (start: Date, allDay: boolean) =>
  allDay ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1) : start;

/**
 * The sheet as lines through the gate: clashes, items, events, at most `events` occurrences and
 * `loose` all-day plans. Each held line goes as its stand-in. The same timed things Home's card
 * reads (`timedOf`) are the ones checked for clashes, with the stand-in or a fenced title in a
 * clash line where the item's own line has one.
 */
export async function sheetLines(
  sheet: FactSheet,
  gate: Gate,
  opts: {
    now: Date;
    theirWords: boolean;
    /** The most occurrences to say. */
    events?: number;
    /** The most all-day plans with no ask or promise in them. */
    loose?: number;
    prefix?: CitePrefix;
  }
): Promise<SheetLines> {
  const { now } = opts;
  const past = (end: Date) => (end <= now ? ' (earlier today, already past)' : '');
  const out: SheetLines = { clashes: [], firm: [], calendar: [], loose: [], shownMsgs: new Set() };
  // Each timed thing as a clash line names it: the title shown and judged, and fenced words.
  const shownAs = new Map<string, { title: string; shown: string; theirs?: Fenced }>();

  const items = sheet.items
    .filter((i) => i.inWindow && i.state.due)
    .map((i) => {
      const start = dueStart(i.state.due!);
      const p = past(endOf(start, 'day' in i.state.due!));
      return { i, p, line: sheetItemLine(i, gate, { ...opts, past: p }) };
    });
  if (items.length) await gate.sift(items.map((x) => x.line));
  for (const { i, p, line } of items) {
    const k = i.row;
    const when = `${sayDue(i.state.due!, now)}${p}`;
    const standIn = await gate.standIn(line, { kind: 'list item', when, real: k.title });
    if (standIn) line.heldAs = `On their list, ${when}: ${standIn}`;
    if (k.kind !== 'plan' || !k.due_day) out.firm.push(line);
    else if (out.loose.length < (opts.loose ?? Infinity)) out.loose.push(line);
    else continue;
    for (const e of k.evidence ?? []) out.shownMsgs.add(`msg:${e}`);
    const own = titleIsUsersOwn(k);
    if (standIn) shownAs.set(i.ref, { title: standIn, shown: standIn });
    else if (own || opts.theirWords)
      shownAs.set(i.ref, {
        title: k.title,
        shown: own ? k.title : SLOT,
        ...(own ? {} : { theirs: { who: null, words: k.title, quoted: false } })
      });
  }

  const evs = sheet.events.filter((e) => maySayEvent(e, gate)).slice(0, opts.events ?? Infinity);
  const lines = evs.map((e) => {
    const at = new Date(e.at);
    const p = past(endOf(at, e.allDay));
    return { e, p, line: sheetEventLine(e, gate, { ...opts, past: p }) };
  });
  if (lines.length) await gate.sift(lines.map((x) => x.line));
  for (const { e, p, line } of lines) {
    const title = e.title ?? 'An event';
    const standIn = await gate.standIn(line, {
      kind: 'appointment',
      when: `${heldWhen(e, now)}${p}`,
      real: title
    });
    if (standIn) line.heldAs = `Calendar, ${eventWhen(e, now)}${p}: ${standIn}`;
    out.calendar.push(line);
    const theirs = line.theirs?.[0];
    shownAs.set(e.ref, {
      title: standIn ?? title,
      shown: standIn ?? (theirs ? SLOT : title),
      ...(theirs && !standIn ? { theirs } : {})
    });
  }

  // Two timed things that overlap on one day, from the same timed things Home reads. A thing whose
  // line said nothing of its title (another's words where none may go) is not named in a clash.
  // A pair the user said is "Sorted" is not raised again.
  const timed = timedOf(sheet, now).filter((t) => shownAs.has(t.ref) && !held(t, evs));
  const found = await notSorted(findClashes(timed, now).filter((c) => c.b.at > now));
  for (const { a, b } of found) {
    const [x, y] = [shownAs.get(a.ref)!, shownAs.get(b.ref)!];
    const line = (one: string, two: string) =>
      `Clash, ${sayDue({ at: a.at.toISOString() }, now)}: ${one} at ${clock(a.at)} and ${two} at ${clock(b.at)} overlap`;
    const theirs = [x.theirs, y.theirs].filter((t): t is Fenced => !!t);
    out.clashes.push({
      text: line(x.shown, y.shown),
      whole: line(x.title, y.title),
      cite: cite(opts.prefix ?? 'ahead', `clash:${a.ref}:${b.ref}`),
      ...(theirs.length ? { theirs } : {})
    });
  }
  return out;
}

/** An event the exit may not say is not named in a clash either. */
const held = (t: Timed, said: readonly EventNow[]) =>
  t.source === 'calendar' && !said.some((e) => e.ref === t.ref);

/** The window a chat's Coming up reads: one longer than a day reaches back to today's start. */
export const reachOf = (w: SheetWindow, dayMs = 86_400_000): SheetWindow =>
  w.to.getTime() - w.from.getTime() > dayMs ? { from: startOfDay(w.from), to: w.to } : w;

/**
 * The sheet as word-for-word passages, for a prompt that fences by passage (Get it ready): each
 * item's and event's own words as the passage, the rest of its line as the head, which the gate
 * judges with people named as the exit names them. The user's own titles go as theirs; anyone
 * else's go fenced. `skip` leaves out the item the prompt is about. A person's items read by id
 * (`factSheet`'s `person`) come too, with no date when they have none.
 */
export function sheetPassages(
  sheet: FactSheet,
  gate: Gate,
  opts: { now: Date; skip?: string; most?: number }
): PassagePart[] {
  const { now } = opts;
  const raw: Namer = (w) => w;
  // The window's items, and with a person asked, theirs by id wherever their due falls.
  const items = sheet.items
    .filter((i) => (i.inWindow || i.ofPerson) && i.id !== opts.skip)
    .map((i): PassagePart & { at: number } => {
      const k = i.row;
      const own = k.title_by === 'you';
      const due = i.state.due;
      return {
        at: due ? dueStart(due).getTime() : Infinity,
        passage: k.title.slice(0, 300),
        head: `${lead(i, raw)}${due ? `, ${sayDue(due, now)}` : ', no date'}${lastWordOf(i, raw, now)}${calendarOf(i, now)}${i.notes}`,
        mine: own,
        message: true,
        ...(own ? {} : { who: k.who })
      };
    });
  const events = sheet.events
    .filter((e) => maySayEvent(e, gate))
    .map((e): PassagePart & { at: number } => ({
      at: Date.parse(e.at),
      passage: (e.title ?? 'An event').slice(0, 300),
      head: `Calendar, ${eventWhen(e, now)}${untilNextDay(e)}${eventNotes(e, now)}`,
      mine: !e.invited,
      message: e.invited,
      ...(e.invited ? { who: null } : {})
    }));
  return [...items, ...events]
    .sort((a, b) => a.at - b.at)
    .slice(0, opts.most ?? Infinity)
    .map(({ at: _at, ...p }) => p);
}
