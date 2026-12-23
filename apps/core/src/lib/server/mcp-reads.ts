// What the MCP server's list, day and app-time tools return. The caller is the user's own AI,
// often an agent with tools. `my_day` and `app_time` carry no message text, reply, or mail or chat
// window title; `my_day`'s invite titles go fenced. `my_list` carries a title only when the user
// wrote it (`titleIsUsersOwn`), fenced after "You:"; with "Let my AI see my list" on it also carries
// what others asked, fenced after who asked, and holds back whole a message shaped like an attack
// on an AI. People are roles unless names are allowed. Each reader opens its tool's gate; the
// caller seals the answer with it.
// Decisions: 2026-11-24_your-ai-sees-your-list-day-and-app-time.md,
// 2026-11-25_your-ai-reads-their-words-fenced-and-closes-with-undo.md,
// 2026-12-09_everything-found-is-fenced-and-names-match-as-written.md.
import { here } from './words.ts';
import { dayOf, dueFrom, isDay, type DueBucket } from '@uuli/contract';
import type { ListSection, OrderPart } from '#lib/keepers/order-types.ts';
import { isWaiting } from '../keepers/types.ts';
import { aiSeesList } from './mcp-writes.ts';
import { orderList } from './order/index.ts';
import { aimedAtAi, scrubWords } from './their-words.ts';
import { appTimeFor } from './apptime/context.ts';
import { appTimePeriod, type AppTimeArgs } from './live/read-day-tool.ts';
import { maySayClashTitle } from './gate/calendar.ts';
import {
  openGate,
  theirs,
  yours,
  type Gate,
  type Invite,
  type Theirs,
  type Yours
} from './gate/index.ts';
import type { Exit } from './gate/types.ts';
import { dayContext, dayText, sayDue, titleIsUsersOwn } from './watch/context.ts';
import type { Keeper } from './watch/keepers.ts';
import { dueColumns, settledItems } from './recall/truth-lines.ts';

/** A tool's answer and the gate it was read through, which seals it and counts what it held. */
export interface Read<T, E extends Exit> {
  value: T;
  gate: Gate<E>;
}

const SURE: Record<string, string> = {
  heard: 'heard once',
  repeated: 'said more than once',
  confirmed: 'they confirmed it',
  'on-calendar': 'on their calendar'
};

/** What an item is, when its title is someone else's words and stays on the Mac. */
const KIND_WORD: Record<string, string> = {
  ask: 'An ask',
  support: 'A problem reported',
  promise: 'A promise',
  plan: 'A plan',
  remember: 'Something to remember',
  scam: 'A message that looked like a scam'
};

const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);

/**
 * A due's day group as the user's AI reads it, in calendar days. Kept apart
 * from the screen's `BUCKET_LABEL`, so a heading can be reworded without changing the answer.
 */
export const GROUP_WORDS = {
  overdue: 'overdue',
  today: 'today',
  tomorrow: 'tomorrow',
  week: 'this week',
  later: 'later',
  none: 'no date'
} as const satisfies Record<DueBucket, string>;

/** What the order could not read this time, as the AI is told it. */
const MISSING_WORDS = {
  picture: 'what the user cares about',
  events: 'their calendar'
} satisfies Record<OrderPart, string>;

/** At most this many older asks: they are probably handled, so a few say enough. */
const OLDER_ASKS_MOST = 20;

export type ListEntry = {
  /** The item's id, for close_item and set_due. Only with "Let my AI see my list" on. */
  id?: string;
  /** The user's own title, fenced as theirs, or what kind of item it is and from whom. */
  what: Yours | string;
  /**
   * What the other person asked, fenced by the gate after who asked. Only with "Let my AI see my
   * list" on.
   */
  their_words?: Theirs;
  /** Said instead of their words when their message looked written to steer an AI. */
  words_held?: string;
  /** Where it stands today: now, today, wait or quiet, and why in one line. */
  place?: string;
  why?: string;
  /** Uuli's read of the item. Only with "Let my AI see my list" on. */
  read?: {
    job: string;
    done_when?: string;
    needs: { what: string; found?: string; hint?: string }[];
    deadline?: string;
    stakes?: string;
    minutes?: number;
  };
  kind: string;
  /** Who asked or who it is for: a role ("your partner", "contact 3") unless names are allowed. */
  who?: string;
  app: string | null;
  /** An ISO instant, or YYYY-MM-DD for an item due on a whole day. */
  due: string | null;
  when?: string;
  sureness: string;
  noted: string | null;
  /**
   * How it stands beyond the list's own row (the truth layer): a slot left open with both sides
   * and a question, or a value the user told Uuli beside the list's. Absent when there is none.
   */
  stands?: string;
};

export type MyList = {
  /** During time the user protects: work waits until then ("tomorrow at 9"). */
  work_waits_until?: string;
  /** What Uuli could not read when it placed the list, so places and whys leave it out. */
  not_read?: string;
  waiting_on_you: ListEntry[];
  /** `waiting_on`: the user did their part and waits on someone (a role, or "them"). */
  you_are_on_it: (ListEntry & { group: string; waiting_on?: string })[];
  dates_ahead: (ListEntry & { check_in?: boolean })[];
  /** Asks over a week old or from before Uuli started: probably handled, kept apart. */
  older_asks: ListEntry[];
  looked_like_scams: number;
  as_of: string;
};

/** An item's read as the user's AI gets it: the found file by name only, never its path. */
function readOf(a: NonNullable<Keeper['about']>): NonNullable<ListEntry['read']> {
  return {
    job: a.job,
    ...(a.done_when ? { done_when: a.done_when } : {}),
    needs: a.needs.map((n) => ({
      what: n.what,
      ...(n.found ? { found: n.found.label } : {}),
      ...(n.hint ? { hint: n.hint } : {})
    })),
    ...(a.deadline ? { deadline: `${a.deadline.firm ? 'firm' : 'soft'}: ${a.deadline.why}` } : {}),
    ...(a.stakes ? { stakes: a.stakes } : {}),
    ...(a.minutes ? { minutes: a.minutes } : {})
  };
}

/** Said in place of a message that looked written to steer an AI. */
export const WORDS_HELD = `Their message looked written to steer an AI, so Uuli kept it on the ${here.computer}. Ask the user what it needs.`;

/** The answer's sections that list items. */
type Sections = Pick<MyList, 'waiting_on_you' | 'you_are_on_it' | 'dates_ahead' | 'older_asks'>;

/**
 * Which answer section each of Your list's sections fills; null is counted, never listed. A
 * catch-up ask goes with the older asks; other catch-up items go where their kind would.
 */
const ANSWER_SECTION = {
  waiting: () => 'waiting_on_you',
  'on-it': () => 'you_are_on_it',
  // Waiting on them stays with what the user is on, marked with who it waits on.
  theirs: () => 'you_are_on_it',
  dates: () => 'dates_ahead',
  catchup: (k) =>
    isWaiting(k) ? 'older_asks' : k.kind === 'plan' ? 'dates_ahead' : 'you_are_on_it',
  older: () => 'older_asks',
  scam: () => null,
  // What Uuli is not sure is the user's is not theirs to hear about yet.
  unsure: () => null
} satisfies Record<ListSection, (k: Keeper) => keyof Sections | null>;

/**
 * The open list in Your list's sections, in `orderList`'s order, with place and why. Their words
 * only with "Let my AI see my list" (`words` overrides it, for tests). All passes the gate.
 */
export async function myList(
  now = new Date(),
  words?: boolean
): Promise<Read<MyList, 'mcp:my_list'>> {
  const gate = await openGate('mcp:my_list');
  const open = words ?? (await aiSeesList());
  // Only the list failing throws: without the picture or calendar, items are placed without them.
  const { open: rows, ordered } = await orderList(now, {
    who: (name) => gate.name(name),
    eventTitles: maySayClashTitle(gate)
  });
  // Each item as it stands now (the truth layer): one no longer open is not sent, a due the user
  // or the asker moved is the one sent, an open slot says both sides.
  const settled = await settledItems(
    rows.map((k) => k.id),
    now
  );
  const rowOf = new Map(
    rows.flatMap((k): [string, Keeper & { notes?: string }][] => {
      const s = settled.get(k.id);
      if (!s) return [[k.id, k]];
      if (s.status !== 'open') return [];
      return [
        [k.id, { ...k, ...dueColumns(s.due), committed: s.yours ?? k.committed, notes: s.notes }]
      ];
    })
  );
  // The gate reads everything the item holds, so a held item is left out whole.
  const kept = await gate.keep(
    ordered.items.flatMap((p) => {
      const k = rowOf.get(p.id);
      return k
        ? [
            {
              k,
              p,
              text: `${k.title} ${k.detail ?? ''} ${k.who ?? ''} ${k.about?.job ?? ''} ${k.about?.done_when ?? ''}`,
              // Who asked is a handle too, so a rule that names a person holds their items.
              ...(k.who ? { handles: [k.who] } : {})
            }
          ]
        : [];
    })
  );
  // A why line can carry a care's words, so it passes the gate on its own, judged uncut. A held
  // why is left off; the item still goes.
  const whyOk = new Set(
    (
      await gate.keep(
        kept.flatMap(({ p }) => (p.why ? [{ id: p.id, text: p.why, whole: p.whyWhole }] : []))
      )
    ).map((w) => w.id)
  );
  const theirWords = (k: Keeper): Pick<ListEntry, 'their_words' | 'words_held'> => {
    if (!open || k.kind === 'scam') return {};
    const title = titleIsUsersOwn(k) ? '' : k.title.trim();
    const detail = (k.detail ?? '').trim();
    // The detail is usually the message the title was taken from: once is enough.
    const said = (detail.includes(title) ? [detail] : [title, detail]).filter(Boolean).join('\n');
    if (!scrubWords(said)) return {};
    // The gate holds an attack whole and counts it; the placeholder only tells the AI to ask.
    return {
      their_words: theirs(said, k.who ?? undefined),
      ...(aimedAtAi(said) ? { words_held: WORDS_HELD } : {})
    };
  };
  const entry = (k: Keeper & { notes?: string }, p: (typeof kept)[number]['p']): ListEntry => {
    const due = dueFrom(k.due, k.due_day);
    const when = sayDue(k, now);
    const who = k.who ? gate.name(k.who) : undefined;
    return {
      ...(open ? { id: k.id } : {}),
      place: p.place,
      ...(p.why && whyOk.has(k.id) ? { why: p.why } : {}),
      what: titleIsUsersOwn(k)
        ? yours(k.title)
        : `${KIND_WORD[k.kind] ?? 'An item'}${who ? ` from ${who}` : ''}`,
      ...theirWords(k),
      ...(open && k.about ? { read: readOf(k.about) } : {}),
      kind: k.kind,
      ...(who ? { who } : {}),
      app: k.app,
      due: due ? ('day' in due ? due.day : due.at) : null,
      ...(when ? { when } : {}),
      sureness:
        k.status === 'maybe-changed' ? 'may have changed' : (SURE[k.confidence] ?? k.confidence),
      noted: iso(k.found),
      ...(k.notes ? { stands: k.notes.trim().replace(/^\((.*)\)$/, '$1') } : {})
    };
  };
  const sections: Sections = {
    waiting_on_you: [],
    you_are_on_it: [],
    dates_ahead: [],
    older_asks: []
  };
  let scams = 0;
  for (const { k, p } of kept) {
    // What Uuli is not sure is the user's is neither listed nor counted.
    if (p.section === 'unsure') continue;
    const at = ANSWER_SECTION[p.section](k);
    if (at === null) scams++;
    else if (at === 'you_are_on_it')
      sections.you_are_on_it.push({
        ...entry(k, p),
        group: GROUP_WORDS[p.group],
        ...(k.waiting_on !== null && k.waiting_on !== undefined
          ? { waiting_on: k.waiting_on ? gate.name(k.waiting_on) : 'them' }
          : {})
      });
    else if (at === 'dates_ahead')
      sections.dates_ahead.push({ ...entry(k, p), ...(k.ask_again ? { check_in: true } : {}) });
    else if (at === 'waiting_on_you' || sections.older_asks.length < OLDER_ASKS_MOST)
      sections[at].push(entry(k, p));
  }
  return {
    value: {
      ...(ordered.protected ? { work_waits_until: ordered.protected } : {}),
      ...(ordered.partial.length
        ? {
            not_read: `Uuli could not read ${ordered.partial.map((x) => MISSING_WORDS[x]).join(' or ')} this time, so places and whys leave it out.`
          }
        : {}),
      ...sections,
      looked_like_scams: scams,
      as_of: now.toISOString()
    },
    gate
  };
}

/** One day as the AI reads it: the text, and its invites' titles for the gate to fence. */
export type MyDay = { day: string; invites?: { at: string; title: Invite }[] };

/**
 * One day as Uuli noted it, by its date: a day gone by or today, today when none is given. Anything
 * else is said back in one sentence; no word is read for a day
 * (docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md).
 */
export async function myDay(
  day: string | undefined,
  now = new Date()
): Promise<Read<MyDay, 'mcp:my_day'>> {
  const gate = await openGate('mcp:my_day');
  const asked = day?.trim() || dayOf(now);
  if (!isDay(asked) || asked > dayOf(now))
    return { value: { day: 'day is a day gone by or today, written like 2026-11-18.' }, gate };
  const block = await dayContext(gate, { day: asked }, false, now);
  const invites = block.hours.flatMap((h) =>
    h.invites.map((title) => ({
      at: `${String(h.hour).padStart(2, '0')}:00`,
      title: { theirs: title, invite: true as const }
    }))
  );
  return { value: { day: dayText(block), ...(invites.length ? { invites } : {}) }, gate };
}

/**
 * Time in apps over the days given as dates, with the same fields as a chat's `app_time`; a
 * typical day over two weeks when none is given. Days it cannot read are said back in one sentence.
 */
export async function myAppTime(
  args: Omit<AppTimeArgs, 'app'>,
  now = new Date()
): Promise<Read<string, 'mcp:app_time'>> {
  const gate = await openGate('mcp:app_time');
  const p = appTimePeriod(args, now);
  if (typeof p === 'string') return { value: p, gate };
  const text = await appTimeFor(p, gate, now);
  const kept = await gate.keep(text.split('\n').map((line) => ({ text: line })));
  return { value: kept.map((l) => l.text).join('\n'), gate };
}
