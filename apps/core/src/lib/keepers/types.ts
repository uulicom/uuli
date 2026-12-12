// What the page sees of a keeper (lib/server/watch/keepers.ts has the server side).

import {
  addDays,
  atHour,
  clock as clockAt,
  dateWords,
  dayOf,
  daysBetween,
  dueDay,
  dueFrom,
  dueWords,
  weekdayOf,
  WEEKDAYS,
  type Day,
  type Due,
  type DueBucket
} from '@uuli/contract';
import {
  answerOf,
  changedAt,
  holderOf,
  SAID_NO_LINE,
  sectionOfFields,
  type StateLine
} from './item-state.ts';
import { send } from '#lib/api.ts';
import type { Learned } from '#lib/lessons/learned.ts';
import type { SlotAsk } from '#lib/truth/fix.ts';
import { choiceStands } from './custom-due.ts';

export type KeeperKind = 'ask' | 'promise' | 'support' | 'plan' | 'remember' | 'scam';

/** The ways to wave an item off, in the card's order, each with the reason it stores. */
export const WAVE_OFF = [
  { reason: 'not-mine', label: 'Not for me' },
  { reason: 'no-action', label: 'No action needed' },
  { reason: 'not-important', label: 'Not important' }
] as const;
export type WaveOff = (typeof WAVE_OFF)[number]['reason'];
/** Why an item was dismissed: a wave-off, or `cleared` by Clear the asks or Clear these. */
export type Reason = WaveOff | 'cleared';

/** One button where an ask card waves an item off. */
export type WaveOffControl =
  | { kind: 'open'; label: string }
  | { kind: 'reason'; reason: WaveOff; label: string }
  | { kind: 'no'; label: string }
  | { kind: 'cancel'; label: string };

/**
 * The history line of an ask the user said no to: it stays, since they still owe an answer
 * (docs/decisions/2026-12-08_a-promise-in-chat-is-one-item.md). The list's one writer starts every
 * answer no with it, wherever it was said (`applyChange`).
 */
export const SAID_NO = SAID_NO_LINE;

/** Whether the user's answer on an ask is a no, so the card says an answer is still owed. */
export const saidNo = (
  k: Pick<KeeperView, 'kind' | 'committed' | 'reply'> & { history?: readonly StateLine[] }
): boolean => answerOf({ ...k, status: 'open', title: '', due: null, due_day: null }) === 'no';

/**
 * Where an ask card waves an item off: one "Not for me" at rest; once pressed, the reasons of
 * `WAVE_OFF`, "Say no" beside "No action needed" (the ask stays: an answer is still owed), and
 * Cancel in its place.
 */
export function waveOffControls(open: boolean): WaveOffControl[] {
  if (!open) return [{ kind: 'open', label: 'Not for me' }];
  return [
    ...WAVE_OFF.flatMap((w): WaveOffControl[] => [
      { kind: 'reason', reason: w.reason, label: w.label },
      ...(w.reason === 'no-action' ? [{ kind: 'no' as const, label: 'Say no' }] : [])
    ]),
    { kind: 'cancel', label: 'Cancel' }
  ];
}

/** What a covered chat line shows as until it is clicked: the one name for it, on every screen. */
export const PRIVATE_ITEM = 'Private item';

export interface KeeperView {
  id: string;
  kind: KeeperKind;
  title: string;
  /** The calendar's own id for its event, once linked: a linked item offers no Add to Calendar. */
  event_ref?: string | null;
  detail: string | null;
  who: string | null;
  app: string | null;
  due: string | null;
  /** An all-day due, as a date. Set only when `due` is null. */
  due_day: Day | null;
  due_text: string | null;
  status: 'open' | 'done' | 'dismissed' | 'maybe-changed' | 'past';
  confidence: 'heard' | 'repeated' | 'confirmed' | 'on-calendar';
  /**
   * `doubt` marks a question Uuli asks: which day it is, or whether it is done already. `zone`
   * marks a day question that also asks where that person is (a time said on their own clock).
   * `answer` marks the answer the list's writer set. `same` names an open item the watcher found
   * may be the same job: the card asks "Same as …?" with Join, and `apart` says the user kept them
   * both. `worked` is a due a chat's AI worked out and offered, never set (`workedOutDue`).
   */
  history: HistoryLine[];
  found: string;
  ask_again: boolean;
  sorter: 'rules' | 'ai' | 'you';
  /** Taken on: a yes in the conversation, or "I'll do it" in Uuli. */
  committed: boolean;
  /** The user's own words, when they answered in the conversation. */
  reply: string | null;
  reply_at: string | null;
  reply_id?: string | null;
  /** From the one-time catch-up of what happened before Uuli started. */
  catchup?: boolean;
  /** The words of its message the job rests on; null or absent when none was found. */
  quote?: string | null;
  /** Uuli is not sure it is the user's: it waits under "Not sure these are yours". */
  unsure?: boolean;
  /** The conversation it came from, as its app keys it. */
  conversation?: string | null;
  /** A group's or channel's name; null for a one to one. */
  channel?: string | null;
  /** The messages it rests on, by id, oldest first. */
  evidence?: string[];
  /** When Uuli first kept it. */
  added?: string;
  /** Uuli's read of what it is about: the job, what done looks like, what it needs. */
  about?: {
    job: string;
    done_when?: string;
    needs: {
      what: string;
      found?: { kind: 'file' | 'event'; label: string; path?: string; at?: string };
      hint?: string;
    }[];
    deadline: { firm: boolean; why: string } | null;
    stakes?: 'high' | 'medium' | 'low';
    minutes?: number;
    score: number;
    by: 'rules' | 'ai';
  } | null;
  /** Its subject id, `item:<id>`, as the truth layer names it. */
  subject?: string;
  /** Slots the truth layer left open: the row shows both sides and asks. */
  asks?: SlotAsk[];
  /**
   * Waiting on them: who it waits on now ('' when no one was named). Null or absent while it is
   * the user's to do.
   */
  waiting_on?: string | null;
  /**
   * The item and its calendar event disagree: when the calendar has it, and whether Uuli may move
   * the event (the calendar switch is on and the event is the user's own).
   */
  calendar_differs?: CalendarDiffers | null;
  /** What your connected AI last changed over MCP, until you undo it or say it looks right. */
  ai_change?: {
    kind: 'close' | 'due';
    at: string;
    how?: 'done' | 'not-needed';
    due?: string | null;
    note?: string;
  } | null;
}

/** One line of an item's history, as `KeeperView.history` carries it. */
export interface HistoryLine {
  /** A follow-up belongs to the current handoff and never replaces the deadline. */
  checkIn?: Due | null;
  at: string;
  change: string;
  doubt?: 'day' | 'done';
  zone?: { person: string };
  answer?: import('@uuli/contract').ItemAnswer;
  same?: string;
  apart?: string;
  worked?: { due: Due; why?: string };
}

/**
 * The due a chat's AI worked out for this item and offered (a history line's `worked`), while the
 * item is still open with no date; else null. The picker offers it first, "as Uuli worked out",
 * and nothing sets it but the user's press.
 * docs/decisions/2026-12-09_a-due-uuli-works-out-is-offered.md
 */
export function workedOutDue(
  k: Pick<KeeperView, 'history' | 'due' | 'due_day' | 'status'>
): { due: Due; why?: string } | null {
  if (k.status !== 'open' && k.status !== 'maybe-changed') return null;
  if (dueFrom(k.due, k.due_day)) return null;
  return k.history.findLast((h) => h.worked)?.worked ?? null;
}

/** Where an item and its calendar event disagree (`KeeperView.calendar_differs`). */
export interface CalendarDiffers {
  /** The calendar's occurrence (`calendar_ahead` id). */
  event: string;
  /** When the calendar's own entry has it: an instant, or a day for an all-day event. */
  at: string;
  allDay: boolean;
  /** Uuli may move the event: "Change your calendar when you ask" is on and it is the user's own. */
  canMove: boolean;
  /** Someone else organised the event: only they can move it. */
  invited: boolean;
  /**
   * When a message or the user's word moved the event from where the calendar has it, who moved it
   * and to when ("A message on Tue 8 Dec moved it to Sun 13 Dec, 1 PM."): the Fix moves the
   * calendar there.
   */
  movedBy?: string;
}

/**
 * Passed: a one-off whose date has gone by. Uuli asks once (`ask`, a history line with
 * `doubt: 'done'`), and a week on, unanswered, it leaves the open list (`closed`).
 */
export const PASSED = {
  ask: (when: string) => `Its date passed (${when}). Is it done?`,
  closed: 'Passed: its date went by over a week ago and it was not marked done',
  /** Whether a history line is Uuli's question about a passed date. */
  is: (line: string) => /^Its date passed \(.*\)\. Is it done\?$/.test(line)
};

/** Still on the list: not done, dropped, or passed. */
const stillOpen = (s: KeeperView['status']) => s === 'open' || s === 'maybe-changed';

/** Waiting on them: someone else holds it now, whatever it is. */
export const isTheirs = (k: Pick<KeeperView, 'waiting_on' | 'status'>) =>
  holderOf(k) !== 'you' && stillOpen(k.status);

/** Waiting on you: someone asked or reported a problem, and you have not said yes yet. */
export const isWaiting = (
  k: Pick<KeeperView, 'kind' | 'committed' | 'status'> & Partial<Pick<KeeperView, 'waiting_on'>>
) => sectionOfFields(k) === 'Waiting on you';

/** You're on it: anything you took on, promised, or asked Uuli to remember, that is no date ahead. */
export const isCommitted = (
  k: Pick<KeeperView, 'kind' | 'committed' | 'status'> & Partial<Pick<KeeperView, 'waiting_on'>>
) => sectionOfFields(k) === "You're on it";

/**
 * The open item the watcher found this one may be the same job as (a history line's `same`), while
 * it is still open and the user has not kept them apart; else null. The card asks "Same as …?"
 * with Join and Keep both: nothing joins without the tap.
 */
export function sameOffered(
  k: Pick<KeeperView, 'id' | 'history'>,
  open: readonly Pick<KeeperView, 'id' | 'title'>[]
): { id: string; title: string } | null {
  const offer = [...k.history].reverse().find((h) => h.same || h.apart);
  if (!offer?.same || offer.same === k.id) return null;
  const other = open.find((x) => x.id === offer.same);
  return other ? { id: other.id, title: other.title } : null;
}

/**
 * The user put it on their list themselves (the Add box, a chat, a picked line): every such item is
 * kept by `remember` under this id. Its card says "You added this", never that someone asked, even
 * when it names who it is for (docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md).
 */
export const youAdded = (k: Pick<KeeperView, 'id'>) => k.id.startsWith('k:remember:');

/** The calendar day an instant falls on, as every date a person reads counts it. */
export const dayAt = (at: string | number | Date): Day => dayOf(new Date(at));

/** Days from the one `at` fell on to the one `now` is on: 0 the same day, 1 the day after. */
const daysSince = (at: string, now: number | Date): number => daysBetween(dayAt(at), dayAt(now));

/** How many days an ask stays live; older ones sit apart on Your list. */
const LIVE_DAYS = 7;

/**
 * A live ask: not from the catch-up, and changed no more than a week of days ago. Its last change
 * counts, not when it was found: an old ask the user just answered is live again.
 */
export const isLive = (
  k: Pick<KeeperView, 'kind' | 'committed' | 'status' | 'catchup' | 'found'> & {
    history?: readonly (StateLine & { at: string })[];
    waiting_on?: string | null;
  },
  now = Date.now()
) =>
  isWaiting(k) && !k.catchup && daysSince(new Date(changedAt(k)).toISOString(), now) <= LIVE_DAYS;

// The contract's, so the order and this file group by one set of buckets.
export type { DueBucket };
export { dueBucket } from '@uuli/contract';
export const BUCKET_LABEL: Record<DueBucket, string> = {
  overdue: 'Overdue',
  today: 'Today',
  tomorrow: 'Tomorrow',
  week: 'This week',
  later: 'Later',
  none: 'No date'
};

/**
 * Quick due choices, counted in calendar days. A choice already past is left out (`choiceStands`), and
 * no two set the same due (the first listed stays). A due Uuli worked out and offered (`worked`,
 * from `workedOutDue`) comes first, then `asked` (I'll do it) as the asker gave it. `newDate` (New
 * date) leaves out the choice that would set the same due again.
 */
export function dueChoices(
  now = new Date(),
  {
    asked,
    worked,
    newDate
  }: { asked?: Due | null; worked?: Due | null; newDate?: { due: Due | null } } = {}
): { label: string; iso: string | null }[] {
  const today = dayAt(now);
  /** `h` o'clock on the wall clock, `days` days from today. */
  const at = (days: number, h: number) => atHour(addDays(today, days), h).toISOString();
  const friday = (5 - weekdayOf(today) + 7) % 7;
  const monday = (1 - weekdayOf(today) + 7) % 7 || 7;
  const evening = now < new Date(at(0, 17));
  const tonight = at(0, evening ? 17 : 21);
  const tomorrow = at(1, 9);
  const endOfWeek = at(friday, 17);
  const nextMonday = at(monday, 9);
  const isoOf = (d: Due) => ('day' in d ? d.day : new Date(d.at).toISOString());
  const choices = [
    ...(worked
      ? [{ label: `${dueWords(worked, now)}, as Uuli worked out`, iso: isoOf(worked) }]
      : []),
    ...(asked
      ? [
          {
            label: `${dueWords(asked, now)}, as asked`,
            iso: isoOf(asked)
          }
        ]
      : []),
    { label: `${evening ? 'Today' : 'Tonight'}, ${clock(tonight)}`, iso: tonight },
    { label: `Tomorrow, ${clock(tomorrow)}`, iso: tomorrow },
    {
      label: friday === 0 ? `This Friday, ${clock(endOfWeek)}` : 'End of the week',
      iso: endOfWeek
    },
    { label: `Next Monday, ${clock(nextMonday)}`, iso: nextMonday },
    { label: 'No date', iso: null }
  ];
  /** Whether a choice would set the due New date moves the item from. */
  function setsItAgain(iso: string | null): boolean {
    if (!newDate) return false;
    const was = newDate.due;
    if (iso === null || was === null) return iso === was;
    return 'at' in was && Date.parse(iso) === Date.parse(was.at);
  }
  return choices.filter(
    (c, i) =>
      choiceStands(c.iso, now) &&
      choices.findIndex((o) => o.iso === c.iso) === i &&
      !setsItAgain(c.iso)
  );
}

/**
 * "2 h ago", "yesterday", "24 Nov": when something was said, briefly. Under a day it is a count of
 * minutes or hours; after that "yesterday" for the day before, else its date.
 */
export function ago(iso: string, now = Date.now()): string {
  const ms = now - new Date(iso).getTime();
  const min = Math.round(ms / 60_000);
  // A time still ahead (a clock a little off, or a seeded day): say the time, not "just now".
  if (ms < -60_000) return clock(iso);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  if (daysSince(iso, now) === 1) return 'yesterday';
  return dateWords(dayOf(new Date(iso)), new Date(now));
}

/** The user's own words: the reply column, or (for items merged before it existed) the history line. */
export function yourWords(k: Pick<KeeperView, 'reply' | 'history'>): string | null {
  if (k.reply) return k.reply;
  const h = k.history.find((x) => x.change.startsWith('You said yes: '));
  return h ? h.change.slice('You said yes: '.length).replace(/^"|"$/g, '') : null;
}

export const KIND_LABEL: Record<KeeperKind, string> = {
  ask: 'Asked of you',
  promise: 'You said you would',
  support: 'Problem report',
  plan: 'Plan',
  remember: 'Remember',
  scam: 'Looks like a scam'
};

/** Which brand band each kind wears (1 to 4). */
export const KIND_BAND: Record<KeeperKind, number> = {
  ask: 1,
  promise: 2,
  support: 3,
  plan: 4,
  remember: 2,
  scam: 3
};

/** What a pill puts before a past due's `dueInLine`: the contract's, one home for the words. */
export { WAS_DUE } from '@uuli/contract';

/** The word before a due time that has not passed, then `dueInLine`'s day. */
export const DUE = 'Due';

/**
 * The contract's `dueWords` to read inside a sentence, counted in calendar days: "Moved to today,
 * 5:30 PM.", "Due tomorrow, 9 AM". At 11 PM a due at 1:30 AM is still today.
 */
export function dueInLine(due: Due, now = new Date()): string {
  return dueWords(due, now).replace(/^(Today|Tomorrow|Yesterday)/, (w) => w.toLowerCase());
}

/** The contract's clock time, "9 AM", "8:12 PM", for the ISO text a list row carries. */
export const clock = (iso: string): string => clockAt(new Date(iso));

/** How sure Uuli is, in words: "on your calendar", "heard once, 4 months ago". */
export function sureness(k: KeeperView, now = Date.now()): string {
  if (k.status === 'maybe-changed') return 'may have changed';
  // The user's time stands against the calendar's: say both, never "on your calendar".
  const told = k.history.findLast((h) => h.change.startsWith('You told Uuli '));
  if (told && k.confidence === 'confirmed') return told.change.replace(/^You/, 'you');
  // A date the user moved in a chat stands against the one their message gave: say both.
  const moved = k.history.findLast((h) => h.change.startsWith('New date: you said so'));
  if (moved && k.due_text) return `you gave a new date; their message said ${k.due_text}`;
  if (k.confidence === 'on-calendar') return 'on your calendar';
  if (k.confidence === 'confirmed') return 'you confirmed it';
  // A date the user moved says so, never that they agreed to the item.
  if (k.history.some((h) => h.change.startsWith('You moved it to'))) return 'you moved it';
  const days = daysSince(k.found, now);
  const ago =
    days <= 0
      ? 'today'
      : days === 1
        ? 'yesterday'
        : days < 60
          ? `${days} days ago`
          : `${Math.round(days / 30)} months ago`;
  return k.confidence === 'repeated' ? `said more than once, last ${ago}` : `heard once, ${ago}`;
}

/**
 * What a plan row says before how sure Uuli is: the weekday (and the time, when it has one), who
 * said it and the app it came from, each left out when unknown. A day-only plan says its day alone.
 */
export function planLine(k: Pick<KeeperView, 'due' | 'due_day' | 'who' | 'app'>): string {
  const due = dueFrom(k.due, k.due_day);
  const day = due ? WEEKDAYS[weekdayOf(dueDay(due))] : '';
  return [due && 'at' in due ? `${day}, ${clock(due.at)}` : day, k.who ?? '', k.app ?? '']
    .filter(Boolean)
    .join(' · ');
}

/**
 * The question Uuli asks about an item, when its newest history line is one and it still asks:
 * which day it is ("4 Dec or 11 Dec"), or whether it is done already.
 */
export function doubtOf(
  k: Pick<KeeperView, 'history' | 'ask_again' | 'status'>
): { kind: 'day' | 'done'; line: string } | null {
  // A worked-out due offered after the question does not answer it.
  const last = k.history.findLast((h) => !h.worked);
  if (!k.ask_again || !last?.doubt) return null;
  if (k.status !== 'open' && k.status !== 'maybe-changed') return null;
  return { kind: last.doubt, line: last.change };
}

/** A date only heard, never repeated, over 90 days old: shown as unsure, not as fact. */
export const unsure = (k: KeeperView, now = Date.now()) =>
  k.confidence === 'heard' && daysSince(k.found, now) > 90;

/**
 * One action on a list item: answers its Undo handle, null when nothing changed, and throws when
 * the core refuses. `due` and `reason` come by name so they cannot be swapped. Components save
 * through `itemSaves` in `nudge.ts`, never this.
 */
export async function act(
  id: string,
  action: string,
  { due, reason }: { due?: string | null; reason?: WaveOff } = {}
): Promise<string | null> {
  const r = await send<{ ok: boolean; undo: string | null }>('/api/keepers', 'POST', {
    id,
    action,
    due,
    reason
  });
  return r.undo;
}

/**
 * Your list's answer to a change the user's AI made: `undo-ai` puts it back, `keep-ai` keeps it.
 * Throws when the core refuses, or answers that nothing was put back (another window undid it
 * first), so Undo never says it did.
 */
export async function answerAiChange(
  id: string,
  action: 'undo-ai' | 'keep-ai'
): Promise<{ learned?: Learned }> {
  const r = await send<{ ok: boolean; learned?: Learned }>('/api/keepers', 'POST', { id, action });
  if (!r.ok) throw new Error('/api/keepers: nothing was put back');
  return r;
}

/**
 * Change...: what the user says changed. The answer is `editKeeper`'s: what Uuli changed and its
 * Undo, or `held` when the door kept the words out. Throws when the core refuses, so the box
 * stays open.
 */
export function tellChange(id: string, text: string) {
  return send<{ said: string; undo: string | null } | { held: string }>('/api/keepers', 'POST', {
    id,
    action: 'say',
    text
  });
}

/** What Add to Calendar did: the line the row shows, and the change Undo takes back. */
export interface CalendarAdded {
  said: string;
  /** The calendar change (`live/calendar.ts`), when it was added on this Mac with Undo. */
  change?: string;
}

/**
 * Puts a plan on the calendar: on a Mac at once, with Undo, never by opening Calendar. Answers the
 * line to show, or why it did not. Throws when the core refuses the request, so the row says that too.
 * docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
 */
export async function addToCalendar(id: string): Promise<CalendarAdded> {
  const r = await send<{ ok: boolean; why?: string; said?: string; change?: string }>(
    '/api/keepers/calendar',
    'POST',
    { id }
  );
  if (!r.ok) return { said: r.why ?? 'That did not go on your calendar. Try again.' };
  return { said: r.said ?? 'On your calendar.', ...(r.change ? { change: r.change } : {}) };
}

/**
 * Fix on an item whose calendar event disagrees: the event moves to when the item is due, with
 * Undo. Answers the line to show and the change, or why it did not.
 */
export async function fixCalendar(id: string): Promise<CalendarAdded> {
  const r = await send<{ ok: boolean; why?: string; said?: string; change?: string }>(
    '/api/keepers/calendar',
    'POST',
    { id, fix: 'event' }
  );
  if (!r.ok) return { said: r.why ?? 'Your calendar did not change. Try again.' };
  return { said: r.said ?? 'Moved on your calendar.', ...(r.change ? { change: r.change } : {}) };
}

/** Undo of a calendar change: the event back as it was. Answers why when it could not. */
export async function undoCalendar(change: string): Promise<string | null> {
  const r = await send<{ ok: boolean; why?: string }>('/api/calendar', 'POST', { undo: change });
  return r.ok ? null : (r.why ?? 'That did not undo.');
}
