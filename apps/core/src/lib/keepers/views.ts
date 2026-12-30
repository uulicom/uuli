// What Home, Your list and the menu bar show, from the one order. A view only groups what
// `placeAll` decided, never filters or sorts again, so every surface agrees. No server import and
// no clock read: the pages and the server share it, and the time comes in as `now`.
import {
  dateWords,
  zonedClockParts,
  zonedClock,
  startOfDay,
  weekdayOf,
  daysBetween,
  sameUserDay,
  WEEKDAYS,
  type DueBucket
} from '@uuli/contract';
import { plural } from '#lib/settings/words.ts';
import { takenOn } from './item-state.ts';
import {
  NOW_MOST,
  SECTIONS,
  type ListPlaced,
  type ListSection,
  type Ordered,
  type OrderEvent,
  type Place,
  type Placed
} from './order-types.ts';
import { BUCKET_LABEL, clock, type KeeperView } from './types.ts';

/** One open item beside where the order placed it. */
export interface Entry<K, P> {
  k: K;
  p: P;
}

/**
 * When a held item comes back: "today at 9 AM", "Monday at 9 AM", or "7 Dec at 9 AM" a week or
 * more off. Today and tomorrow count calendar days.
 */
export function sayBack(iso: string, now: Date, timeZone?: string): string {
  const back = new Date(iso);
  const today = zonedClockParts(now, timeZone).day;
  const target = zonedClockParts(back, timeZone).day;
  const ahead = daysBetween(today, target);
  const day =
    ahead === 0
      ? 'today'
      : ahead === 1
        ? 'tomorrow'
        : ahead > 1 && ahead < 7
          ? WEEKDAYS[weekdayOf(target)]
          : dateWords(target, startOfDay(today));
  return `${day} at ${zonedClock(back, timeZone)}`;
}

/** A held row's words for when it comes back, "back tomorrow at 9 AM"; none when it is not held. */
export const BACK_LINE = (p: Pick<Placed, 'back'>, now: Date): string | null =>
  p.back === null ? null : `back ${sayBack(p.back, now)}`;

/** Home's answer line, in the words the menu bar repeats (the designer's words, held for them). */
export const NOW_LINE = {
  /** The words after the count: Home draws the count itself, so it can mark each change. */
  needs: (n: number) => (n === 1 ? 'thing needs you now' : 'things need you now'),
  yours: 'This is your time.',
  waits: (until: string) => `Work waits until ${until}.`,
  nothing: 'Nothing needs you right now.',
  /** Home's `nothing` while a read that fills the list is off, or not yet known to be on. */
  unseen: 'Nothing Uuli can see needs you right now.'
};

/** What Home's answer line says, before it is put in words: `nowSentence` says it. */
export interface NowLine {
  /** How many items Now holds, and the first one's title (null when Now is empty). */
  count: number;
  first: string | null;
  /** The ISO instant protected time ends, while the user is in it. */
  protected: string | null;
}

/**
 * The menu bar's last line, and Home's whole sentence when Now is empty: the one home of the
 * protected sentence, so the two always say it the same way.
 */
export function nowSentence(line: NowLine, now: Date, timeZone?: string): string {
  if (line.first !== null) return `${line.count} ${NOW_LINE.needs(line.count)}: ${line.first}`;
  if (line.protected !== null)
    return `${NOW_LINE.yours} ${NOW_LINE.waits(sayBack(line.protected, now, timeZone))}`;
  return NOW_LINE.nothing;
}

/** Home's quiet line: what is for today apart from what can wait, "2 for today · 7 can wait." */
export const REST_LINE = (today: number, wait: number): string | null => {
  const parts = [today ? `${today} for today` : '', wait ? `${wait} can wait` : ''].filter(Boolean);
  return parts.length ? `${parts.join(' · ')}.` : null;
};

/**
 * Whether a plan shows on Home's dates line: due today, not in Now, and the user's own date or a
 * catch-up date they took on.
 */
export const onDatesLine = (
  p: Pick<Placed, 'place' | 'section' | 'group'>,
  k: Pick<KeeperView, 'kind' | 'committed'>
) =>
  k.kind === 'plan' &&
  p.group === 'today' &&
  p.place !== 'now' &&
  (p.section === 'dates' || (p.section === 'catchup' && takenOn(k)));

/** The open items in the order's sequence, each with its item; an id with no item is left out. */
function joined<K extends { id: string }>(o: Ordered, open: K[]): Entry<K, Placed>[] {
  const byId = new Map(open.map((k) => [k.id, k]));
  return o.items.flatMap((p) => {
    const k = byId.get(p.id);
    return k ? [{ k, p }] : [];
  });
}

export interface HomeView {
  now: Entry<KeeperView, Placed>[];
  today: Entry<KeeperView, Placed>[];
  wait: Entry<KeeperView, Placed>[];
  quiet: Entry<KeeperView, Placed>[];
  dates: Entry<KeeperView, Placed>[];
  /** "Before Uuli started": what the first read found that may still be open, less today's dates. */
  catchup: Entry<KeeperView, Placed>[];
  line: NowLine;
  rest: string | null;
  /** Room for one question from Uuli: Now is not full, in protected time or not. */
  askRoom: boolean;
}

/**
 * Home's parts, each in the order's sequence. Items set apart show on Your list, not here, except
 * those from before Uuli started: they are a new user's first list.
 */
export function homeView(o: Ordered, open: KeeperView[]): HomeView {
  const all = joined(o, open);
  const at = (place: Place) => all.filter((e) => e.p.place === place);
  const now = at('now');
  const today = at('today');
  const wait = at('wait');
  return {
    now,
    today,
    wait,
    quiet: at('quiet'),
    dates: all.filter((e) => onDatesLine(e.p, e.k)),
    catchup: all.filter((e) => e.p.section === 'catchup' && !onDatesLine(e.p, e.k)),
    line: { count: now.length, first: now[0] ? now[0].k.title : null, protected: o.protected },
    rest: REST_LINE(today.length, wait.length),
    askRoom: now.length < NOW_MOST
  };
}

export interface ListView<K> {
  sections: Record<ListSection, Entry<K, ListPlaced>[]>;
  /** You're on it by due group, overdue first, leaving out groups with nothing in them. */
  onIt: { group: DueBucket; items: Entry<K, ListPlaced>[] }[];
  /** How many wait on the user: the sidebar's count. */
  waitingCount: number;
}

/**
 * Your list's sections, each in the order's sequence. An entry carries no mark and no nudge:
 * Your list shows neither Slipping nor New date and Ask me tomorrow.
 */
export function listView<K extends { id: string }>(o: Ordered, open: K[]): ListView<K> {
  // Every member of SECTIONS is a key, so the record is whole.
  const sections = Object.fromEntries(SECTIONS.map((s) => [s, []])) as unknown as Record<
    ListSection,
    Entry<K, ListPlaced>[]
  >;
  for (const { k, p } of joined(o, open)) {
    const { mark: _mark, nudge: _nudge, ...entry } = p;
    sections[p.section].push({ k, p: entry });
  }
  // BUCKET_LABEL is a record over every due group, written in the list's order, overdue first.
  const groups = Object.keys(BUCKET_LABEL) as DueBucket[];
  return {
    sections,
    onIt: groups
      .map((group) => ({ group, items: sections['on-it'].filter((e) => e.p.group === group) }))
      .filter((g) => g.items.length),
    waitingCount: sections.waiting.length
  };
}

/**
 * The menu bar's most lines and characters per line. 60 fits the longest protected sentence whole
 * ("This is your time. Work waits until 10 Jan 2027 at 10:59 AM.").
 */
export const MENU = { lines: 3, width: 60 } as const;

/** The menu bar's lines (the designer's words, held for them). */
export const MENU_LINE = {
  overdue: (n: number, title: string) => `${plural(n, 'promise')} overdue: ${title}`,
  nextMeeting: (e: OrderEvent) => `Next meeting: ${e.title}, ${clock(e.at)}`,
  /** `NOW_LINE.nothing` while Uuli cannot see every read; the menu has no room to say why. */
  unseen: "Uuli can't see everything yet. Open Home to see why."
};

const startOf = (e: OrderEvent) => new Date(e.at).getTime();

/** Timed, in the user day `now` is in, and not started yet. An all-day event has no minutes. */
const comingToday = (e: OrderEvent, now: Date) =>
  e.minutes !== null && sameUserDay(new Date(e.at), now) && startOf(e) >= now.getTime();

/**
 * The menu bar's lines: overdue promises the order marks Slipping, the next meeting, then Home's
 * sentence, each cut to fit. Until `seesAll` (in `reading.ts`) holds, it never says nothing needs
 * the user. Hidden characters in titles are the menu route's to mark.
 */
export function menuLines(
  o: Ordered,
  open: KeeperView[],
  events: OrderEvent[],
  now: Date,
  { seesAll, alert }: { seesAll: boolean; alert?: string | null }
): string[] {
  const overdue = joined(o, open).filter((e) => e.p.mark === 'slipping' && e.k.kind === 'promise');
  const next = events.filter((e) => comingToday(e, now)).sort((a, b) => startOf(a) - startOf(b))[0];
  const said = nowSentence(homeView(o, open).line, now);
  const lines = [
    alert ?? null,
    overdue.length ? MENU_LINE.overdue(overdue.length, overdue[0].k.title) : null,
    next ? MENU_LINE.nextMeeting(next) : null,
    said === NOW_LINE.nothing && !seesAll ? MENU_LINE.unseen : said
  ].filter((line) => line !== null);
  return lines.slice(0, MENU.lines).map(cut);
}

/** At most the menu's width, counted in characters, never splitting one; a cut line ends "...". */
function cut(line: string): string {
  const chars = Array.from(line);
  if (chars.length <= MENU.width) return line;
  return `${chars
    .slice(0, MENU.width - 3)
    .join('')
    .trimEnd()}...`;
}
