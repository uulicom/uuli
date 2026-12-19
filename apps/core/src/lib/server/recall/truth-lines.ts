// Recall's lines from the truth layer (docs/decisions/2026-12-07_one-truth-layer.md): what the user
// told Uuli, what Uuli holds of its own, the reveal's headline, list items and calendar occurrences,
// each as it stands now, with its claim, item or event id in its cite, so `[fixes n]` and the chat
// checks can name it. A claim the user replaced never comes: only standing and open ones are read.
// The caller's gate judges every line after this (`gate.sift` in `recall`).
import {
  DAY_MS,
  clock,
  dayOf,
  daysBetween,
  monthWords,
  type Claim,
  type Day,
  type Holder,
  type ItemAnswer,
  type ItemSection
} from '@uuli/contract';
import { memory } from '@uuli/memory';
import { ago } from '../cares/rhythm.ts';
import { whenSaid } from '../chat/when-said.ts';
import { maySayNode } from '../gate/calendar.ts';
import type { Gate } from '../gate/index.ts';
import { LEARNED_BY } from '../learned.ts';
import { markGuess } from '../picture/guess.ts';
import { onlyNotRight, toldUuli } from '../truth/bind.ts';
import { HEADLINE } from '../truth/formed.ts';
import { nearestClaims } from '../truth/near.ts';
import {
  ended,
  heldAt,
  heldByYou,
  items,
  occurrences,
  rendering,
  standing,
  type EventNow,
  type ItemNow
} from '../truth/now.ts';
import { sayDue, slotNote, slotNotes } from '../truth/say.ts';
import { SLOT } from '../watch/context.ts';
import type { PassagePart } from '../gate/types.ts';
import { maySend, passageLine } from './passages.ts';
import { cite, toldLine, type Fenced } from './prompt.ts';

/** A recall line as built here; `recall` numbers it and puts it through the gate. */
export interface TruthLine {
  text: string;
  /** The line with stored words, for the gate, when the text differs. */
  whole?: string;
  cite: string;
  mine?: true;
  vector?: number[] | null;
  at?: string;
  label?: string;
  theirs?: Fenced[];
  /**
   * The claims, items, events and passages the line states, as refs a chat keeps (`claim:`,
   * `item:`, `event:`, `passage:`).
   */
  refs?: string[];
  /** A passage read again for the working set: the gate fences others' words in it. */
  passage?: PassagePart;
  /** One of Uuli's claims, in its own words: a headline that only repeats it is not sent. */
  statement?: string;
  /** What leaves in its place when the rules hold it: the line with a stand-in (`gate.standIn`). */
  heldAs?: string;
}

/** The claim source a chat's learned lines are written as. */
export const LEARNED_SOURCE = LEARNED_BY;

/** How many told lines nearest the question go before the rest. */
const NEAREST_TOLD = 5;

export { toldUuli };

/**
 * When a told line was said: within the week the day and time ("today, 7:15 PM", "Mon 30 Nov,
 * 9 AM"), so two lines of one day, or a line and a message, read in the order they were said and
 * the newest word wins; before that, how long ago.
 */
export function toldWhen(said: Date, now: Date): string {
  return now.getTime() - said.getTime() < 7 * DAY_MS ? whenSaid(said, now) : ago(said, now);
}

/**
 * A told claim as a line: the user's own words, or a learned line marked a guess. Null for a line
 * that only says another was not right: nothing about a rejected line is sent.
 */
export function toldText(
  c: Claim,
  now: Date,
  /** Who hears it. Every exit hears the same since owner decision 7; kept for the callers. */
  _hears: 'inside' | 'connected' = 'inside',
  /** Say how long ago they said it: a chat's prompt does, who_am_i does not. */
  aged = true
): { text: string; mine: boolean } | null {
  const when = aged ? ` (${toldWhen(new Date(c.saidAt), now)})` : '';
  // A saved reply already names its author. It is neither a quotation of the
  // person nor a guess about them, and still needs the ordinary outbound checks.
  if (c.source === LEARNED_SOURCE && c.wordsBy === 'uuli') return { text: c.text, mine: false };
  // A line a chat learned that the user made their own: their words, with no age, as before.
  if (c.source === 'you' && c.receipts.some((r) => r.detail === 'learned'))
    return { text: `They told Uuli: ${c.words?.trim() || c.text}`, mine: true };
  // "That's wrong" with no words: nothing about the line they rejected goes to any AI (owner
  // decision 7, round 2c). Its own claim is gone; this one only says it was not right.
  if (onlyNotRight(c)) return null;
  if (c.source === 'you') {
    const words = c.words?.trim() || c.text;
    const unsettled =
      c.force === 'tentative' && !c.origin
        ? ', not settled, as a line Uuli has says otherwise'
        : '';
    const quote = `They told Uuli${when}${unsettled}: ${words}`;
    // A note can explain what "it" meant in the original conversation. Its interpretation is
    // Uuli's wording, so the combined line gets the ordinary outbound checks.
    return c.handle?.startsWith('you:') && c.text !== words
      ? { text: `${quote} (Uuli's note: ${c.text})`, mine: false }
      : { text: quote, mine: true };
  }
  // A line a chat learned goes as Uuli's statement, marked a guess: no word of it is compared
  // with the user's quote, so no one else's view rides out on their words.
  return {
    text: toldLine(markGuess({ text: c.text, standing: 'heard' })),
    mine: false
  };
}

/**
 * What the user told Uuli, as it stands: their own claims (told lines, corrections, fixes, what
 * their AI saved) and the lines chats learned, theirs first. Within each, the few nearest the
 * question, then the rest nearest first. Prose only: a slot claim shows on its item or event.
 */
export async function toldLines(
  qvec: number[] | null,
  now: Date,
  hears: 'inside' | 'connected' = 'inside',
  /** Say how long ago each was said: a chat's prompt does, the reveal's and the Mirror's do not. */
  aged = true,
  signal?: AbortSignal
): Promise<TruthLine[]> {
  // Only what holds today: a line told "from 1 January" waits for its day, and the line it
  // replaced is kept for the days before (`truth/holds.ts`).
  const told = heldAt(
    await standing({ sources: ['you', LEARNED_SOURCE], slots: [null] }),
    now
  ).filter(toldUuli);
  const near = await nearestClaims(told, qvec, signal);
  const first = new Set(near.slice(0, NEAREST_TOLD).map((n) => n.claim.id));
  // What the user told Uuli themselves goes before what a chat learned, even a learned line they
  // made their own with "That's me".
  const theirs = (c: Claim) =>
    c.source === 'you' && !c.receipts.some((r) => r.detail === 'learned');
  const rank = (c: Claim) => (theirs(c) ? 0 : 2) + (first.has(c.id) ? 0 : 1);
  const ordered = near
    .map((n, i) => ({ ...n, i }))
    .sort((a, b) => rank(a.claim) - rank(b.claim) || a.i - b.i);
  return ordered.flatMap(({ claim, vector }) => {
    const said = toldText(claim, now, hears, aged);
    if (!said) return [];
    const { text, mine } = said;
    return {
      text,
      cite: cite('told', claim.id),
      vector,
      refs: [`claim:${claim.id}`, ...claim.about.filter((a) => /^(item|event):/.test(a))],
      ...(mine ? { mine: true as const } : {})
    };
  });
}

/** At most this many of Uuli's own claims nearest the question. */
const UULI_LINES = 8;

/** The months a claim held over, as a line ends with it: "(since March, until July)". */
function spanOf(c: Claim, now: Date): string {
  if (!c.validFrom && !c.validTo) return c.status === 'ended' ? ' (no longer true)' : '';
  const month = (iso: string) => monthWords(new Date(iso));
  const from = c.validFrom ? `since ${month(c.validFrom)}` : '';
  const to = c.validTo && Date.parse(c.validTo) <= now.getTime() ? `until ${month(c.validTo)}` : '';
  const said = [from, to].filter(Boolean).join(', ');
  return said ? ` (${said}${c.status === 'ended' && !to ? ', no longer true' : ''})` : '';
}

/** Whether a claim's span meets a window. A missing end is open. */
const meets = (c: Claim, w: { from?: string; to?: string }): boolean =>
  (!w.to || !c.validFrom || c.validFrom <= w.to) && (!w.from || !c.validTo || c.validTo >= w.from);

/**
 * Uuli's own claims (the reveal's observations, the Mirror's insights, topics) that stand: those
 * about what the question names first, then the nearest the question, those whose span meets the
 * window first. With `held`, a question about a time or a change, what stopped being true comes
 * too. Not the headline's sentences (`headlineLine`), and not a topic the rules hide now.
 */
export async function uuliLines(
  qvec: number[] | null,
  about: readonly string[],
  hiddenTopics: ReadonlySet<string>,
  opts: {
    now: Date;
    w?: { from?: string; to?: string };
    held?: boolean;
    search?: boolean;
    signal?: AbortSignal;
  }
): Promise<TruthLine[]> {
  const q = { sources: ['uuli.reveal', 'uuli.mirror', 'uuli.topics'], slots: [null] };
  // A line whose window is not today (one a telling replaced from a day on) comes only with
  // what stopped being true, for a question about a time or a change.
  const all = [
    ...(opts.held ? await standing(q) : heldAt(await standing(q), opts.now)),
    ...(opts.held ? await ended(q) : [])
  ].filter((c) => !c.handle?.startsWith('headline:') && !hiddenTopics.has(c.subject));
  const aboutThem = about.length ? all.filter((c) => c.about.some((id) => about.includes(id))) : [];
  // With no question nothing is near, so none comes that way (else every claim would go).
  const nearest = qvec ? (await nearestClaims(all, qvec, opts.signal)).slice(0, UULI_LINES) : [];
  const near = nearest.map((n) => n.claim);
  const vectors = new Map(nearest.map((n) => [n.claim.id, n.vector]));
  // What the user said still holds is theirs now, said with no guess mark.
  const yours = await heldByYou([...aboutThem, ...near].map((c) => c.id));
  const w = opts.w;
  const ordered = w
    ? [...near.filter((c) => meets(c, w)), ...near.filter((c) => !meets(c, w))]
    : near;
  const seen = new Set<string>();
  return [...aboutThem, ...ordered].flatMap((c) => {
    if (seen.has(c.id)) return [];
    seen.add(c.id);
    const open = c.status === 'contested' ? ' (someone said otherwise: ask which stands)' : '';
    return [
      {
        text: markGuess({
          text: `${c.text}${spanOf(c, opts.now)}${open}`,
          standing: yours.has(c.id) ? 'confirmed' : 'sure'
        }),
        cite: cite('claim', c.id),
        ...(opts.search ? { vector: vectors.get(c.id) } : {}),
        refs: [`claim:${c.id}`],
        statement: c.text
      }
    ];
  });
}

/**
 * The latest reveal's headline, only its sentences whose claims all stand, marked as Uuli's guess.
 * None after a Forget made after it was built.
 */
export async function headlineLine(): Promise<TruthLine[]> {
  const r = await rendering(HEADLINE);
  if (!r?.shown.length) return [];
  const forgottenAt = await (await memory()).getSetting<string>('forgotten-at');
  if (forgottenAt && new Date(forgottenAt) > new Date(r.builtAt)) return [];
  const rests = [...new Set(r.parts.filter((p) => p.stands).flatMap((p) => p.rests_on))];
  return [
    {
      text: markGuess({ text: r.shown.join(' '), standing: 'sure' }),
      cite: cite('reveal'),
      refs: rests.map((id) => `claim:${id}`)
    }
  ];
}

/** What an occurrence adds to its line: not going, cancelled, a told time beside the calendar's, an open slot. */
export function eventNotes(e: EventNow, now: Date): string {
  const notes: string[] = [];
  if (!e.on && !e.slots['event.on']?.contested) notes.push('it is cancelled');
  if (e.going === false && !e.slots['event.attending']?.contested)
    notes.push('you told Uuli you are not going');
  for (const slot of ['event.start', 'event.place', 'event.on', 'event.attending'] as const) {
    const s = e.slots[slot];
    if (!s) continue;
    const note = slotNote(s, now);
    if (note) notes.push(note);
  }
  return notes.length ? ` (${notes.join('. ')})` : '';
}

/** An occurrence's day and time, as a prompt says it: "Thu 10 Dec, 10:20 AM", or the day all day. */
export const eventWhen = (e: EventNow, now: Date): string =>
  e.allDay && e.day ? `${sayDue({ day: e.day }, now)}, all day` : sayDue({ at: e.at }, now);

/** Whether an occurrence may leave by this exit as a line, as `maySayNode` judges a calendar node. */
export const maySayEvent = (e: EventNow, gate: Gate): boolean =>
  maySayNode({ source: 'calendar', kind: 'upcoming', facts: { invited: e.invited } }, gate);

/** An event title someone else wrote, for the gate to fence; null for the user's own. */
export function invitedOf(e: EventNow, title: string, gate: Gate): Fenced | null {
  if (!e.invited) return null;
  return { who: null, words: title, quoted: false, ...(gate.calendar ? { invite: true } : {}) };
}

/**
 * Where a timed event that runs past midnight ends: " until 7 AM the next day", or " until 7 AM on
 * 2026-12-11" further on. Nothing for one that ends the day it starts.
 */
export function untilNextDay(e: Pick<EventNow, 'at' | 'end' | 'allDay'>): string {
  if (e.allDay || !e.end) return '';
  const start = dayOf(new Date(e.at));
  const end = new Date(e.end);
  // Ending at midnight is ending that day.
  const last = dayOf(new Date(end.getTime() - 1));
  if (last <= start) return '';
  const next = daysBetween(start, last) === 1;
  return ` until ${clock(end)}${next ? ' the next day' : ` on ${last}`}`;
}

/** The occurrence each Memory node shows, as it stands, for a hit or a walk that names one. */
export async function eventsOfNodes(nodes: string[], now: Date): Promise<Map<string, EventNow>> {
  const found = await occurrences({ nodes }, { now });
  return new Map(found.flatMap((e) => (e.node ? [[e.node, e] as const] : [])));
}

/** A list row's values as they stand: status, due and who does it, with what is open or beside. */
export interface SettledItem {
  status: ItemNow['status'];
  due: ItemNow['due'];
  /** The user does it: they took it on, or it is their promise. */
  yours: boolean | null;
  /** The note a line ends with: an open slot with both sides, or a told value beside the list's. */
  notes: string;
}

/** Each list item as it stands, by id, for lines built from list rows. */
export async function settledItems(ids: string[], now: Date): Promise<Map<string, SettledItem>> {
  if (!ids.length) return new Map();
  const found = await items({ ids }, { now });
  return new Map(
    found.map((i) => [
      i.id,
      {
        status: i.status,
        due: i.due,
        yours: i.owner === null ? null : i.owner === 'you',
        notes: slotNotes(
          Object.fromEntries(Object.entries(i.slots).filter(([slot]) => slot !== 'item.summary')),
          now
        )
      }
    ])
  );
}

/** A due as a list row keeps it: a time, or a day. */
export function dueColumns(due: ItemNow['due']): { due: string | null; due_day: Day | null } {
  if (!due) return { due: null, due_day: null };
  return 'day' in due ? { due: null, due_day: due.day } : { due: due.at, due_day: null };
}

/**
 * How a line opens for a list item, by where the one reader puts it (`sectionOf`), so every line
 * about it says the same: an ask not yet a yes is "Asked of them" (with a maybe or a no said), one
 * the user is on "They said they would", someone else holding it "Waiting on ...", a plan "Plan".
 */
export function sectionLead(
  i: {
    section: ItemSection;
    kind: string;
    answer: ItemAnswer;
    holder: Holder;
    who: string | null;
  },
  name: (who: string) => string
): string {
  const who = i.who ? name(i.who) : null;
  switch (i.section) {
    case 'Waiting on you': {
      const what = i.kind === 'support' ? 'Problem reported' : 'Asked of them';
      const said =
        i.answer === 'maybe'
          ? ', they said maybe'
          : i.answer === 'no'
            ? ', they said no and still owe an answer'
            : '';
      return `${what}${who ? `, from ${who}` : ''}${said}`;
    }
    case "You're on it":
      if (i.kind === 'remember') return 'They asked Uuli to remember';
      if (i.kind === 'promise') return `They said they would${who ? `, to ${who}` : ''}`;
      return `They said they would${who ? ` (${who} asked)` : ''}`;
    case 'Waiting on them': {
      const on = i.holder === 'them' || i.holder === 'you' ? 'them' : name(i.holder);
      return `Waiting on ${on}${who && on !== who ? ` (${who} asked)` : ''}`;
    }
    case 'Dates ahead':
      return `Plan${who ? `, with ${who}` : ''}`;
    case 'Done':
      return 'Done';
  }
}

/** A list item as a line: where it sits, its title (another's fenced), due and how it stands. */
export function itemLine(i: ItemNow, gate: Gate, withText: boolean, now: Date): TruthLine {
  const own = i.titleBy === 'you';
  const fenced = !own && withText;
  const due = i.due ? `, ${sayDue(i.due, now)}` : '';
  const state = i.status === 'open' || i.section === 'Done' ? '' : `, ${i.status}`;
  const notes = slotNotes(
    Object.fromEntries(Object.entries(i.slots).filter(([slot]) => slot !== 'item.summary')),
    now
  );
  const line = (name: (w: string) => string, what: string) =>
    `${sectionLead({ ...i, kind: i.itemKind }, name)}${what}${due}${state}${notes} (their list)`;
  return {
    text: line(gate.name, own ? `: ${i.title}` : fenced ? `: ${SLOT}` : ''),
    whole: line((w) => w, own || fenced ? `: ${i.title}` : ''),
    cite: cite('list', i.id),
    refs: [i.ref],
    ...(fenced ? { theirs: [{ who: i.who, words: i.title, quoted: false }] } : {}),
    ...(own ? { mine: true as const } : {})
  };
}

/** An occurrence as a line wherever it falls: its day and time and how it stands. */
export function eventLine(e: EventNow, gate: Gate, now: Date): TruthLine {
  const title = e.title ?? 'An event';
  const theirs = invitedOf(e, title, gate);
  const line = (t: string) =>
    `Calendar, ${eventWhen(e, now)}${untilNextDay(e)}: ${t}${eventNotes(e, now)}`;
  return {
    text: line(theirs ? SLOT : title),
    whole: line(title),
    cite: cite('calendar', e.ref),
    at: e.at,
    refs: [e.ref],
    ...(theirs ? { theirs: [theirs] } : { label: title })
  };
}

/**
 * The working set (Design A 4.6): what the chat's last answer cited, read again as it stands now,
 * so a follow-up has the lines the answer before rested on. A claim that no longer stands is not
 * read; the claim that replaced it is among the told lines.
 */
export async function workingLines(
  refs: readonly string[],
  gate: Gate,
  withText: boolean,
  now: Date
): Promise<TruthLine[]> {
  const ids = (kind: string) => [
    ...new Set(refs.filter((r) => r.startsWith(`${kind}:`)).map((r) => r.slice(kind.length + 1)))
  ];
  const claimIds = ids('claim');
  const mem = await memory();
  const [claims, its, evs, said] = await Promise.all([
    claimIds.length ? standing({ ids: claimIds }).then((c) => heldAt(c, now)) : [],
    items({ ids: ids('item') }, { now }),
    occurrences({ ids: ids('event') }, { now }),
    // The messages and documents the last answer rested on, word for word, as this exit allows.
    Promise.all(ids('passage').map((id) => mem.passage(id))).then((rows) =>
      rows.flatMap((p) =>
        p && maySend(p, gate, withText && gate.passages) ? [passageLine(p)] : []
      )
    )
  ]);
  return [
    ...claims
      .filter((c) => c.slot === null && !c.handle?.startsWith('headline:'))
      .flatMap((c): TruthLine[] => {
        if (c.source === 'you' || c.source === LEARNED_SOURCE) {
          // A line that only says another was not right goes nowhere (`toldText`).
          const said = toldText(c, now);
          if (!said) return [];
          return [
            {
              text: said.text,
              cite: cite('told', c.id),
              refs: [`claim:${c.id}`],
              ...(said.mine ? { mine: true as const } : {})
            }
          ];
        }
        return [
          {
            text: markGuess({ text: c.text, standing: 'sure' }),
            cite: cite('claim', c.id),
            refs: [`claim:${c.id}`]
          }
        ];
      }),
    ...its.map((i) => itemLine(i, gate, withText, now)),
    ...evs.filter((e) => maySayEvent(e, gate)).map((e) => eventLine(e, gate, now)),
    ...said.map(({ handles: _h, ...l }) => l)
  ];
}
