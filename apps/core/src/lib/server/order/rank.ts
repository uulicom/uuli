// What matters most right now, and why
// (docs/decisions/2026-11-25_your-list-ordered-by-why.md). `placeAll` decides everything a surface
// shows of an open item (section, day group, place, hold, mark, why line), so no surface works it
// out again. Pure: the clock, the picture and the calendar come in as arguments.
import {
  type Due,
  dueBucket,
  type DueBucket,
  dueEnd,
  dueStart,
  dueWords,
  HOUR_MS
} from '@uuli/contract';
import {
  NOW_MOST,
  PLACES,
  inWindow,
  windowEnd,
  type HoldWindow,
  type ListSection,
  type OrderCare,
  type OrderEvent,
  type OrderInputs,
  type OrderItem,
  type Ordered,
  type Placed
} from '#lib/keepers/order-types.ts';
import { clock, isLive, isTheirs } from '#lib/keepers/types.ts';
import { saidYesTo, sectionOfFields, takenOn } from '#lib/keepers/item-state.ts';
import { markGuess } from '../picture/guess.ts';

// The order's numbers, unmeasured: they only order what urgency does not place.
/** A score that takes a place in Now, while Now has room. */
const NOW_AT = 0.45;
/** A score that takes a place in Today. */
const TODAY_AT = 0.2;
/** The weight of an item that touches nothing the user cares about. */
const NO_CARE = 0.3;
/** The weight of a care Uuli is sure of that the user has not confirmed. */
const SURE_CARE = 0.85;
const STAKES = { high: 1, medium: 0.7, low: 0.4 } as const;
/** Stakes when no read says them. */
const NO_STAKES = 0.6;
/** Taken on lifts an item this much. */
const TAKEN_ON = 1.1;
/** Lessons lift an item at most this much, however many match it. */
const BOOST_MOST = 0.6;
/** How far back an overdue item still counts as slipping, in days, from the end of its due. */
const SLIP_REACH_DAYS = 14;
/** How far ahead an item counts as slipping, so the nudge comes early, in hours. */
const SLIP_AHEAD_HOURS = 24;
/** Hours before a due starts that an item wears Due soon; a notification counts to its end. */
const DUE_SOON_HOURS = 24;
/** How long a timed date is taken to run when no end is known, to find what it clashes with. */
const CLASH_MINUTES = 60;
/** The hour work comes back after time the user protects. */
const WORK_RESUMES_HOUR = 9;

/** How much the user cares: the strongest care an item touches, a confirmed one counting most. */
function careWeight(touched: OrderCare[]): number {
  if (!touched.length) return NO_CARE;
  return Math.max(...touched.map((c) => (c.confirmed ? 1 : SURE_CARE)));
}

/**
 * Whether a due ends within `DUE_SOON_HOURS`: when a notification may name a Due soon item. It
 * interrupts, so it counts to the due's end, not its start.
 */
export function dueEndsSoon(due: Due, now: Date): boolean {
  return dueEnd(due).getTime() - now.getTime() <= DUE_SOON_HOURS * HOUR_MS;
}

/**
 * How soon (0 to 1), how to say it, and the day group, all from `dueBucket`, so they never
 * disagree. A soft deadline presses less.
 */
export function urgencyOf(
  due: Due | null,
  firm: boolean | undefined,
  now: Date
): { group: DueBucket; u: number; say: string } {
  const group = dueBucket(due, now);
  if (!due) return { group, u: 0.35, say: '' };
  const soft = firm === false ? 0.85 : 1;
  switch (group) {
    case 'overdue':
      return { group, u: 1, say: 'overdue' };
    case 'today': {
      if (!('at' in due)) return { group, u: 0.85 * soft, say: 'due today' };
      const close = dueEnd(due).getTime() - now.getTime() <= 4 * HOUR_MS;
      return {
        group,
        u: (close ? 1 : 0.85) * soft,
        say: `due ${clock(due.at)}${firm ? ', firm' : ''}`
      };
    }
    case 'tomorrow':
      return { group, u: 0.6 * soft, say: 'due tomorrow' };
    case 'week':
      return { group, u: 0.45 * soft, say: `due ${dueWords(due, now)}` };
    default:
      return { group, u: 0.3, say: '' };
  }
}

/**
 * The one rule for "slipping": a dated promise, or a taken-on ask, from a named person, from
 * `SLIP_REACH_DAYS` overdue to `SLIP_AHEAD_HOURS` ahead of its due's end. Not catch-up, snoozed or
 * a promise in someone else's words, nor one waiting on them or that Uuli is asking about (its
 * date passed and it asks once whether it is done). An AI-written title still counts.
 */
function isSlipping(k: OrderItem, now: Date): boolean {
  if (!k.who || k.catchup || k.kind === 'remember') return false;
  // What Uuli is not sure is the user's is never theirs to be late on.
  if (k.unsure) return false;
  // Waiting on them is not the user's to slip; an item Uuli is asking about asks, never nags.
  if (isTheirs(k) || k.ask_again) return false;
  if (k.kind === 'promise' && k.title_by === 'them') return false;
  if (!takenOn(k) && k.kind !== 'promise') return false;
  if (k.due === null) return false;
  const end = dueEnd(k.due).getTime();
  if (end < now.getTime() - SLIP_REACH_DAYS * 24 * HOUR_MS) return false;
  if (end > now.getTime() + SLIP_AHEAD_HOURS * HOUR_MS) return false;
  return !snoozed(k, now);
}

/** Ask me tomorrow still holds it. */
const snoozed = (k: OrderItem, now: Date) =>
  k.quiet_until !== null && new Date(k.quiet_until).getTime() > now.getTime();

/**
 * When work held from `from` comes back: `WORK_RESUMES_HOUR` after the joined stretch of holding
 * windows ends. Null when none covers `from`.
 */
function releaseFrom(holding: readonly HoldWindow[], from: Date): Date | null {
  let end = from;
  // Ends because no window covers a weekday's daytime. A stretch that does not move would hang
  // every read of the list, so it throws instead.
  for (
    let w = holding.find((h) => inWindow(h, end));
    w;
    w = holding.find((h) => inWindow(h, end))
  ) {
    const next = windowEnd(w, end);
    if (next.getTime() <= end.getTime())
      throw new Error(`the ${w} window covering ${end.toISOString()} does not end after it`);
    end = next;
  }
  if (end === from) return null;
  const resumes = new Date(end.getFullYear(), end.getMonth(), end.getDate(), WORK_RESUMES_HOUR);
  return resumes > end ? resumes : end;
}

/**
 * The one instant held work comes back (both a held item's `back` and when it is placed again),
 * or null. A hold outlasts its window until work resumes, so a stretch that ended this morning still
 * holds: it is found from the last instant before today's midnight.
 */
function holdUntil(holding: readonly HoldWindow[], now: Date): Date | null {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (const from of [new Date(today.getTime() - 1), now]) {
    const back = releaseFrom(holding, from);
    if (back && back > now) return back;
  }
  return null;
}

/** Which of Your list's sections an item belongs to. */
function sectionOf(k: OrderItem, now: Date): ListSection {
  if (k.kind === 'scam') return 'scam';
  // What Uuli is not sure is the user's waits apart until they say.
  if (k.unsure) return 'unsure';
  // Catch-up items sit together, asks and what the user took on alike.
  if (k.catchup) return 'catchup';
  // The rest is the one reader's (`sectionOf`), as every screen, count and answer sorts it: a
  // date ahead; waiting on them, which never competes for the user's attention; waiting on you,
  // older when it has waited a week since its last change; and what is left the user is on.
  const section = sectionOfFields(k);
  if (section === 'Dates ahead') return 'dates';
  if (section === 'Waiting on them') return 'theirs';
  if (section === 'Waiting on you') return isLive(k, now.getTime()) ? 'waiting' : 'older';
  return 'on-it';
}

/** Sections whose items never compete for the user's attention. */
const APART: readonly ListSection[] = ['scam', 'catchup', 'older', 'theirs', 'unsure'];

/**
 * A timed date that runs into a timed calendar event. All-day events do not count, nor does the
 * date's own entry on the calendar (the same start and title).
 */
function clashOf(k: OrderItem, events: OrderEvent[]): Placed['clash'] {
  if (k.kind !== 'plan' || !k.due || !('at' in k.due)) return null;
  const from = new Date(k.due.at).getTime();
  const to = from + CLASH_MINUTES * 60_000;
  const hit = events
    .filter((e) => {
      const start = new Date(e.at).getTime();
      if (e.minutes === null || (start === from && e.title === k.title)) return false;
      return start < to && from < start + e.minutes * 60_000;
    })
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())[0];
  return hit ? { title: hit.title, at: hit.at } : null;
}

/** How a clash is said: by the event's title only on exits that may carry calendar titles. */
const clashWords = (clash: NonNullable<Placed['clash']>, eventTitles: boolean) =>
  `clashes with ${eventTitles ? clash.title : 'a calendar event'} at ${clock(clash.at)}`;

/**
 * The why line, made only of factors. `whyWhole` holds the care's uncut words, so the exit guard
 * judges the whole before a cut splits a phrase. An unconfirmed care is said as Uuli's guess.
 */
function whyOf(
  k: OrderItem,
  touched: OrderCare[],
  say: string,
  clash: Placed['clash'],
  reader: Pick<Context, 'who' | 'eventTitles'>
): { why: string; whyWhole: string } {
  const care = touched.find((c) => c.confirmed) ?? touched[0];
  const minutes = k.about?.minutes;
  // An ask the user already said yes to needs doing, not a reply.
  const answered = saidYesTo(k);
  const line = (words: string | undefined) =>
    [
      clash ? clashWords(clash, reader.eventTitles) : '',
      k.who ? reader.who(k.who) : '',
      answered ? 'you said yes' : '',
      care && words !== undefined
        ? markGuess({ text: words, standing: care.confirmed ? 'confirmed' : 'sure' })
        : '',
      say,
      minutes
        ? `about ${minutes < 60 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`}`
        : ''
    ]
      .filter(Boolean)
      .join(' · ');
  return { why: line(care?.short), whyWhole: line(care?.text) };
}

/** Kept quiet: Uuli is sure, from the AI's read, that it does not need the user. */
function keptQuiet(k: OrderItem, touched: OrderCare[], urgent: boolean): boolean {
  const read = k.about;
  return (
    !takenOn(k) &&
    !touched.length &&
    !urgent &&
    read?.by === 'ai' &&
    read.stakes === 'low' &&
    read.score >= 85
  );
}

/** One item on its way through `placeAll`: what it decided, a `settled` place, what orders it. */
interface Draft {
  p: Omit<Placed, 'place'>;
  settled: Placed['place'] | null;
  raw: number;
  end: number;
  found: string;
  plan: boolean;
}

/** What `placeAll` reads for every item alike. */
interface Context {
  now: Date;
  inputs: OrderInputs;
  cares: Map<string, OrderCare>;
  events: OrderEvent[];
  heldUntil: Date | null;
  who: (name: string) => string;
  /** Whether a clash names the event's title, or only its time. */
  eventTitles: boolean;
  /** Settings' "Mark promises that are slipping": off, nothing is slipping. */
  marksSlipping: boolean;
}

/** Soonest due first, undated last; among equals, the newest found first. */
const byDue = (a: Draft, b: Draft) => a.end - b.end || b.found.localeCompare(a.found);
const byWeight = (a: Draft, b: Draft) => b.raw - a.raw || byDue(a, b);

/** Everything about one item but where Now, Today and Can wait share out. */
function draftOf(k: OrderItem, c: Context): Draft {
  const { now } = c;
  const section = sectionOf(k, now);
  const { group, u, say } = urgencyOf(k.due, k.about?.deadline?.firm, now);
  const urgent = group === 'overdue' || group === 'today';
  const touched = k.touches.flatMap((id) => c.cares.get(id) ?? []);
  // A lesson lifts a care or a person, never one item.
  const boost = c.inputs.boosts
    .filter(
      (b) =>
        (b.care !== undefined && k.touches.includes(b.care)) ||
        (b.who !== undefined && b.who === k.who)
    )
    .reduce((sum, b) => sum + b.boost, 0);
  const stakes = k.about?.stakes ? STAKES[k.about.stakes] : NO_STAKES;
  const raw = Math.min(
    1,
    careWeight(touched) *
      stakes *
      u *
      (takenOn(k) ? TAKEN_ON : 1) *
      (1 + Math.min(boost, BOOST_MOST))
  );
  const clash = clashOf(k, c.events);
  const slipping = c.marksSlipping && isSlipping(k, now);
  const end = k.due ? dueEnd(k.due).getTime() : Infinity;
  // Counted to the start of the due: its time, or for a day its midnight, as the calendar reads it.
  const start = k.due ? dueStart(k.due).getTime() : Infinity;
  const dueSoon =
    (section === 'on-it' || section === 'dates') &&
    end > now.getTime() &&
    start - now.getTime() <= DUE_SOON_HOURS * HOUR_MS;
  const personal = k.kind === 'plan' || touched.some((t) => t.through);

  let settled: Placed['place'] | null = null;
  let held: Placed['held'] = null;
  let back: string | null = null;
  // A plan whose time has gone by is a date, not work left to do: apart until the day ends.
  if (APART.includes(section) || (k.kind === 'plan' && (k.ask_again || group === 'overdue')))
    settled = 'apart';
  // The user's own Ask me tomorrow wins, even over something overdue.
  else if (snoozed(k, now)) [settled, held, back] = ['wait', 'asked-tomorrow', k.quiet_until];
  // Protected time holds only what is neither personal nor urgent.
  else if (c.heldUntil && !personal && !urgent)
    [settled, held, back] = ['wait', 'protected', c.heldUntil.toISOString()];
  else if (keptQuiet(k, touched, urgent)) settled = k.kind === 'plan' ? 'apart' : 'quiet';

  return {
    p: {
      id: k.id,
      section,
      group,
      score: Math.round(raw * 100),
      ...whyOf(k, touched, say, clash, c),
      touches: touched.map((t) => ({ id: t.id, label: t.short })),
      urgent,
      held,
      back,
      // One mark a row: an overdue item's date is its pill, never a second mark.
      mark: slipping && group === 'overdue' ? 'slipping' : dueSoon ? 'due-soon' : null,
      nudge: slipping,
      clash
    },
    settled,
    raw,
    end,
    found: k.found,
    plan: k.kind === 'plan'
  };
}

/**
 * Places every open item. One per input comes back, in the order every surface shows them: by
 * place, then score, then due, then newest found; set-apart items by due.
 */
export function placeAll(i: {
  items: OrderItem[];
  inputs: OrderInputs;
  events: OrderEvent[];
  now: Date;
  who: (name: string) => string;
  /** Whether a clash names the event's title, or only its time: the reader's exit decides. */
  eventTitles: boolean;
  marksSlipping: boolean;
}): Ordered {
  const holding = i.inputs.windows.filter((w) => w.holds).map((w) => w.window);
  const heldUntil = holdUntil(holding, i.now);
  const context: Context = {
    now: i.now,
    inputs: i.inputs,
    cares: new Map(i.inputs.cares.map((c) => [c.id, c])),
    events: i.events,
    heldUntil,
    who: i.who,
    eventTitles: i.eventTitles,
    marksSlipping: i.marksSlipping
  };

  // Shared out by weight, strongest first. What needs the user (urgent, an ask waiting on them, a
  // Due soon that is not a plan) takes Now or Today, never Can wait, or Home would contradict it.
  let inNow = 0;
  const share = (d: Draft): Placed['place'] => {
    const needs = d.p.urgent || d.p.section === 'waiting' || (d.p.mark === 'due-soon' && !d.plan);
    if (inNow < NOW_MOST && (d.raw >= NOW_AT || needs)) {
      inNow++;
      return 'now';
    }
    if (d.raw >= TODAY_AT || needs) return 'today';
    // A date that would only wait is set apart: it is not work.
    return d.plan ? 'apart' : 'wait';
  };
  const placed = i.items
    .map((k) => draftOf(k, context))
    .sort(byWeight)
    .map((d) => ({ d, place: d.settled ?? share(d) }));

  const sequence = (x: (typeof placed)[number]) => PLACES.indexOf(x.place);
  const items = placed
    .sort(
      (a, b) =>
        sequence(a) - sequence(b) || (a.place === 'apart' ? byDue(a.d, b.d) : byWeight(a.d, b.d))
    )
    .map(({ d, place }) => ({ ...d.p, place }));
  return { items, protected: heldUntil?.toISOString() ?? null, partial: [] };
}
