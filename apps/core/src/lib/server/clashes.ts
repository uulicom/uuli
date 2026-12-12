// Two timed things on the same day that overlap: two calendar events, or an event and a list item
// the user took on. Worked out on the Mac by rule, with no AI, for Home's card and a plan's
// Coming up, both from the one fact sheet (`truth/sheet.ts`). Decisions:
// docs/decisions/2026-12-06_uuli-raises-clashes-and-kept-time.md,
// docs/decisions/2026-12-09_every-answer-reads-one-fact-sheet.md.
import { clock, dateWords, dayOf, dueStart, userDayStart, type Day } from '@uuli/contract';
import { clashHandle } from './truth/bind.ts';
import { asksOf, type SlotAsk } from './truth/list.ts';
import { standing, type TruthRead } from './truth/now.ts';
import { factSheet, type FactSheet, type SheetItem } from './truth/sheet.ts';
import type { Keeper } from './watch/keepers.ts';

/** How long a timed thing is taken to run when no end is known, in minutes. */
export const CLASH_MINUTES = 60;
/** How far ahead Home looks for clashes, in days. */
export const CLASH_DAYS = 7;
/** Two starts this close that share a word are one thing said twice (a plan and its event). */
const SAME_THING_MS = 2 * 3_600_000;

/** One timed thing: a calendar event or a list item, with the title as the user's screen shows it. */
export interface Timed {
  /**
   * What it is, by id: on Home, the truth layer's `event:<id>` or `item:<id>`; in a chat's Coming
   * up, `node:<id>` or `keeper:<id>`.
   */
  ref: string;
  title: string;
  at: Date;
  /** How long it runs, when known. */
  minutes: number | null;
  source: 'calendar' | 'list';
  /** Its slots left open (a time two people gave differently), for the screen to ask about. */
  asks?: SlotAsk[];
}

/** Two timed things that overlap on one user day, earliest first, and the line that says so. */
export interface Clash {
  day: Day;
  a: Timed;
  b: Timed;
  line: string;
}

/** Words too common to tie two titles together. */
const COMMON = new Set([
  'with',
  'from',
  'your',
  'this',
  'that',
  'still',
  'about',
  'have',
  'will',
  'today',
  'tonight',
  'tomorrow',
  'there',
  'what',
  'when',
  'morning',
  'afternoon',
  'evening',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday'
]);

const wordsOf = (title: string): Set<string> =>
  new Set(
    title
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 4 && !COMMON.has(w))
  );

/** A list item and an event close in time that share a word are the same thing said twice. */
export function sameThing(a: Timed, b: Timed): boolean {
  if (Math.abs(a.at.getTime() - b.at.getTime()) > SAME_THING_MS) return false;
  const words = wordsOf(a.title);
  return [...wordsOf(b.title)].some((w) => words.has(w));
}

const endOf = (t: Timed) => t.at.getTime() + (t.minutes ?? CLASH_MINUTES) * 60_000;
const userDay = (t: Timed): Day => dayOf(userDayStart(t.at));
const cut = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** How a clash is said on the user's own screen. */
export function clashLine(a: Timed, b: Timed, now: Date): string {
  return `${dateWords({ day: dayOf(a.at) }, now)}: ${cut(a.title)} at ${clock(a.at)} and ${cut(b.title)} at ${clock(b.at)} overlap.`;
}

/**
 * Every pair that overlaps on one user day, earliest first. A list item that is an event or an
 * earlier list item said again (`sameThing`) gives way, so one appointment never clashes with itself.
 */
export function findClashes(timed: readonly Timed[], now = new Date()): Clash[] {
  const kept: Timed[] = timed.filter((t) => t.source === 'calendar');
  for (const t of timed)
    if (t.source === 'list' && !kept.some((k) => sameThing(t, k))) kept.push(t);
  const sorted = [...kept].sort((x, y) => x.at.getTime() - y.at.getTime());
  const out: Clash[] = [];
  for (let i = 0; i < sorted.length; i++)
    for (let j = i + 1; j < sorted.length; j++) {
      const [a, b] = [sorted[i], sorted[j]];
      if (b.at.getTime() >= endOf(a)) break;
      if (userDay(a) !== userDay(b) || a.ref === b.ref) continue;
      out.push({ day: userDay(a), a, b, line: clashLine(a, b, now) });
    }
  return out;
}

/**
 * Whether a list item is something the user will be at: a plan or a reminder with a time that they
 * took on, said yes to in their own words (`answered`), or that is confirmed. An ask or a promise
 * due at a time is a deadline, not a place to be, so it never clashes.
 */
export const attends = (
  k: Pick<Keeper, 'kind' | 'committed' | 'confidence' | 'due'>,
  answered = false
): boolean =>
  !!k.due &&
  (k.kind === 'plan' || k.kind === 'remember') &&
  (answered ||
    k.committed ||
    k.kind === 'remember' ||
    k.confidence === 'confirmed' ||
    k.confidence === 'on-calendar');

/** Whether a sheet item is something the user will be at: `attends`, with their own word on it counted. */
export const attendsItem = (i: SheetItem): boolean => attends(i.row, !!i.answered || i.toldOn);

/**
 * The timed things on a fact sheet (`truth/sheet.ts`): its events the user goes to, timed and on,
 * and its timed items the user will be at (`attendsItem`). Home's card and a chat's Coming up both
 * read clashes from here, so they raise the same ones.
 */
export function timedOf(sheet: FactSheet, now: Date): Timed[] {
  return [
    ...sheet.events
      .filter((e) => e.on && e.going !== false && !e.allDay && e.title)
      .map((e): Timed => ({
        ref: e.ref,
        title: e.title as string,
        at: new Date(e.at),
        minutes: e.end ? Math.round((Date.parse(e.end) - Date.parse(e.at)) / 60_000) : null,
        source: 'calendar',
        asks: asksOf(e.ref, e.slots, now)
      })),
    ...sheet.items
      .filter((i) => i.inWindow && i.state.due && 'at' in i.state.due && attendsItem(i))
      .map((i): Timed => ({
        ref: i.ref,
        title: i.row.title,
        at: dueStart(i.state.due!),
        minutes: null,
        source: 'list',
        asks: i.row.asks
      }))
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * The timed events and timed list items the user will be at from `from` up to `to`, read from the
 * fact sheet for that window: an event they are not going to, or one that is off, is left out, and
 * so is an item no longer open. An event moved by the user's word is at its new time. All-day
 * events have no time, so they never clash.
 */
export async function timedBetween(from: Date, to: Date, opts: TruthRead = {}): Promise<Timed[]> {
  const now = opts.now ?? new Date();
  return timedOf(await factSheet(now, { from, to }, opts), now);
}

/**
 * The clashes from now to `CLASH_DAYS` ahead, for Home: the user's own screen, titles as stored.
 * Read through the truth layer: "I'm not going" takes its side out, a time the user moved is used,
 * and a pair they said is "Sorted" is not raised again.
 */
export async function comingClashes(now = new Date()): Promise<Clash[]> {
  const from = new Date(now.getTime() - CLASH_MINUTES * 60_000);
  const to = new Date(now.getTime() + CLASH_DAYS * 86_400_000);
  const timed = await timedBetween(from, to, { now });
  // A clash still counts until both of its things are over.
  const found = findClashes(timed, now).filter(
    (c) => Math.max(endOf(c.a), endOf(c.b)) > now.getTime()
  );
  return notSorted(found);
}

/** A ref as "Sorted" keeps it: a chat's `keeper:<id>` is the truth layer's `item:<id>`. */
const truthRef = (ref: string): string => ref.replace(/^keeper:/, 'item:');

/** The handle "Sorted" keeps a pair under, whichever reader named the two. */
export const sortedHandle = (a: string, b: string): string => clashHandle(truthRef(a), truthRef(b));

/**
 * The pairs among `refs` the user said are "Sorted", as `sortedHandle`s, so a clash they settled
 * is raised by no reader again: Home, a chat's Coming up and the check after an answer.
 */
export async function sortedAmong(refs: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(refs)];
  const handles: string[] = [];
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) handles.push(sortedHandle(ids[i], ids[j]));
  if (!handles.length) return new Set();
  return new Set((await standing({ handles })).flatMap((c) => (c.handle ? [c.handle] : [])));
}

/** The clashes the user has not said are "Sorted". */
export async function notSorted<C extends { a: { ref: string }; b: { ref: string } }>(
  found: C[]
): Promise<C[]> {
  if (!found.length) return found;
  const sorted = await sortedAmong(found.flatMap((c) => [c.a.ref, c.b.ref]));
  return found.filter((c) => !sorted.has(sortedHandle(c.a.ref, c.b.ref)));
}
