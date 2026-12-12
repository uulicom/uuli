// The one home of the list order's types: where each open item goes, and why. Plain TypeScript
// with no server import, so the pages and the server read the same shapes. The server's
// `placeAll` decides every field below on each read, and the views only group what it decided.
import { DAY_START_HOUR, userDayStart, type Due, type DueBucket } from '@uuli/contract';
import type { KeeperView } from './types.ts';

/** Where an item sits: Now, Today, Can wait, Kept quiet, or set apart from the work. */
export const PLACES = ['now', 'today', 'wait', 'quiet', 'apart'] as const;
export type Place = (typeof PLACES)[number];

/**
 * Your list's sections. Named apart from recall's `Section`, which means something else. `theirs`
 * is Waiting on them: the user waits on someone else before it can go on. `unsure` is what Uuli
 * is not sure is the user's, set apart until they say.
 */
export const SECTIONS = [
  'waiting',
  'on-it',
  'theirs',
  'dates',
  'catchup',
  'older',
  'scam',
  'unsure'
] as const;
export type ListSection = (typeof SECTIONS)[number];

/** Now holds at most this many items. */
export const NOW_MOST = 3;

/** One item as the order placed it. */
export interface Placed {
  id: string;
  place: Place;
  section: ListSection;
  group: DueBucket;
  /** 0 to 100. */
  score: number;
  /** Made only of factors; begins with the clash when there is one. */
  why: string;
  /**
   * The same line built from the cares' uncut words. The exit guard judges this whole line, so a
   * shortened `why` never splits a phrase the user's rules hold back.
   */
  whyWhole: string;
  /** The cares this item touches, each with the care's short name as its label. */
  touches: { id: string; label: string }[];
  /** Overdue or due today, by the user's local day. */
  urgent: boolean;
  held: 'protected' | 'asked-tomorrow' | null;
  /** The ISO instant a held item returns. */
  back: string | null;
  mark: 'slipping' | 'due-soon' | null;
  /** New date and Ask me tomorrow show on the row. */
  nudge: boolean;
  clash: { title: string; at: string } | null;
}

/** Your list's entry: Your list shows no mark and no nudge. */
export type ListPlaced = Omit<Placed, 'mark' | 'nudge'>;

/** A part of the order's read that can fail on its own, leaving the rest placed. */
export type OrderPart = 'picture' | 'events';

export interface Ordered {
  /** One per input item, in order. */
  items: Placed[];
  /** The ISO instant protected time ends, while the user is in it. */
  protected: string | null;
  partial: OrderPart[];
}

/** What the order reads of one open item. */
export interface OrderItem extends Pick<
  KeeperView,
  'id' | 'kind' | 'status' | 'who' | 'title' | 'detail' | 'committed' | 'ask_again' | 'found'
> {
  /** Who it waits on now; null while it is the user's to do. */
  waiting_on?: string | null;
  /** The user's own words, when they answered: a reply with no yes is a maybe. */
  reply?: string | null;
  /**
   * Its history, for the answer the list's writer marked (`answerOf`) and when it last changed
   * (`changedAt`): an item changed this week is never "Older".
   */
  history?: KeeperView['history'];
  due: Due | null;
  catchup: boolean;
  /** Uuli is not sure it is the user's: it waits apart until they say. */
  unsure?: boolean;
  quiet_until: string | null;
  title_by: 'you' | 'them' | 'ai';
  about: Pick<
    NonNullable<KeeperView['about']>,
    'stakes' | 'minutes' | 'deadline' | 'by' | 'score'
  > | null;
  /** Care ids, worked out on this read by the picture's `touches`. */
  touches: string[];
}

/** A care as the order weighs it. */
export interface OrderCare {
  id: string;
  short: string;
  /** The care's uncut words, so the exit guard judges the whole before any cut. */
  text: string;
  confirmed: boolean;
  /** Shows through protected time. */
  through: boolean;
}

/** The stretches of time a care can protect. */
export const HOLD_WINDOWS = ['evenings', 'weekends'] as const;
export type HoldWindow = (typeof HOLD_WINDOWS)[number];

const minutesOf = (at: Date) => at.getHours() * 60 + at.getMinutes();
const EVENING_FROM = 17 * 60 + 30;
const EVENING_TO = 6 * 60;
const SATURDAY = 6;
const SUNDAY = 0;

/**
 * Each window in local time: what it covers and when its stretch ends. An evening belongs to the
 * weekday it began on (Friday's runs to 6 AM Saturday; Sunday has none). A weekend covers the user
 * days Saturday and Sunday, which turn at `DAY_START_HOUR`.
 */
const WINDOWS: Record<HoldWindow, { covers: (at: Date) => boolean; end: (at: Date) => Date }> = {
  evenings: {
    covers: (at) => {
      const day = at.getDay();
      if (minutesOf(at) >= EVENING_FROM) return day >= 1 && day <= 5;
      return minutesOf(at) < EVENING_TO && day >= 2 && day <= 6;
    },
    end: (at) => {
      const morning = minutesOf(at) >= EVENING_FROM ? 1 : 0;
      return new Date(at.getFullYear(), at.getMonth(), at.getDate() + morning, EVENING_TO / 60);
    }
  },
  weekends: {
    covers: (at) => [SATURDAY, SUNDAY].includes(userDayStart(at).getDay()),
    // The start of Monday's user day: two days on from Saturday's, one from Sunday's.
    end: (at) => {
      const day = userDayStart(at);
      const toMonday = day.getDay() === SATURDAY ? 2 : 1;
      return new Date(day.getFullYear(), day.getMonth(), day.getDate() + toMonday, DAY_START_HOUR);
    }
  }
};

/**
 * Whether a window covers an instant: evenings are Mon to Fri 17:30 to 06:00, weekends the user
 * days Saturday and Sunday.
 */
export function inWindow(w: HoldWindow, at: Date): boolean {
  return WINDOWS[w].covers(at);
}

/** When the stretch of a window that covers `at` ends. Only asked while `inWindow(w, at)`. */
export function windowEnd(w: HoldWindow, at: Date): Date {
  return WINDOWS[w].end(at);
}

export interface OrderWindow {
  window: HoldWindow;
  holds: boolean;
  /** The id of the picture line that names it. */
  from: string;
}

/** A lesson's lift for a care or a person, never an item. `boost` is already doubled. */
export interface OrderBoost {
  care?: string;
  who?: string;
  boost: number;
}

/** What the picture of the person gives the order. */
export interface OrderInputs {
  windows: OrderWindow[];
  boosts: OrderBoost[];
  cares: OrderCare[];
}

/** A calendar event the order checks a timed plan against. */
export interface OrderEvent {
  at: string;
  minutes: number | null;
  title: string;
}
