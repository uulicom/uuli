// What Home says and offers around its ask box, and what Your list's header counts. Plain
// TypeScript with no server import and no rune, so a node test drives it.
import { replyFits } from '#lib/ready/lines.ts';
import type { KeeperView } from './types.ts';

const things = (n: number) => `${n} ${n === 1 ? 'thing' : 'things'}`;

/** Home's answer line when Now is empty and Uuli found items from before it started. */
export const catchupLine = (n: number): string =>
  `Uuli found ${things(n)} from before it started. ${n === 1 ? 'It' : 'They'} may still be open.`;

/** What Your list's header counts. */
export interface ListCounts {
  waiting: number;
  catchup: number;
  /** You're on it, as the one reader places it (`sectionOf`). */
  onIt: number;
  overdue: number;
  dueToday: number;
  dates: number;
  /** Items Uuli is not sure are the user's. */
  unsure?: number;
}

/**
 * Your list's header: "2 waiting on you. 4 from before Uuli started. 3 dates ahead." It says
 * "Nothing waiting on you" only when no item from before Uuli started sits above it either.
 */
export function listLede(c: ListCounts): string {
  const parts = [
    c.waiting ? `${c.waiting} waiting on you` : c.catchup ? '' : 'Nothing waiting on you',
    c.catchup ? `${c.catchup} from before Uuli started` : '',
    c.onIt
      ? `${c.onIt} you're on${c.overdue ? `, ${c.overdue} overdue` : c.dueToday ? `, ${c.dueToday} due today` : ''}`
      : '',
    c.dates ? `${c.dates} date${c.dates === 1 ? '' : 's'} ahead` : '',
    // What Uuli is not sure is theirs: said apart, so "nothing waiting" never hides a real ask.
    c.unsure ? `${c.unsure} to check` : ''
  ].filter(Boolean);
  return `${parts.join('. ')}.`;
}

/** The part of an item an example ask reads: who it is for, what kind it is and its words. */
export type BoxItem = Pick<KeeperView, 'id' | 'kind' | 'who' | 'title'>;

/** A first name fit to put in an example: letters only, never a number or a handle. */
const NAME = /^\p{L}[\p{L}'’-]*$/u;
const firstName = (who: string | null | undefined): string | null => {
  const first = who?.trim().split(/\s+/)[0] ?? '';
  return NAME.test(first) ? first : null;
};

/** One example under Home's ask box. With `item`, pressing it writes a reply on that item. */
export interface ExampleAsk {
  text: string;
  item?: string;
}

/** The examples Home offers with nothing on the list to go by. */
const GENERAL = [
  'What was I working on yesterday?',
  'What have I been busy with lately?',
  'What do you know about me?'
];

// These suggestions start a chat immediately. Each must be answerable from
// just the question if the selected profile can’t read personal context.
const STARTERS = [
  'Help me plan a focused morning',
  'How can I organize my files?',
  'What makes a good project brief?'
];

/**
 * Up to three example asks under Home's box, made from the person's own items in Home's order:
 * their week when anything is open, a reply to the first person who is owed one, then their
 * recent work. A reply is offered only where one fits (`replyFits`): a call or a booking gets its
 * plan from its own Get it ready instead. `replyable` is `canReady`, passed in so this file stays
 * free of runes.
 */
export function exampleAsks<K extends BoxItem>(
  items: K[],
  replyable: (k: K) => boolean,
  most = 3,
  context: 'all' | 'tasks' | 'question' = 'all'
): ExampleAsk[] {
  if (context === 'question') return STARTERS.slice(0, most).map((text) => ({ text }));
  const open = items.filter((k) => k.kind !== 'scam');
  const out: ExampleAsk[] = [];
  if (open.length) out.push({ text: 'What do I need to do this week?' });
  const owed = open.find((k) => replyable(k) && replyFits(k) && firstName(k.who));
  if (owed) out.push({ text: `Draft a reply to ${firstName(owed.who)}`, item: owed.id });
  for (const text of context === 'all' ? GENERAL : STARTERS)
    if (out.length < most) out.push({ text });
  return out.slice(0, most);
}
