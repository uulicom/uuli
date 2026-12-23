// The person model: who_am_i's short summary of the user for their connected AI (recall without a
// question never reaches app time or topic examples). Every line passes the caller's gate; a few
// floor lines go first, then one scored pool fills the room. Built on every call, no cache, so the
// rules in force apply. What matters shows the same lines from the same read. It lives outside
// picture/ because the picture never imports the gate.
import { dateWords, DAY_MS, dayOf } from '@uuli/contract';
import { memory, type Memory, type NodeRow } from '@uuli/memory';
import { shorten } from '@uuli/topics';
import { appTotals, dur, type AppTotal } from './apptime/context.ts';
import { lastWeek } from './apptime/period.ts';
import { HELD_LINE, type Gate, type Invite, type Value } from './gate/index.ts';
import { LEARNED_BY } from './learned.ts';
import type { OutboundLine } from './gate/types.ts';
import { linesFor } from './picture/effects.ts';
import { markGuess } from './picture/guess.ts';
import { readPicture } from './picture/index.ts';
import type { Heard } from './picture/types.ts';
import { orderList } from './order/index.ts';
import { AHEAD_DAYS } from './processors/calendar-ahead.ts';
import { nameSpeaker, sphereLines } from './people.ts';
import { headlineRepeats, replacedNodes, storedVectors } from './recall/index.ts';
import { toldText, toldUuli } from './recall/truth-lines.ts';
import { NOT_RIGHT } from './truth/bind.ts';
import { HEADLINE } from './truth/formed.ts';
import { events, heldByYou, rendering, standing, type EventNow } from './truth/now.ts';

import { HEADINGS, omittedLines, type Omitted, type Section } from './recall/prompt.ts';
import { fence, scrubWords, wordsRule, wordsTag } from './their-words.ts';
import { KIND, sayDue, titleIsUsersOwn } from './watch/context.ts';
import type { Keeper } from './watch/keepers.ts';

/** The whole who_am_i answer as the AI reads it. */
export const MODEL_CHARS = 4_000;

/**
 * Room the user's own parts take first: what they told or confirmed to Uuli, what they said
 * matters, and their list. Uuli's claims and topics fill the rest, so they never crowd these out.
 */
export const OWN_CHARS = 1_800;
const OWN: ReadonlySet<ModelPart> = new Set(['told', 'cares', 'list']);

/** The parts, in the order they are said. */
export const MODEL_PARTS = [
  'told',
  'cares',
  'believes',
  'apps',
  'list',
  'topics',
  'people',
  'calendar'
] as const satisfies readonly Section[];
export type ModelPart = (typeof MODEL_PARTS)[number];

/** Parts whose lines read in order: a line never passes the one above it. */
const ORDERED: ReadonlySet<ModelPart> = new Set(['apps', 'list']);

/**
 * Parts whose first line goes before the pool: the first open promise, the top app, the next
 * one-off event. Without this, many light topics outscore them. A repeating event never goes here.
 */
const FLOOR: readonly ModelPart[] = ['list', 'apps', 'calendar'];

/**
 * What That's wrong on a line changes: a claim, by id, a care, or the line's own words (uncut and
 * without a trailing date where it has one, so the line stays out when only its date moves).
 */
export type ModelRef = { claim: string } | { care: string } | { line: string };

/** A line the model may send: its part, and the one score the pool ranks it by. */
export interface ModelLine extends OutboundLine {
  section: ModelPart;
  score: number;
  /** Null for an invite's title: their words are never stored as the user's correction. */
  ref: ModelRef | null;
  /** A calendar title someone else wrote: it leaves only as the gate's invite part, fenced. */
  invite?: true;
  /** A calendar entry that repeats: it never goes before the pool. */
  repeats?: true;
}

/** One packed part: its heading, then the lines taken, each in the order its part built it. */
export type ModelSection = {
  heading: string;
  lines: ModelLine[];
};

/** One part as it leaves: its heading and lines, an invite's title as the gate's invite part. */
export type AboutPart = {
  heading: string;
  lines: (string | Invite)[];
};

/** One calendar entry: the coming week's events and the ones that repeat. */
export interface CalendarEntry {
  title: string;
  /** When it starts; null for a repeating event, which is said by how often it comes. */
  at: string | null;
  allDay: boolean;
  repeats: boolean;
  /** Someone else may have written the title: true unless the calendar said it is the user's. */
  invited: boolean;
  times: number;
}

/** When a calendar entry is, in the one date style, or how often it comes. */
export function calendarWhen(e: CalendarEntry, now: Date): string {
  if (e.repeats) return `repeats, ${e.times} times`;
  if (!e.at) return 'coming up';
  return dateWords(e.allDay ? dayOf(new Date(e.at)) : e.at, now);
}

/** What the model is built from, read once per call. */
export interface Found {
  /** Told lines as they stand; `sure` false for a learned line, which is Uuli's guess. */
  told: { text: string; sure: boolean; claim: string }[];
  cares: Heard[];
  beliefs: { id: string; text: string; confirmed: boolean; support: number; seen: string }[];
  headline: { text: string; at: string } | null;
  /** Last week's app time, and when that week ended. */
  apps: { totals: AppTotal[]; days: number; coverage: string; ended: Date } | null;
  /** The open list, in the one order every surface shows. */
  open: Keeper[];
  /** Each with its stored vector, so the gate judges the whole topic, never only the cut words. */
  topics: (NodeRow & { vector: number[] | null })[];
  /** The People page's lines, each a role unless the user let names through. */
  roles: string[];
  /** The people they message most. `named`: the exit says who they are, not a numbered stand-in. */
  people: { handle: string; handles: string[]; messages: number; named: boolean }[];
  /** Null while the gate carries no calendar titles. */
  calendar: CalendarEntry[] | null;
  /** What the user said is not true: a line saying one of these is left out, whatever its part. */
  wrong: string[];
}

/** How many of last week's apps the model names, most time first. */
const TOP_APPS = 8;
/** How long a topic's words may be before its date: room for its keywords and a few examples. */
const TOPIC_CHARS = 160;
/** How many of the people they message most are read, as recall reads them. */
const TOP_PEOPLE = 10;
/** How far back a conversation counts toward the people they message most. */
const PEOPLE_DAYS = 90;
/** How far ahead the calendar part looks for events. */
const CALENDAR_DAYS = 7;
/** A line's weight halves every this many days since it was last seen. */
const HALF_LIFE_DAYS = 30;
/** One step between the score's tiers: above any line's support, so a higher tier always wins. */
const TIER = 1_000;

/** What the score reads of one line. */
interface Worth {
  sure: boolean;
  support: number;
  seen: string | Date | null;
  /** The line says only a count ("contact 2: 9 messages"), nothing about who the user is. */
  countOnly?: boolean;
}

/**
 * The one score, in tiers: said or confirmed, then other lines, then count-only lines. Within a
 * tier, log of support, halved every `HALF_LIFE_DAYS` since last seen (a date ahead never fades).
 */
function score(o: Worth, now: Date) {
  const age = o.seen ? Math.max(0, now.getTime() - new Date(o.seen).getTime()) / DAY_MS : 0;
  const tier = o.sure ? 1 : o.countOnly ? -1 : 0;
  return tier * TIER + Math.log2(1 + o.support) * 0.5 ** (age / HALF_LIFE_DAYS);
}

/** Every line the model could send, each part in its order. `name` is the gate's. */
export function modelLines(f: Found, name: (handle: string) => string, now: Date): ModelLine[] {
  const wrong = new Set(f.wrong);
  const line = (
    section: ModelPart,
    text: string,
    o: Worth,
    more: Partial<ModelLine> = {}
  ): ModelLine => ({
    section,
    text,
    score: score(o, now),
    ref: more.invite ? null : { line: more.whole ?? text },
    ...more
  });

  const told = f.told.map((t) =>
    line('told', t.text, { sure: t.sure, support: 1, seen: null }, { ref: { claim: t.claim } })
  );
  const cares = f.cares.map((c) =>
    line(
      'cares',
      c.text,
      {
        sure: c.standing === 'said' || c.standing === 'confirmed',
        support: 1,
        seen: null
      },
      { ref: { care: c.id } }
    )
  );
  // A claim is judged by its own words, before it is marked as Uuli's guess.
  const held = f.beliefs.filter((b) => !wrong.has(b.text));
  const headline =
    f.headline &&
    !headlineRepeats(
      f.headline.text,
      held.map((b) => b.text)
    )
      ? f.headline
      : null;
  const believes = [
    ...held.map((b) =>
      line(
        'believes',
        markGuess({ text: b.text, standing: b.confirmed ? 'confirmed' : 'sure' }),
        { sure: b.confirmed, support: b.support, seen: b.seen },
        { ref: { claim: b.id } }
      )
    ),
    ...(headline
      ? [
          line('believes', markGuess({ text: headline.text, standing: 'sure' }), {
            sure: false,
            support: 1,
            seen: headline.at
          })
        ]
      : [])
  ];
  const days = f.apps?.days ?? 1;
  const week: Worth = { sure: false, support: 1, seen: f.apps?.ended ?? null };
  const apps = f.apps
    ? [
        ...f.apps.totals
          .slice(0, TOP_APPS)
          .map((t) =>
            line('apps', `${t.app}: ${dur(t.ms)} last week, ${dur(t.ms / days)} a day`, week)
          ),
        line('apps', f.apps.coverage, week)
      ]
    : [];
  const own = f.open.filter(titleIsUsersOwn);
  const others = f.open.length - own.length;
  const list = [
    ...own.map((k) => {
      const due = sayDue(k, now);
      return line(
        'list',
        `${KIND[k.kind]}: ${k.title}${due ? `, ${due}` : ''}`,
        {
          sure: k.confidence === 'confirmed',
          support: k.confidence === 'repeated' ? 2 : 1,
          seen: k.found
        },
        { ref: { line: k.title } }
      );
    }),
    ...(others
      ? [
          line(
            'list',
            others === 1
              ? '1 ask or plan from others is on their list'
              : `${others} asks and plans from others are on their list`,
            { sure: false, support: others, seen: now, countOnly: true }
          )
        ]
      : [])
  ];
  // An ended topic still says when it was last seen, so it never reads as current.
  const topics = f.topics.map((t) =>
    line(
      'topics',
      `${shorten(t.text || t.label, TOPIC_CHARS)}${t.at ? ` (last ${dateWords(dayOf(t.at), now)})` : ''}`,
      { sure: false, support: t.weight, seen: t.at },
      { whole: t.text || t.label, vector: t.vector }
    )
  );
  const people = [
    ...f.roles.map((r) => line('people', r, { sure: false, support: 1, seen: null })),
    ...f.people.map((p) =>
      line(
        'people',
        `${name(p.handle)}: ${p.messages} messages in the last ${PEOPLE_DAYS} days`,
        { sure: false, support: p.messages, seen: now, countOnly: !p.named },
        { handles: p.handles }
      )
    )
  ];
  // A routine is said once, by how often it comes, never as its next time.
  const routines = new Set((f.calendar ?? []).filter((e) => e.repeats).map((e) => e.title));
  const calendar = (f.calendar ?? [])
    .filter((e) => e.repeats || !routines.has(e.title))
    .map((e) => {
      const s = { sure: false, support: e.times, seen: e.repeats ? now : e.at };
      const more = e.repeats ? { repeats: true as const } : {};
      // Someone else's title goes alone, fenced by the gate: no words of Uuli's join it.
      if (e.invited) return line('calendar', e.title, s, { invite: true, ...more });
      return line('calendar', `${e.title}: ${calendarWhen(e, now)}`, s, {
        whole: e.title,
        ...more
      });
    });
  return [
    ...told,
    ...cares,
    ...believes,
    ...apps,
    ...list,
    ...topics,
    ...people,
    ...calendar
  ].filter((l) => !(l.ref && 'line' in l.ref && wrong.has(l.ref.line)));
}

/** A tag of the length the gate's fence uses, so a fenced title is measured as it leaves. */
const SAMPLE_TAG = wordsTag();

const said = (l: ModelLine): string | Invite =>
  l.invite ? { theirs: l.text, invite: true } : l.text;

/** The packed parts as they leave, an invite's title as the gate's invite part. */
export function aboutOf(parts: readonly ModelSection[]): AboutPart[] {
  return parts.map((p) => ({ heading: p.heading, lines: p.lines.map(said) }));
}

/** The packed parts' length as the caller seals them, invites fenced, with the fence rule. */
function shownLength(parts: ModelSection[], omitted: Omitted[]): number {
  let fenced = false;
  const about = aboutOf(parts).map((p) => ({
    heading: p.heading,
    lines: p.lines.map((l) => {
      if (typeof l === 'string') return l;
      fenced = true;
      return fence(SAMPLE_TAG, scrubWords(l.theirs));
    })
  }));
  const body = JSON.stringify({ about, not_included: omittedLines(omitted) }, null, 2);
  return body.length + (fenced ? wordsRule(SAMPLE_TAG).length + 2 : 0);
}

/** The taken lines as parts, in `MODEL_PARTS` order, each part's lines in the order built. */
function partsOf(lines: readonly ModelLine[], taken: ReadonlySet<ModelLine>): ModelSection[] {
  return MODEL_PARTS.flatMap((p) => {
    const mine = lines.filter((l) => l.section === p && taken.has(l));
    return mine.length ? [{ heading: HEADINGS[p], lines: mine }] : [];
  });
}

/** One entry per part that lost lines to the room, with how many of how many were sent. */
function cutOf(lines: readonly ModelLine[], taken: ReadonlySet<ModelLine>): Omitted[] {
  return MODEL_PARTS.flatMap((section) => {
    const of = lines.filter((l) => l.section === section).length;
    const sent = lines.filter((l) => l.section === section && taken.has(l)).length;
    return sent < of ? [{ section, why: 'cut' as const, sent, of }] : [];
  });
}

/** The lines by score, highest first; a line of an ordered part never passes the one above it. */
function ranked(lines: readonly ModelLine[]): ModelLine[] {
  const floor = new Map<ModelPart, number>();
  return lines
    .map((l, i) => {
      let s = l.score;
      if (ORDERED.has(l.section)) {
        s = Math.min(s, floor.get(l.section) ?? Infinity);
        floor.set(l.section, s);
      }
      return { l, s, i };
    })
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((k) => k.l);
}

/**
 * The fill: the user's own parts (`OWN`) by score while they fit in `own`, then each `FLOOR`
 * part's first line, then the pool by score, each taken while everything still fits in `chars` as
 * it leaves. An ordered part closes at its first line that does not fit.
 */
export function packModel(
  kept: readonly ModelLine[],
  chars: number,
  own = OWN_CHARS
): { parts: ModelSection[]; omitted: Omitted[] } {
  const taken = new Set<ModelLine>();
  const fill = (lines: readonly ModelLine[], room: number) => {
    const closed = new Set<ModelPart>();
    for (const l of lines) {
      if (taken.has(l) || closed.has(l.section)) continue;
      taken.add(l);
      if (shownLength(partsOf(kept, taken), cutOf(kept, taken)) <= room) continue;
      taken.delete(l);
      if (ORDERED.has(l.section)) closed.add(l.section);
    }
  };
  // First what they said or confirmed, and the list's own lines; a guess or a bare count waits.
  const first = kept.filter(
    (l) => OWN.has(l.section) && (l.score >= TIER || (l.section === 'list' && l.score >= 0))
  );
  fill(ranked(first), Math.min(own, chars));
  const floor = FLOOR.flatMap((p) => kept.find((l) => l.section === p && !l.repeats) ?? []);
  fill([...floor, ...ranked(kept)], chars);
  return { parts: partsOf(kept, taken), omitted: cutOf(kept, taken) };
}

/**
 * The coming week's events and the repeating ones, as the truth layer's calendar ahead holds them
 * (`ahead`, from now to the end of the read); null while the gate carries no calendar. A series
 * with more than one occurrence on is said once, by how many times it comes. What they will not be
 * at, or what is cancelled, is not their week.
 */
export function calendarOf(on: boolean, now: Date, ahead: EventNow[]): CalendarEntry[] | null {
  if (!on) return null;
  const end = now.getTime() + CALENDAR_DAYS * DAY_MS;
  const kept = ahead.filter((e) => e.on && e.going !== false && e.title);
  const series = new Map<string, EventNow[]>();
  for (const e of kept) if (e.series) series.set(e.series, [...(series.get(e.series) ?? []), e]);
  const repeating = [...series.values()]
    .filter((all) => all.length > 1)
    .map((all) => ({
      title: all[0].title!,
      at: null,
      allDay: false,
      repeats: true,
      invited: all[0].invited,
      times: all.length
    }));
  const coming = kept
    .filter((e) => Date.parse(e.at) >= now.getTime() && Date.parse(e.at) < end)
    .map((e) => ({
      title: e.title!,
      at: e.at,
      allDay: e.allDay,
      repeats: false,
      invited: e.invited,
      times: 1
    }));
  return [...coming, ...repeating];
}

/** The people they message most in the last 90 days, from the log, most messages first. */
async function topPeople(mem: Memory, now: Date): Promise<Found['people']> {
  const speak = await nameSpeaker();
  const counts = await mem.db.query<{ handle: string; n: number }>(
    `select h as handle, count(*)::int as n from events, unnest(handles) h
     where kind = 'message' and at >= $1 group by h`,
    [new Date(now.getTime() - PEOPLE_DAYS * DAY_MS).toISOString()]
  );
  const byHandle = new Map(counts.rows.map((r) => [r.handle, r.n]));
  const strings = (x: unknown): string[] =>
    Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [];
  return (await mem.nodes({ type: 'entity' }))
    .filter((n) => n.facts.kind === 'person')
    .map((n) => {
      const handles = strings(n.facts.handles);
      const messages = handles.reduce((s, h) => s + (byHandle.get(h) ?? 0), 0);
      const named = speak(n.label) !== undefined;
      return { handle: n.label, handles, messages, named };
    })
    .filter((p) => p.messages > 0)
    .sort((a, b) => b.messages - a.messages)
    .slice(0, TOP_PEOPLE);
}

/** Reads one part; on failure the answer goes without it and `not_included` says so. */
async function part<T>(
  section: ModelPart,
  failed: Omitted[],
  read: () => Promise<T>,
  empty: T
): Promise<T> {
  try {
    return await read();
  } catch (e) {
    console.error(`uuli: the person model could not read ${section}`, e);
    failed.push({ section, why: 'failed', sent: 0, of: 0 });
    return empty;
  }
}

/** The who_am_i summary as it is now: whose it is, the packed parts and what they left out. */
export interface PersonModel {
  name: string | null;
  parts: ModelSection[];
  omitted: Omitted[];
}

/** who_am_i's answer, before the gate seals it: the one shape the room is measured on. */
export function answerOf(model: PersonModel, now: Date): Value {
  return {
    ...(model.name ? { name: model.name } : {}),
    about: aboutOf(model.parts),
    not_included: omittedLines(model.omitted),
    as_of: now.toISOString()
  };
}

/** One line of the summary as it left, beside what That's wrong on it changes. */
export interface SentLine {
  text: string;
  ref: ModelRef | null;
  /** An invite's title: someone else's words, as the gate let them out inside its fence. */
  theirs?: true;
}

/** What your AI hears about you, as What matters shows it. */
export interface PersonModelView {
  countsOnly?: true;
  /** False before Uuli has met the user: who_am_i then says only that. */
  met: boolean;
  parts: { heading: string; lines: SentLine[] }[];
  /** What the answer says was left out: a part cut for room, or one that could not be read. */
  left: string[];
  /** The rules held something back from it. */
  held: boolean;
}

/** An invite's title as the gate fences it: the tag, then the words, then the tag closed. */
const FENCED = /^<(their_words_[0-9a-f]+)>([\s\S]*)<\/\1>$/;

/**
 * who_am_i's sealed answer read back, each line beside the model line it came from. Inside a part
 * the gate drops only invite titles, so lines pair in order; an unpaired line has no ref.
 */
export function sentParts(
  model: PersonModel,
  sealed: string
): Pick<PersonModelView, 'parts' | 'left'> {
  // The answer is the last block: the fence rules come first, and indented JSON has no blank line.
  const answer = sealed.split('\n\n').at(-1) ?? '';
  // Full text may be off, or have been revoked while the model was being built.
  // In that case the gate sealed only a plain-language count, with no editable lines.
  if (!answer.startsWith('{')) return { parts: [], left: [sealed] };
  const sent = JSON.parse(answer) as {
    about?: { heading: string; lines: string[] }[];
    not_included?: string[];
  };
  const parts = (sent.about ?? []).map((p) => {
    const built = model.parts.find((m) => m.heading === p.heading)?.lines ?? [];
    const lines: SentLine[] = [];
    let at = 0;
    for (const l of built) {
      const text = p.lines[at];
      if (text === undefined) break;
      if (!l.invite) lines.push({ text, ref: l.ref });
      else {
        const fenced = FENCED.exec(text);
        // The gate kept this title back, so the sent line here is the next one built.
        if (!fenced) continue;
        lines.push({ text: fenced[2], ref: null, theirs: true });
      }
      at += 1;
    }
    for (const text of p.lines.slice(at)) lines.push({ text, ref: null });
    return { heading: p.heading, lines };
  });
  return { parts, left: sent.not_included ?? [] };
}

/**
 * The who_am_i summary, packed into what `MODEL_CHARS` leaves after the answer's frame; null
 * before Uuli has met the user. Every line passes `gate`.
 */
export async function readPersonModel(
  gate: Gate<'mcp:who_am_i'>,
  now: Date
): Promise<PersonModel | null> {
  const mem = await memory();
  const reveal = await mem.latestReveal();
  if (!reveal) return null;
  const failed: Omitted[] = [];

  const picture = await part('cares', failed, readPicture, null);
  const heard = picture
    ? linesFor(picture, { hears: 'connected', speak: (who) => gate.name(who) })
    : null;
  // What the user told Uuli, as it stands (the truth layer): a line they corrected is gone, their
  // word in its place. A learned line is Uuli's guess until they say it themselves.
  const told = await part(
    'told',
    failed,
    async () =>
      (await standing({ sources: ['you', LEARNED_BY], slots: [null] }, { gate }))
        .filter(toldUuli)
        .flatMap((c) => {
          const said = toldText(c, now, 'connected', false);
          return said ? [{ text: said.text, sure: c.source === 'you', claim: c.id }] : [];
        }),
    []
  );
  // A line of the summary the user said is not right (That's wrong on an app time or list line,
  // kept as their claim with that line, by its words as sent): it is left out wherever it is.
  const wrong = (await standing({ sources: ['you'], slots: [null] }))
    .filter((c) => !c.words && c.text.startsWith(NOT_RIGHT))
    .map((c) => c.text.slice(NOT_RIGHT.length));

  const forgottenAt = await mem.getSetting<string>('forgotten-at');
  // The headline as built, only its sentences whose claims all stand.
  const built = await rendering(HEADLINE).catch(() => null);
  const headline =
    built?.shown.length && !(forgottenAt && new Date(forgottenAt) > new Date(built.builtAt))
      ? { text: built.shown.join(' '), at: built.builtAt }
      : null;
  // Uuli's own claims that stand (the reveal's and the Mirror's); topics go as topics, the
  // headline's sentences in the headline.
  const beliefs = await part(
    'believes',
    failed,
    async () => {
      const held = (
        await standing({ sources: ['uuli.reveal', 'uuli.mirror'], slots: [null] })
      ).filter((c) => !c.handle?.startsWith('headline:'));
      // What the user said still holds is theirs, not Uuli's guess.
      const yours = await heldByYou(held.map((c) => c.id));
      return held.map((c) => ({
        id: c.id,
        text: c.text,
        confirmed: yours.has(c.id),
        support: Math.max(1, c.evidence.length + c.receipts.length),
        seen: c.saidAt
      }));
    },
    []
  );
  const week = lastWeek(now);
  const apps = await part(
    'apps',
    failed,
    async () => {
      const read = await appTotals(week, gate, now);
      return read && { ...read, ended: week.to };
    },
    null
  );
  const open = await part(
    'list',
    failed,
    async () => {
      const { open: rows, ordered } = await orderList(now);
      const byId = new Map(rows.map((k) => [k.id, k]));
      return ordered.items.flatMap((p) => byId.get(p.id) ?? []);
    },
    []
  );
  const topics = await part(
    'topics',
    failed,
    async () => {
      const all = await mem.nodes({ type: 'topic' });
      // A topic whose claim the user replaced is not said.
      const replaced = await replacedNodes(all);
      const rows = all.filter((t) => !replaced.has(t.id));
      const vectors = await storedVectors(
        mem,
        rows.map((t) => t.id)
      );
      return rows.map((t) => ({ ...t, vector: vectors.get(t.id) ?? null }));
    },
    []
  );
  const roles = await part(
    'people',
    failed,
    async () => (await sphereLines(gate)).map((l) => l.replace(/^- /, '')),
    []
  );
  const people = await part('people', failed, () => topPeople(mem, now), []);
  const calendar = await part(
    'calendar',
    failed,
    async () =>
      gate.calendar
        ? calendarOf(
            gate.calendar,
            now,
            await events(now, new Date(now.getTime() + AHEAD_DAYS * DAY_MS), { now })
          )
        : null,
    null
  );

  const found: Found = {
    told,
    cares: heard?.cares ?? [],
    beliefs,
    headline,
    apps,
    open,
    topics,
    roles,
    people,
    calendar,
    wrong
  };
  const kept = await gate.keep(modelLines(found, (who) => gate.name(who), now));

  // The rest of the answer as it leaves (name, date, held line, failed parts), measured.
  const name = reveal.name || null;
  const frame =
    JSON.stringify(answerOf({ name, parts: [], omitted: failed }, now), null, 2).length -
    JSON.stringify({ about: [], not_included: [] }, null, 2).length +
    HELD_LINE.length +
    2;
  const packed = packModel(kept, MODEL_CHARS - frame);
  return { name, parts: packed.parts, omitted: [...failed, ...packed.omitted] };
}
