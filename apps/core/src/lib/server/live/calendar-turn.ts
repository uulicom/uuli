// What a chat turn's calendar tools need to know before any calendar code loads: the switch, the
// user's own typed words this turn (the consent gate looks for a change's `because` in them), and
// what the tools did. Kept apart from `calendar.ts` so `turn.ts` (and through it the AI call)
// loads no calendar, list or truth code.
// docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
// docs/decisions/2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md
import type { AccessChoice, Day } from '@uuli/contract';
import { typedOf } from './consent.ts';

/** The calendar tools, each its own way out with its own line in What left this Mac. */
export type CalendarToolName = 'add_event' | 'move_event' | 'rename_event' | 'remove_event';

/** Where a change came from: a chat's tool, a list item's Add to Calendar, or a Fix card. */
export type CalendarSource = CalendarToolName | 'add_to_calendar' | 'fix';

/** What a tool did this turn, for the chat check. */
export interface CalendarDone {
  tool: CalendarToolName | 'fix';
  change: string;
  /** Waiting on the user's Yes: nothing changed yet. */
  waiting: boolean;
  /**
   * The words the consent gate found the change resting on, in what the user typed (its
   * `because`), when it found them. A note made in the same turn on the same words is about this
   * change (`ask.ts`).
   */
  because?: string;
  /** The day the change leaves the event on: an add's or a move's new day, else the event's own. */
  day?: Day;
}

/** A chat turn's calendar: the chat, the user's line its cards go under, and what they typed. */
export interface CalendarTurn {
  chat: string;
  line: string | null;
  /** The user's own words this turn, quoted text taken out (`consent.ts` `typedOf`). */
  typed: string;
  done: CalendarDone[];
}

/**
 * "Change your calendar when you ask": on unless the user turned it off. It changes nothing on its
 * own and sends nothing more; macOS asks the user the first time a change needs its yes.
 */
export const calendarChangesOn = (access: AccessChoice | null): boolean =>
  access?.liveCalendar !== false;

/**
 * A turn's calendar tools, for a chat the user started with the calendar read on. A yes to a
 * change Uuli offered in its last answer needs no reading of that offer: the AI calls the tool
 * with the yes as its `because`, so `_offer` is not read.
 */
export function calendarTurn(
  chat: string,
  line: string | null,
  question: string,
  _offer?: string
): CalendarTurn {
  return { chat, line, typed: typedOf(question), done: [] };
}
