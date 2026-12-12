// The time ahead a question asks about: "what do I have going on this weekend", "anything
// tomorrow", "what's on Saturday". For such a question recall puts first what falls in that time:
// the fact sheet's list items and calendar events then. No date is read from a message
// (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md).
import { clock } from '@uuli/contract';
import type { NodeRow } from '@uuli/memory';
import type { Gate } from '../gate/index.ts';
import type { PassagePart } from '../gate/types.ts';
import { factSheet } from '../truth/sheet.ts';
import { reachOf, sheetLines } from './sheet-lines.ts';
import type { Fenced } from './prompt.ts';

const DAY_MS = 86_400_000;
/** The most calendar events a week of the time ahead carries: a full week fits. */
export const AHEAD_ITEMS = 40;
/** How many list items due in the time are read before sorting, so a full day never hides a later one. */
export const AHEAD_SCAN = 300;
/** The most all-day plans with no ask or promise in them: the rules hear many, most of them noise. */
export const AHEAD_LOOSE_PLANS = 5;

export interface Ahead {
  from: Date;
  to: Date;
  /** The time in the question's words: "this weekend", "tomorrow". */
  label: string;
  weekend: boolean;
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const startOfDay = (d: Date, add = 0): Date => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() + add);
  return x;
};

/**
 * The weekend `d` falls in or comes before, to the end of Sunday. Asked on its Friday it starts at
 * 5 pm; asked any other day it starts on Saturday, so a weekend asked about on a Monday never
 * begins with a Friday evening the AI would call "tonight".
 */
function weekendOf(d: Date, weeksOn = 0): { from: Date; to: Date } {
  const day = d.getDay();
  // Saturday and Sunday are in their weekend; any other day looks ahead to the next one.
  const toFriday = day === 6 ? -1 : day === 0 ? -2 : 5 - day;
  const friday = startOfDay(d, toFriday + 7 * weeksOn);
  const from = new Date(friday);
  if (day === 5 && weeksOn === 0) from.setHours(17, 0, 0, 0);
  else from.setDate(from.getDate() + 1);
  return { from, to: startOfDay(friday, 3) };
}

/**
 * The end of the week said on `d`: the end of the coming Sunday. Said on a Sunday, the end of
 * the next one, since a week asked about on its last day means the one ahead.
 */
export function endOfWeek(d: Date): Date {
  return startOfDay(d, d.getDay() === 0 ? 8 : 8 - d.getDay());
}

/** A bare day number right after a weekday ("Mon 7", "Sunday 13"), never a clock time. */
const NUMBER_AFTER =
  /^\.?,?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*(?::|\.\d|am\b|pm\b|a\.m|p\.m|o'clock))/;

/** A weekday cut short and followed by a day number: "Mon 7", "Sat 12th", "Thurs 10". */
const SHORT_WEEKDAY =
  /\b(mon|tues?|weds?|thu|thur|thurs|fri|sat|sun)\.?,?\s+(\d{1,2})(?:st|nd|rd|th)?\b/g;
const SHORT_INDEX: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  tues: 2,
  wed: 3,
  weds: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  fri: 5,
  sat: 6
};

/** How far ahead a weekday with a bare day number is looked for. */
const NUMBERED_REACH_DAYS = 62;

/**
 * Days from today to the first date numbered `n` that falls on `weekday`, within
 * `NUMBERED_REACH_DAYS`, or null: "Sun 13" is the 13th only when the 13th is a Sunday.
 */
function numberedDay(n: number, weekday: number, now: Date): number | null {
  for (let add = 0; add <= NUMBERED_REACH_DAYS; add++) {
    const d = startOfDay(now, add);
    if (d.getDate() === n && d.getDay() === weekday) return add;
  }
  return null;
}

/** "The next few weeks", "the coming two weeks", "the weeks ahead": how many weeks, or 0. */
const WEEK_COUNTS: Record<string, number> = {
  few: 3,
  couple: 2,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6
};
function weeksAhead(q: string): number {
  const m =
    /\b(?:next|coming|following)\s+(?:(few|couple(?:\s+of)?|two|three|four|five|six|[2-6])\s+)?weeks\b/.exec(
      q
    );
  if (m) return m[1] ? (WEEK_COUNTS[m[1].split(/\s/)[0]] ?? Number(m[1])) : 3;
  return /\bweeks ahead\b/.test(q) ? 3 : 0;
}

/** Questions about what happened, not what is coming. */
const LOOKS_BACK = /\b(last (night|week|weekend)|did i|what did|did we|happened|ago|yesterday)\b/;

/**
 * One window holding every window given: from the earliest start to the latest end. Its label is
 * the one window that holds all the others, else "the days asked about". None given, undefined.
 */
export function mergeAhead(windows: readonly (Ahead | undefined)[]): Ahead | undefined {
  const all = windows.filter((w): w is Ahead => !!w);
  if (all.length < 2) return all[0];
  const from = new Date(Math.min(...all.map((w) => w.from.getTime())));
  const to = new Date(Math.max(...all.map((w) => w.to.getTime())));
  const whole = all.find(
    (w) => w.from.getTime() === from.getTime() && w.to.getTime() === to.getTime()
  );
  return {
    from,
    to,
    label: whole?.label ?? 'the days asked about',
    weekend: all.some((w) => w.weekend)
  };
}

/**
 * The time ahead a question names, in local time, or undefined. Only what is still to come counts:
 * a window that has started begins now. A question that names several times ("futsal tonight,
 * then plan the rest of my week") gets one window holding them all.
 */
export function aheadFrom(question: string, now: Date): Ahead | undefined {
  const q = question.toLowerCase().replace(/[‘’]/g, "'");
  if (LOOKS_BACK.test(q)) return undefined;
  const make = (from: Date, to: Date, label: string, weekend = false): Ahead | undefined =>
    to > now ? { from: from > now ? from : new Date(now), to, label, weekend } : undefined;
  const found: (Ahead | undefined)[] = [];

  if (/\bnext weekend\b/.test(q)) {
    // Said on a weekend day, "next weekend" is the one after; any other day, the coming one.
    const on = now.getDay() === 6 || now.getDay() === 0 ? 1 : 0;
    const w = weekendOf(now, on);
    found.push(make(w.from, w.to, 'next weekend', true));
  } else if (/\b(this|the|this coming|coming)?\s*weekend\b/.test(q)) {
    const w = weekendOf(now);
    found.push(make(w.from, w.to, 'this weekend', true));
  }
  if (/\btonight\b/.test(q)) found.push(make(now, startOfDay(now, 1), 'tonight'));
  if (/\bday after tomorrow\b/.test(q))
    found.push(make(startOfDay(now, 2), startOfDay(now, 3), 'the day after tomorrow'));
  else if (/\b(tomorrow|tmrw)\b/.test(q))
    found.push(make(startOfDay(now, 1), startOfDay(now, 2), 'tomorrow'));
  if (/\bnext week\b/.test(q)) {
    const monday = startOfDay(now, (8 - now.getDay()) % 7 || 7);
    found.push(make(monday, startOfDay(monday, 7), 'next week'));
  }
  // "The rest of my week" is always ahead; "this week" only with words that look ahead.
  if (
    /\b(rest of (this|the|my) week|week ahead)\b/.test(q) ||
    (/\b(this|the|my) week\b/.test(q) &&
      /\b(have|got|coming|plan|planned|planning|busy|look like|looking|on|due|ahead)\b/.test(q))
  )
    found.push(make(now, endOfWeek(now), 'the rest of this week'));
  // Every weekday named, "Sundays" too: "not Saturday any more, Tuesday" spans both. "Up to
  // Saturday" or "until Saturday" runs from now to the end of it.
  for (const day of q.matchAll(
    new RegExp(
      `\\b(?:(up to|until|till|through|thru)\\s+)?(next|this|on|coming)?\\s*(${DAYS.join('|')})s?\\b`,
      'g'
    )
  )) {
    const want = DAYS.indexOf(day[3]);
    let add = (want - now.getDay() + 7) % 7;
    if (add === 0 && day[2] === 'next') add = 7;
    // "Sunday 13": the 13th, when the 13th is a Sunday.
    const end = day.index + day[0].length;
    const n = NUMBER_AFTER.exec(q.slice(end));
    const numbered = n ? numberedDay(Number(n[1]), want, now) : null;
    if (numbered !== null) add = numbered;
    const name = day[3][0].toUpperCase() + day[3].slice(1);
    // "Wednesday through Sunday" starts on Wednesday, not now.
    const fromNow =
      !!day[1] &&
      !new RegExp(`\\b(${DAYS.join('|')})s?\\s*$`).test(q.slice(0, day.index).trimEnd());
    found.push(
      fromNow
        ? make(now, startOfDay(now, add + 1), `now to the end of ${name}`)
        : make(startOfDay(now, add), startOfDay(now, add + 1), name)
    );
  }
  // A weekday cut short counts only with its day number, and only when they agree: "Mon 7 to
  // Sun 13" is the 7th to the 13th; "I sat 3 exams" names no day.
  for (const m of q.matchAll(SHORT_WEEKDAY)) {
    const add = numberedDay(Number(m[2]), SHORT_INDEX[m[1]], now);
    if (add === null) continue;
    const name = DAYS[SHORT_INDEX[m[1]]];
    found.push(
      make(startOfDay(now, add), startOfDay(now, add + 1), name[0].toUpperCase() + name.slice(1))
    );
  }
  if (/\btoday\b/.test(q) && /\b(have|got|coming|planned|on|due|left|plans?)\b/.test(q))
    found.push(make(now, startOfDay(now, 1), 'today'));
  if (/\b(coming up|upcoming|ahead of me|next few days|this coming)\b/.test(q))
    found.push(make(now, startOfDay(now, 8), 'the next seven days'));
  // "The next few weeks": every day of them, so a weekly slot is checked week by week.
  const weeks = weeksAhead(q);
  if (weeks) found.push(make(now, startOfDay(now, 7 * weeks + 1), `the next ${weeks} weeks`));
  return mergeAhead(found);
}

export interface AheadLine {
  text: string;
  /** The line with its words and names as stored: what the gate judges. */
  whole: string;
  cite: string;
  label?: string;
  at?: string;
  handles?: string[];
  theirs?: Fenced[];
  /** A message, word for word, for the gate to fence. */
  passage?: PassagePart;
  /** The list item or occurrence the line states (`item:<id>`, `event:<id>`). */
  refs?: string[];
  /**
   * What leaves in its place when the rules hold it: the line with a stand-in for the held thing
   * (`gate.standIn`), its kind and time, nothing of its words.
   */
  heldAs?: string;
  /** The messages whose words the line carries (`msg:<id>`): an item's newest from the other side. */
  carries?: string[];
}

/**
 * What falls in the time ahead: list items due then and calendar events then, from the fact sheet.
 * Another person's list title rides in a slot for the gate to fence, or stays out when
 * `theirWords` is false (then an item says what kind it is, who and when). A calendar title goes
 * only where the gate carries calendar.
 */
export async function aheadLines(
  ahead: Ahead,
  opts: {
    now: Date;
    gate: Gate;
    theirWords: boolean;
  }
): Promise<AheadLine[]> {
  const { gate } = opts;
  // A window longer than a day that starts today reaches back to the day's start, so what was
  // agreed for earlier today is still said, as past.
  const reach = reachOf(ahead, DAY_MS);
  // What falls in the time is the fact sheet for it, as every reader of a window has it: items by
  // the one reader's section, events as they stand, who had the last word, the clashes Home shows.
  // A full week of events each week asked about: three weeks of evenings are read to their last day.
  const weeks = Math.max(
    1,
    Math.ceil((ahead.to.getTime() - reach.from.getTime() + DAY_MS) / (7 * DAY_MS))
  );
  const sheet = await sheetLines(await factSheet(opts.now, reach), gate, {
    now: opts.now,
    theirWords: opts.theirWords,
    events: AHEAD_ITEMS * weeks,
    loose: AHEAD_LOOSE_PLANS
  });
  if (!sheet) return [];
  return [...sheet.clashes, ...sheet.firm, ...sheet.calendar, ...sheet.loose];
}

/** A coming event's start as a line ends with it, " At 8:00 AM.", or nothing for an all-day one. */
export function eventTime(n: Pick<NodeRow, 'source' | 'kind' | 'at' | 'facts'>): string {
  if (n.source !== 'calendar' || n.kind !== 'upcoming' || !n.at || n.facts.allDay === true)
    return '';
  return ` At ${clock(new Date(n.at))}.`;
}

/** The calendar items that carry an event's title. */
const TITLED = new Set(['upcoming', 'recurring']);

/**
 * An event title someone else wrote, for the gate to fence: an invite where the gate carries
 * calendar, else their words like any other. Null for the user's own event and any other node.
 */
export function invitedTitle(
  e: Pick<NodeRow, 'source' | 'kind' | 'label' | 'facts'>,
  gate: Gate
): Fenced | null {
  if (e.source !== 'calendar' || !TITLED.has(e.kind ?? '') || e.facts.invited === false)
    return null;
  return { who: null, words: e.label, quoted: false, ...(gate.calendar ? { invite: true } : {}) };
}
