// Recall: the one way what Uuli knows leaves the Mac, for a chat, the panel, Make and the MCP
// server. Each caller gets the same evidence in the same order, held on its own gate and budget.
// The Mirror does not use it: it has its own guard.
import {
  clock,
  dateWords,
  DAY_MS,
  dayOf,
  isDay,
  isMonth,
  monthBounds,
  type RecalledEvidence,
  type RecallQuery,
  type RecallResult,
  addDays,
  startOfDay,
  userDayStart,
  WEEKDAYS
} from '@uuli/contract';
import {
  breathe,
  memory,
  type EntityName,
  type Memory,
  type NodeRow,
  type SearchHit
} from '@uuli/memory';
import { embed, embedOne, similarity } from '@uuli/models';
import { shorten, tokenize } from '@uuli/topics';
import {
  RELEVANT,
  FIND_MEANING,
  FOUND_NODES,
  memoryMatches,
  searchScore,
  searchWords
} from '../kept-search.ts';
import { timing } from '../cares/rhythm.ts';
import { listCares } from '../cares/store.ts';
import type { Member } from '../life/candidates.ts';
import { whereNow } from '../life/place.ts';
import { addressLine, bucketLine, lifeBuckets, whereLine } from '../life/store.ts';
import { nameSpeaker, sphereLines } from '../people.ts';
import { timeRead } from '../timing.ts';
import { carePicture, linesFor } from '../picture/effects.ts';
import { maySayNode } from '../gate/calendar.ts';
import { EXITS, heldSince, type Gate } from '../gate/index.ts';
import type { PassagePart } from '../gate/types.ts';
import {
  fencesTheirs,
  keepersContext,
  SLOT,
  titleIsUsersOwn,
  titleWords,
  type ListRow
} from '../watch/context.ts';
import { sayable } from '../watch/moment.ts';
import { aheadFrom, aheadLines, mergeAhead, eventTime, invitedTitle } from './ahead.ts';
import {
  aheadBudget,
  dayBudget,
  listBudget,
  passageBudget,
  toldBudget,
  workingBudget
} from './budget.ts';
import { besides, heldMatters, standInOf, type HeldRead } from './held.ts';
import { traceRecall, type Filled, type RecallTrace } from './trace.ts';
import type { CutWhy, Why } from '#lib/chats/turn-trace.ts';
import { rankRevisions } from './revisions.ts';
import { maySend, passageLines } from './passages.ts';
import { pastDay, pastLines, type PastDays } from './past.ts';
import {
  cite,
  ORDERED_SECTIONS,
  roomOf,
  sectionOf,
  type Fenced,
  type HeldIn,
  type Omitted,
  type Section
} from './prompt.ts';
import {
  eventNotes,
  eventsOfNodes,
  headlineLine,
  settledItems,
  toldLines,
  uuliLines,
  workingLines
} from './truth-lines.ts';
import { listRows, type KeeperNow } from '../truth/list.ts';
import { theirNewest } from '../truth/sheet.ts';
import { theirNewestPart } from './sheet-lines.ts';
import { handlesOfNodes, handlesReplaced } from '../truth/now.ts';
import { gapLine, readGaps } from '../sources/gaps.ts';

/** How the time ahead a question asks about is said: "Sat 6 Dec, 5 PM". */
const aheadWhen = (d: Date, now: Date) =>
  `${WEEKDAYS[d.getDay()].slice(0, 3)} ${dateWords(d, now)}`;

/** A span of calendar days, either end open. */
type Window = { from?: string; to?: string };

/** Evidence with its source's name, and the words of others it carries, sent fenced. */
export interface LabelledEvidence extends RecalledEvidence {
  label?: string;
  theirs?: Fenced[];
  /** A passage kept word for word: the gate fences it where its exit lets passages out. */
  passage?: PassagePart;
  /** The user's own words (what they told Uuli): only their own rules hold them. */
  mine?: true;
  /**
   * The claims, list items and occurrences the line states, as refs (`claim:<id>`, `item:<id>`,
   * `event:<id>`): what a chat keeps of an answer (`chat_messages.refs`) and reads again first.
   */
  refs?: string[];
}

/**
 * A line recall sends, numbered from 1 among every line gathered before the gate and the fill. A
 * held or cut line keeps its number, so a number the AI names (`used.ts`) is never another line's.
 */
export interface SentLine extends LabelledEvidence {
  searchScore?: number;
  n: number;
}

/**
 * The contract's result plus labels, the sections that lost lines (cut for room or failed to
 * read), and a line per source the last scan read only in part (`gapLine`).
 */
export interface Recalled extends RecallResult {
  evidence: SentLine[];
  omitted: Omitted[];
  gaps: string[];
  /** What the rules held in each section, by category and count only, for the closing block. */
  heldIn?: HeldIn[];
  /**
   * The time ahead the lines were read for (named now or carried from an earlier line), so the
   * chat check can read the same window (`answer-review.ts`). Absent with none.
   */
  ahead?: { from: string; to: string; label: string };
  /** What was gathered, sent, cut and held, when the caller asked (`opts.trace`). */
  trace?: RecallTrace;
}

/** One line recall may send, with what the guard reads and the claim it states, if any. */
interface Candidate extends LabelledEvidence {
  /** The line as stored, when `text` names a person as the gate names them: the gate judges this. */
  whole?: string;
  handles?: string[];
  vector?: number[] | null;
  /** A day line's hour, so a day cut can name the hours it left out. */
  hour?: number;
  /** A list item's heading, so a list cut counts items and names where the cut ones sit. */
  under?: string;
  /** Held as it was read: never sent, but it keeps its number so later numbers stay true. */
  held?: true;
  /**
   * Which budget it fills: a time ahead, the days asked about, the list with a day ahead's calendar,
   * what they told Uuli and the passages each have their own.
   */
  part?: 'ahead' | 'day' | 'list' | 'told' | 'working' | 'passages';
  /** What leaves in its place when the rules hold it (`AheadLine.heldAs`). */
  heldAs?: string;
  /** Why it was gathered, for a chat turn's debug trace (`trace.ts`); never sent. */
  why?: Why;
}

/** Whether a span of time touches the window. A missing end is open. */
function meets(from: string | undefined, to: string | undefined, w: Window): boolean {
  return (!w.to || !from || from <= w.to) && (!w.from || !to || to >= w.from);
}

/**
 * The subjects of the topic claims whose topic the rules hide now: by the topic each node keeps
 * (`facts.topic`). A topic's hidden flag follows the current rules (`applyRules`), so a rule saved
 * after the scan reaches its claims.
 */
async function hiddenTopics(mem: Memory): Promise<Set<string>> {
  const hidden = (await mem.nodes({ type: 'topic', includeHidden: true })).filter((t) => t.hidden);
  return new Set(
    hidden.flatMap((t) => (typeof t.facts.topic === 'string' ? [`topic:${t.facts.topic}`] : []))
  );
}

/** A statement compared as said: case, spacing and the end mark aside. */
const asSaid = (s: string) =>
  s
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();

/**
 * Whether every sentence of the headline is already one of `statements` (a local reveal's
 * headline joins its observations, each also a line). Shared with the person model.
 */
export function headlineRepeats(headline: string, statements: string[]): boolean {
  const lines = new Set(statements.map(asSaid));
  const sentences = headline
    .split(/(?<=[.!?])\s+/)
    .map(asSaid)
    .filter(Boolean);
  return sentences.length > 0 && sentences.every((s) => lines.has(s));
}

const strings = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [];

const escape = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * Most names cannot occur in this question. Reject those with a literal check before compiling
 * the Unicode word boundaries. Outside ASCII, /iu folds more than lowercasing does (e.g. ς and σ).
 */
function namesWhole(text: string) {
  const ascii = /^[\x00-\x7f]*$/;
  // Smart quotes and accented words elsewhere in the question cannot alter an ASCII match.
  // Leave the exceptional letters that /iu treats as ASCII (ſ, K) to the regex engine.
  const foldsToAscii = /[a-z]/iu.test(text.replace(/[A-Za-z]+/g, ''));
  const lower = foldsToAscii ? null : text.toLowerCase();
  return (name: string, exact = false): boolean => {
    const n = name.trim();
    if (n.length < 3 || n.length > text.length) return false;
    if (exact) {
      if (!text.includes(n)) return false;
    } else if (lower !== null && ascii.test(n)) {
      if (!lower.includes(n.toLowerCase())) return false;
    } else if (!new RegExp(escape(n), 'iu').test(text)) return false;
    return new RegExp(
      `(^|[^\\p{L}\\p{N}])${escape(n)}($|[^\\p{L}\\p{N}])`,
      exact ? 'u' : 'iu'
    ).test(text);
  };
}

/** The edge kinds a walk follows. Not `in-bucket`: a bucket links everything it holds. */
const WALK_KINDS = ['mentions'];

/** A person's first name: the first word of their label. */
const firstName = (label: string) => label.trim().split(/\s+/)[0];

/** A person's full name as names are told apart: its words, in any case, one space between. */
const fullName = (label: string) => label.trim().toLowerCase().split(/\s+/).join(' ');

/**
 * The things the question names by label, alias or handle, at most five. A person is also named
 * by a first name written with its capital that only one full name has, so "will" never names a
 * Will. One person met twice (by email and on WhatsApp, two nodes with one name) is still one
 * name: each node with it is named (a blind run, 8 Dec: two "Dana Iyer" and "Dana" found neither).
 */
async function namedThings(
  things: EntityName[],
  question: string,
  signal?: AbortSignal
): Promise<string[]> {
  const matches = namesWhole(question);
  const firsts = new Map<string, Set<string>>();
  const candidates: { id: string; first?: string }[] = [];
  for (const [i, node] of things.entries()) {
    if (i % 512 === 0) {
      await breathe();
      signal?.throwIfAborted();
    }
    const first = isPerson(node) ? firstName(node.label) : '';
    // Even a full match counts against another person's first name. Check uniqueness only
    // for first names present in the question, then take the first five in memory's order.
    const byFirst = first && matches(first, true);
    if (byFirst) firsts.set(first, (firsts.get(first) ?? new Set()).add(fullName(node.label)));
    if (
      matches(node.label) ||
      strings(node.facts.aliases).some((a) => matches(a)) ||
      strings(node.facts.handles).some((h) => matches(h))
    )
      candidates.push({ id: node.id });
    else if (byFirst) candidates.push({ id: node.id, first });
  }
  return candidates
    .filter(({ first }) => !first || firsts.get(first)?.size === 1)
    .slice(0, 5)
    .map(({ id }) => id);
}

/** The nodes a query is `about`, in its order. A hidden or missing id is dropped. */
async function aboutNodes(mem: Memory, ids: string[]): Promise<NodeRow[]> {
  const rows = await Promise.all(ids.map((id) => mem.node(id)));
  return rows.filter((n): n is NodeRow => !!n && !n.hidden);
}

/** A person Uuli met in their messages: their label and aliases are names. */
const isPerson = (n: Pick<NodeRow, 'type' | 'facts'>): boolean =>
  n.type === 'entity' && n.facts.kind === 'person';

/**
 * A node's name as an exit says it: a person's always through `gate.name`, since the gate's namer
 * finds only names of two or more words in plain text.
 */
export const sayLabel = (n: Pick<NodeRow, 'type' | 'facts' | 'label'>, gate: Gate): string =>
  isPerson(n) ? gate.name(n.label) : n.label;

/** A node's text with an event title someone else wrote taken out, so it goes fenced apart. */
const withoutTitle = (text: string, title: string): string =>
  text.split(`"${title}"`).join('this event').split(title).join('this event');

/**
 * A node's line: its label, as the gate names it, and text; a coming event with its time. An
 * event title someone else wrote goes fenced (`maySayNode` keeps it off exits that cannot fence).
 */
function nodeLine(n: NodeRow, gate: Gate): Candidate {
  const theirs = invitedTitle(n, gate);
  const line = (label: string, text: string) => (text ? `${label}: ${text}${eventTime(n)}` : label);
  const label = sayLabel(n, gate);
  return {
    text: theirs ? line(SLOT, withoutTitle(n.text, n.label)) : line(label, n.text),
    whole: line(n.label, n.text),
    cite: n.type === 'entity' ? cite('thing', n.id) : cite('node', n.id),
    ...(theirs ? { theirs: [theirs] } : { label })
  };
}

/** A walk's start: a thing as one they know with its other names (each through the gate). */
function startLine(n: NodeRow, gate: Gate): Candidate {
  if (n.type !== 'entity') return nodeLine(n, gate);
  const say = (name: string) => (isPerson(n) ? gate.name(name) : name);
  const also = strings(n.facts.aliases).filter((a) => a.toLowerCase() !== n.label.toLowerCase());
  const line = (label: string, others: string[]) =>
    `${label}: ${String(n.facts.kind ?? 'a thing')} they know${others.length ? `, also called ${others.join(', ')}` : ''}`;
  const label = say(n.label);
  return {
    text: line(label, also.map(say)),
    whole: line(n.label, also),
    cite: cite('thing', n.id),
    label,
    handles: strings(n.facts.handles)
  };
}

/**
 * What a walk found, by kind, so the prompt can order it: `item` an open list item, `said` a recent
 * moment with the person, `closed` a done or past item, `node` a start or a node one hop away.
 */
type WalkKind = 'item' | 'said' | 'closed' | 'node';

/**
 * Each start's line, then one hop along `WALK_KINDS` (never to a hidden node), and for a thing the
 * list items and recent moments with them, the user's own replies among them, fenced after "You:". With
 * `withText`, their words ride apart from the line for the fence. Lines carry stored vectors.
 */
async function walkFrom(
  mem: Memory,
  starts: NodeRow[],
  now: Date,
  withText: boolean,
  gate: Gate,
  signal?: AbortSignal
): Promise<{ line: Candidate; kind: WalkKind }[]> {
  const out: { line: Candidate; kind: WalkKind; node?: string }[] = [];
  const fenced = fencesTheirs(gate, withText);
  let list: KeeperNow[] | undefined;
  for (const n of starts.filter((s) => maySayNode(s, gate))) {
    signal?.throwIfAborted();
    out.push({ line: startLine(n, gate), kind: 'node', node: n.id });
    const near = await mem.db.query<NodeRow>(
      `select n.* from edges e
       join nodes n on n.id = case when e.src = $1 then e.dst else e.src end
       where e.kind = any($2) and (e.src = $1 or e.dst = $1) and not n.hidden
       order by e.weight desc limit 6`,
      [n.id, WALK_KINDS]
    );
    signal?.throwIfAborted();
    const replaced = await replacedNodes(near.rows);
    signal?.throwIfAborted();
    for (const m of near.rows.filter((r) => maySayNode(r, gate) && !replaced.has(r.id)))
      out.push({ line: nodeLine(m, gate), kind: 'node', node: m.id });
    if (n.type !== 'entity') continue;
    const who = [n.label, ...strings(n.facts.aliases)].map((a) => a.toLowerCase());
    // Their items as the truth layer holds the list, newest found first.
    const keepers = {
      rows: (list ??= await listRows({ status: 'all' }, { now }))
        .filter(
          (k): k is typeof k & { who: string } => !!k.who && who.includes(k.who.toLowerCase())
        )
        .sort((a, b) => new Date(b.found).getTime() - new Date(a.found).getTime())
        .slice(0, 8)
    };
    // Each item as it stands now (`truth/`): its status after settling, and what is open.
    signal?.throwIfAborted();
    const settled = await settledItems(
      keepers.rows.map((k) => k.id),
      now
    );
    for (const k of keepers.rows) {
      // Only the user's own title goes in the line; anyone else's rides apart for the fence (its
      // slot in the line), or "A list item" where the exit does not fence.
      const own = titleIsUsersOwn(k);
      const theirs = fenced && !own;
      const now_ = settled.get(k.id);
      const status = now_?.status ?? k.status;
      const item = (title: string, who: string) =>
        `${title} (${k.kind}, ${status}, with ${who})${now_?.notes ?? ''}`;
      const standIn = 'A list item';
      out.push({
        kind: status === 'open' || status === 'maybe-changed' ? 'item' : 'closed',
        line: {
          text: item(own ? k.title : theirs ? SLOT : standIn, gate.name(k.who)),
          whole: item(withText || own ? k.title : standIn, k.who),
          cite: cite('keeper', k.id),
          refs: [`item:${k.id}`],
          handles: [k.who],
          ...(theirs ? { theirs: [titleWords(k)] } : {})
        }
      });
    }
    signal?.throwIfAborted();
    const moments = await mem.db.query<{
      id: string;
      at: Date;
      app: string | null;
      source: string;
      kind: string;
      title: string;
      detail: string | null;
      who: string | null;
      from_me: boolean;
    }>(
      // The user's own lines come too, found by conversation (a sent moment has no who), only
      // where this person is the only other writer: in a group a line need not be to them.
      `select id, at, app, source, kind, title, detail, who, from_me from moments
       where at >= $2 and (lower(who) = any($1) or (from_me and conversation in (
         select conversation from moments
         where not from_me and conversation is not null
         group by conversation having bool_and(lower(coalesce(who, '')) = any($1))
       )))
       order by at desc limit 8`,
      [who, new Date(now.getTime() - 30 * DAY_MS).toISOString()]
    );
    for (const m of moments.rows) {
      // An event names no one, so it is never a moment with this person.
      const { detail, who: from } = sayable(m);
      const person = m.from_me && m.kind !== 'event' ? n.label : from;
      if (person === null) continue;
      // Said as `dayContext` says it: the user's words in the line, this person's apart for the
      // fence (a slot in the line). The date is the user day, so 00:30 is the evening before.
      const name = m.from_me ? person : m.title;
      const quote = detail ? `: "${detail.slice(0, 140)}"` : '';
      // Every line found goes fenced, the user's own after "You:", by the store's `from_me`.
      const own = withText && m.from_me && detail;
      const said = (title: string, words: string) =>
        `${m.from_me ? `You to ${title}` : title} (${m.app ?? m.source}, ${dayOf(new Date(m.at))})${words}`;
      const theirs = fenced && !m.from_me && detail;
      out.push({
        kind: 'said',
        line: {
          text: said(gate.name(name), own || theirs ? `: ${SLOT}` : ''),
          whole: said(name, withText ? quote : ''),
          at: new Date(m.at).toISOString(),
          cite: cite('moment', m.id),
          handles: [person],
          ...(own
            ? {
                theirs: [
                  { who: null, words: own.slice(0, 140), quoted: true, yours: true as const }
                ]
              }
            : theirs
              ? { theirs: [{ who: person, words: detail.slice(0, 140), quoted: true }] }
              : {})
        }
      });
    }
  }
  signal?.throwIfAborted();
  const vectors = await storedVectors(
    mem,
    out.flatMap((x) => x.node ?? [])
  );
  return out.map(({ line, kind, node }) => ({
    kind,
    line: node ? { ...line, vector: vectors.get(node) ?? null } : line
  }));
}

/**
 * The people they message most in the last 90 days and the People page's lines, through the
 * caller's gate. `failed` when the People page could not be read: the answer says so.
 */
async function people(
  mem: Memory,
  things: EntityName[],
  now: Date,
  gate: Gate,
  /** Only the People page's lines: who each person is to them, as they wrote it. */
  pageOnly = false,
  signal?: AbortSignal
): Promise<{ lines: Candidate[]; failed: boolean }> {
  if (pageOnly) {
    const sphere = await sphereLines(gate).catch((e: unknown) => {
      console.error('uuli: the People page could not be read', e);
      return null;
    });
    const lines = blockLines((sphere ?? []).join('\n')).map((text) => ({
      text,
      cite: cite('people')
    }));
    return { lines, failed: sphere === null };
  }
  const counts = await mem.db.query<{ handle: string; n: number }>(
    `select h as handle, count(*)::int as n from events, unnest(handles) h
     where kind = 'message' and at >= $1 group by h`,
    [new Date(now.getTime() - 90 * DAY_MS).toISOString()]
  );
  signal?.throwIfAborted();
  const byHandle = new Map(counts.rows.map((r) => [r.handle, r.n]));
  const persons = things
    .filter(isPerson)
    .map((n) => {
      const handles = strings(n.facts.handles);
      return { n, handles, messages: handles.reduce((s, h) => s + (byHandle.get(h) ?? 0), 0) };
    })
    .filter((p) => p.messages > 0)
    .sort((a, b) => b.messages - a.messages)
    .slice(0, 10);
  const sphere = await sphereLines(gate).catch((e: unknown) => {
    console.error('uuli: the People page could not be read', e);
    return null;
  });
  const lines = [
    ...persons.map((p) => {
      const line = (name: string) => `${name}: ${p.messages} messages in the last 90 days`;
      const label = gate.name(p.n.label);
      return {
        text: line(label),
        whole: line(p.n.label),
        cite: cite('person', p.n.id),
        label,
        handles: p.handles
      };
    }),
    ...blockLines((sphere ?? []).join('\n')).map((text) => ({ text, cite: cite('people') }))
  ];
  return { lines, failed: sphere === null };
}

/**
 * The nearest memory's lines. Coming events that share a title make one line with every date
 * (calendar items have no series id), so a weekly meeting does not fill the budget.
 */
/** After an event's other dates: search finds some of them, never surely every one. */
export const SOME_DATES = ', the dates search found; there may be more.';

function hitLines(
  hits: SearchHit[],
  vectors: Map<string, number[]>,
  gate: Gate,
  withPath = false
): Candidate[] {
  const upcoming = new Map<string, SearchHit[]>();
  for (const h of hits)
    if (h.kind === 'upcoming') upcoming.set(h.label, [...(upcoming.get(h.label) ?? []), h]);
  const out: Candidate[] = [];
  for (const h of hits) {
    const series = h.kind === 'upcoming' ? upcoming.get(h.label) : undefined;
    if (series && series[0] !== h) continue;
    const [first, ...rest] = series
      ? [...series].sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0))
      : [h];
    // The event's local date, not the user day: an all-day event sits at local midnight.
    const also = rest.flatMap((x) =>
      x.at ? [`${dayOf(x.at)}${eventTime(x) ? ` at ${clock(x.at)}` : ''}`] : []
    );
    const path =
      withPath && first.source === 'files' && first.kind === 'file' && first.key
        ? `, at ${first.key}`
        : '';
    const line = (label: string, text: string) =>
      `${label}${path}: ${text}${eventTime(first)}${also.length ? ` Also on ${also.join(', ')}${SOME_DATES}` : ''}`;
    // An event title someone else wrote goes fenced, apart from the line.
    const theirs = invitedTitle(first, gate);
    const label = sayLabel(first, gate);
    out.push({
      text: theirs ? line(SLOT, withoutTitle(first.text, first.label)) : line(label, first.text),
      whole: line(first.label, first.text),
      cite: cite('node', first.id),
      ...(theirs ? { theirs: [theirs] } : { label }),
      vector: vectors.get(first.id) ?? null,
      ...(first.at ? { at: first.at.toISOString() } : {})
    });
  }
  return out;
}

/**
 * List lines, each item (where `wanted`) ending with the other side's newest message on it, in a
 * slot for the gate to fence (`theirNewest`, by the evidence ids the watcher stored), and the
 * messages they now carry. Each message passes `gate` first, as every line does: one the rules
 * hold is not added. None when the prompt already holds those exact words, fenced: an item's
 * title, another item's, or a line of the day (`said`).
 */
export async function withTheirNewest(
  rows: ListRow[],
  wanted: (id: string) => boolean,
  gate: Gate,
  now: Date,
  said: Iterable<string> = []
): Promise<{ rows: ListRow[]; carries: string[] }> {
  const ids = rows.flatMap((r) => (r.id && wanted(r.id) ? [r.id] : []));
  const found = await theirNewest(ids, now);
  const kept = new Set(
    (await gate.keep([...found.values()].map((t) => ({ text: t.text, id: t.id })))).map((l) => l.id)
  );
  const newest = new Map([...found].filter(([, t]) => kept.has(t.id)));
  const there = new Set([...said, ...rows.flatMap((r) => (r.theirs ?? []).map((x) => x.words))]);
  const carries: string[] = [];
  const out = rows.map((r) => {
    const t = r.id ? newest.get(r.id) : undefined;
    if (!t || there.has(t.text)) return r;
    const part = theirNewestPart(t, '', now);
    if (!part) return r;
    there.add(t.text);
    carries.push(t.id);
    return {
      ...r,
      text: `${r.text}${part.said}${SLOT}`,
      theirs: [...(r.theirs ?? []), part.theirs]
    };
  });
  return { rows: out, carries };
}

export { RELEVANT } from '../kept-search.ts';

/** The weight on an earlier line's hits, once per line back, so a follow-up's own hits lead. */
const EARLIER_WEIGHT = 0.8;

/**
 * The best 24 hits for the asked lines, earlier lines weighted by `EARLIER_WEIGHT`. `RELEVANT`
 * applies before the weight: the floor decides relevance, the weight only orders.
 */
async function nearest(mem: Memory, vectors: number[][]): Promise<SearchHit[]> {
  const best = new Map<string, SearchHit>();
  for (const [i, v] of vectors.entries())
    for (const h of await mem.search(v, { limit: 24 })) {
      if (h.score < RELEVANT) continue;
      const score = h.score * EARLIER_WEIGHT ** i;
      if ((best.get(h.id)?.score ?? -Infinity) < score) best.set(h.id, { ...h, score });
    }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 24);
}

/** Meaning hits and word hits, taken in turn, each node once. */
function interleave(a: SearchHit[], b: SearchHit[]): SearchHit[] {
  const seen = new Set<string>();
  const out: SearchHit[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    for (const h of [a[i], b[i]])
      if (h && !seen.has(h.id)) {
        seen.add(h.id);
        out.push(h);
      }
  return out;
}

/** The stored vectors of these nodes, so the guard need not embed them again. */
export async function storedVectors(mem: Memory, ids: string[]): Promise<Map<string, number[]>> {
  if (ids.length === 0) return new Map();
  const r = await mem.db.query<{ id: string; v: string }>(
    `select id, embedding::text as v from nodes where id = any($1) and embedding is not null`,
    [ids]
  );
  return new Map(r.rows.map((x) => [x.id, JSON.parse(x.v) as number[]]));
}

/** How a ranked line says several items share its label (the words are held for the designer). */
export const SHARED_LABEL = (n: number): string => `, ${n} of them`;

/**
 * The strongest items of the kinds the closest hits share ("my top 10"). Items sharing a label
 * make one line with a count, sorted by the heaviest. Coming events tie on weight, so those still
 * ahead come first, soonest first; other kinds' ties stay in label order.
 */
async function rankedLists(mem: Memory, hits: SearchHit[], now: Date): Promise<Candidate[]> {
  const kinds = [
    ...new Set(hits.filter((h) => h.type === 'item' && h.kind).map((h) => h.kind as string))
  ].slice(0, 3);
  const out: Candidate[] = [];
  for (const kind of kinds) {
    const r = await mem.db.query<{ label: string; weight: number; n: number }>(
      `select label, max(weight) as weight, count(*)::int as n from nodes
       where type = 'item' and kind = $1 and not hidden
       group by label
       order by max(weight) desc,
         case when $1 = 'upcoming' then min(at) filter (where at > $2::timestamptz) end nulls last,
         label
       limit 25`,
      [kind, now.toISOString()]
    );
    if (r.rows.length > 3)
      out.push(
        ...r.rows.map((x, i) => ({
          text: `${kind} #${i + 1}: ${x.label} (${Math.round(x.weight).toLocaleString('en')})${x.n > 1 ? SHARED_LABEL(x.n) : ''}`,
          cite: cite('ranked', kind)
        }))
      );
  }
  return out;
}

/** Whether a topic's months (a JSON object keyed "YYYY-MM") touch the window. */
function topicMeets(facts: Record<string, unknown>, w: Window): boolean {
  if (typeof facts.months !== 'string') return false;
  let months: unknown;
  try {
    months = JSON.parse(facts.months);
  } catch {
    return false;
  }
  if (!months || typeof months !== 'object') return false;
  return Object.keys(months).some((m) => {
    if (!isMonth(m)) return false;
    const { from, to } = monthBounds(m);
    return meets(from.toISOString(), to.toISOString(), w);
  });
}

/** The most of a budget a window's topics may take. */
const WINDOW_SHARE = 1 / 4;
/** The most of a budget what matters to them may take. */
export const CARES_SHARE = 1 / 4;

/** Sections capped at a share of the budget, so one cannot starve the sections after it. */
const SHARES = { cares: CARES_SHARE } as const satisfies Partial<Record<Section, number>>;

/** The most of a window topic's sentence a line sends: keywords, count and the examples' start. */
const WINDOW_SENTENCE = 160;
/** A window topic line at its longest: the cut sentence, then when it was last seen. */
const WINDOW_LINE = WINDOW_SENTENCE + ' (last YYYY-MM-DD)'.length;

/**
 * How many topics a window may name: as many lines as fit in `WINDOW_SHARE`. Their room is set
 * aside before packing, so this cap bounds it.
 */
const windowTopics = (budget: number) => Math.floor((budget * WINDOW_SHARE) / WINDOW_LINE);

const lastSeen = (t: NodeRow) => String(t.facts.last ?? '').slice(0, 10) || 'unknown';

/** Heaviest, then last seen, then id: weights tie often, and the cap must cut the same way. */
const heaviestThenLatest = (a: NodeRow, b: NodeRow) =>
  b.weight - a.weight ||
  String(b.facts.last ?? '').localeCompare(String(a.facts.last ?? '')) ||
  a.id.localeCompare(b.id);

/**
 * Topics nearest the question, by keywords; with a window, the heaviest whose months touch it, by
 * sentence, carrying the stored vector so the guard judges the whole topic.
 */
async function topics(
  mem: Memory,
  qvec: number[] | null,
  w: Window | undefined,
  budget: number
): Promise<Candidate[]> {
  if (w) {
    const rows = (await mem.nodes({ type: 'topic' }))
      .filter((t) => topicMeets(t.facts, w))
      .sort(heaviestThenLatest)
      .slice(0, windowTopics(budget));
    const vectors = await storedVectors(
      mem,
      rows.map((t) => t.id)
    );
    return rows.map((t) => ({
      text: `${shorten(t.text || t.label, WINDOW_SENTENCE)} (last ${lastSeen(t)})`,
      cite: cite('topic', t.id),
      vector: vectors.get(t.id) ?? null
    }));
  }
  const rows = qvec
    ? (await mem.search(qvec, { types: ['topic'], limit: 12 })).filter((t) => t.score >= RELEVANT)
    : [];
  return rows.map((t) => ({
    // A topic's label is only its first three keywords; a question can turn on any of them.
    text: `${t.tokens.length ? t.tokens.join(', ') : t.label} (last ${lastSeen(t)})`,
    cite: cite('topic', t.id)
  }));
}

/**
 * The cares lines the caller's exit hears (`EXITS[gate.exit].picture`). A care's own text passes the
 * gate before a name in it becomes a role. Held lines come back `held` to keep their numbers. What
 * the user told Uuli is read from the truth layer (`toldLines`), not here.
 */
async function pictured(gate: Gate, withText: boolean, now: Date): Promise<{ cares: Candidate[] }> {
  const hears = EXITS[gate.exit].picture;
  if (!hears) return { cares: [] };
  const rows = await listCares();
  const picture = carePicture(rows);
  const speak =
    EXITS[gate.exit].names !== 'as-noted'
      ? gate.name
      : withText
        ? null
        : await nameSpeaker().catch(() => () => undefined);
  const heard = linesFor(picture, { hears, speak });
  const own = new Map(picture.lines.map((l) => [l.id, l.text]));
  const caresKept = new Set(
    (
      await gate.keep(heard.cares.map((line) => ({ line, text: own.get(line.id) ?? line.text })))
    ).map((k) => k.line)
  );
  // In a chat each care carries its id, so change_item can mark the one they did
  // (`live/care-done.ts`); every reader hears when it was last done and whether it is due, so the
  // AI raises it only when it is.
  const idOf = (id: string) => (gate.exit === 'chat' ? `(id care:${id}) ` : '');
  const careOf = new Map(rows.map((c) => [c.id, c]));
  const cares = heard.cares.map((line): Candidate => {
    const care = careOf.get(line.id);
    const when = care ? timing(care, now) : '';
    return caresKept.has(line)
      ? { text: `${idOf(line.id)}${line.text}${when}`, cite: cite('cares', line.id) }
      : { text: '', cite: cite('cares', line.id), held: true };
  });
  return { cares };
}

/**
 * Calendar hits with the occurrence each shows, as it stands: its time after settling, and a
 * note when the user told Uuli another time, that they are not going, or a slot is open.
 */
async function settledHits(lines: Candidate[], now: Date): Promise<Candidate[]> {
  const ids = lines.flatMap((c) => (c.cite.startsWith('node:') ? [c.cite.slice(5)] : []));
  const of = await eventsOfNodes(ids, now).catch(() => new Map());
  return lines.map((c) => {
    const e = of.get(c.cite.slice(5));
    if (!e) return c;
    const note = eventNotes(e, now);
    const at = e.allDay ? '' : ` At ${clock(new Date(e.at))}.`;
    const settle = (t: string) => t.replace(/ At \d{1,2}(:\d{2})? [AP]M\./, at) + note;
    return {
      ...c,
      text: settle(c.text),
      ...(c.whole ? { whole: settle(c.whole) } : {}),
      at: e.at,
      refs: [e.ref]
    };
  });
}

/**
 * Memory nodes that say a claim the user replaced (a reveal's observation, a topic, by the handle
 * of the claim behind it): left out, so a corrected claim never reaches a prompt.
 */
export async function replacedNodes<
  N extends { id: string; type: string; label: string; tokens?: string[] }
>(nodes: N[]): Promise<Set<string>> {
  const handleOf = await handlesOfNodes(nodes.map((n) => n.id));
  const replaced = await handlesReplaced([...new Set(handleOf.values())]);
  return new Set([...handleOf].filter(([, h]) => replaced.has(h)).map(([id]) => id));
}

/** A context block's lines without their bullets. The prompt adds its own. */
const blockLines = (block: string) =>
  block
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => line.replace(/^- /, ''));

/**
 * Their buckets (the parts of their life, what each holds and uses) and where they are now, one
 * line each, so a request finds its calendar, address and money. A person in a bucket goes by
 * their People-page role, the name they picked for a bucket of their own, or their relation.
 */
async function lifeLines(now: Date): Promise<Candidate[]> {
  const buckets = (await lifeBuckets()).filter((b) => b.status !== 'dropped');
  const where = await whereNow(now);
  // Where they are goes when it says something: away from home, or beside their buckets.
  const out: Candidate[] =
    buckets.length || where.away ? [{ text: whereLine(where), cite: cite('where') }] : [];
  const speak = await nameSpeaker().catch(() => () => undefined);
  const say = (m: Member) =>
    m.kind === 'person'
      ? (speak(m.label) ?? (m.by === 'you' ? m.label : `their ${m.detail ?? 'family'}`))
      : m.label;
  for (const b of buckets) {
    const parent = b.parent ? buckets.find((x) => x.id === b.parent)?.name : undefined;
    // Its id first, for set_bucket_use (`life/picks.ts`).
    out.push({ text: `(id ${b.id}) ${bucketLine(b, say, parent)}`, cite: cite('bucket', b.id) });
    const address = addressLine(b);
    if (address) out.push({ text: address, cite: cite('bucket', `${b.id}:address`) });
  }
  return out;
}

/** Cites many lines share (a section, not one record), so the same cite is not a duplicate. */
/** One record, one line: a thing, a person, a node and a calendar line are all one node's. */
const recordKey = (c: string): string => c.replace(/^(thing|person|node|calendar):/, 'record:');

const SHARED_CITES = new Set([
  cite('list'),
  cite('day'),
  cite('apps'),
  cite('people'),
  cite('cares'),
  cite('where')
]);

/**
 * Fills a budget of its own in order: a section in `ORDERED_SECTIONS` closes at its first line that
 * does not fit, any other skips it. What it cut comes back as `Omitted`.
 */
const fill = <C extends Candidate>(lines: C[], budget: number) =>
  pack(lines, budget, () => false, {});

/** One budget's fill, for the trace, with the budget it was packed to. */
const poolFill = <C extends Candidate>(
  pool: Filled<C>['pool'],
  f: { packed: C[]; cut: Filled<C>['cut']; budget: number }
): Filled<C> => ({ pool, budget: f.budget, packed: f.packed, cut: f.cut });

/** The same lines, each with why they were gathered (`trace.ts`). */
const because =
  (why: Why) =>
  <C extends Candidate>(cs: C[]): C[] =>
    cs.map((c) => ({ ...c, why }));

/**
 * Fills the budget in order, one pass. An ordered section closes at its first line that does not
 * fit (no gaps mid-section); others skip it. A capped section closes past its cap. Room for
 * `aside` lines is reserved first, when all of it fits. Each section that lost lines gets one
 * `Omitted`.
 */
function pack<C extends Candidate>(
  lines: C[],
  budget: number,
  aside: (c: C) => boolean,
  caps: Partial<Record<Section, number>>
): { packed: C[]; omitted: Omitted[]; cut: { line: C; why: CutWhy }[]; budget: number } {
  const owed = lines.filter(aside).reduce((n, c) => n + roomOf(c), 0);
  const holds = owed <= budget;
  let reserved = holds ? owed : 0;
  const closed = new Set<Section>();
  let used = 0;
  const taken = new Map<Section, number>();
  const offered = new Map<Section, C[]>();
  const left = new Map<Section, C[]>();
  const cut: { line: C; why: CutWhy }[] = [];
  const packed = lines.filter((c) => {
    const section = sectionOf(c.cite);
    offered.set(section, [...(offered.get(section) ?? []), c]);
    const size = roomOf(c);
    const own = holds && aside(c) ? size : 0;
    const room = budget - used - (reserved - own);
    const cap = caps[section];
    const pastCap = cap !== undefined && size > cap - (taken.get(section) ?? 0);
    if (closed.has(section) || pastCap || size > room) {
      cut.push({
        line: c,
        why: closed.has(section) ? 'section-closed' : pastCap ? 'cap' : 'budget'
      });
      if (pastCap || ORDERED_SECTIONS.has(section)) closed.add(section);
      left.set(section, [...(left.get(section) ?? []), c]);
      return false;
    }
    used += size;
    reserved -= own;
    taken.set(section, (taken.get(section) ?? 0) + size);
    return true;
  });
  const omitted = [...left].flatMap(([section, cut]): Omitted[] => {
    // The list counts items, not headings.
    const grouped = (offered.get(section) ?? []).some((c) => c.under !== undefined);
    const items = (cs: C[]) => (grouped ? cs.filter((c) => c.under !== undefined) : cs);
    const of = items(offered.get(section) ?? []).length;
    const out = items(cut);
    if (!out.length) return [];
    const hours = out.flatMap((c) => (c.hour === undefined ? [] : [c.hour]));
    const under = new Map<string, number>();
    for (const c of out) if (c.under) under.set(c.under, (under.get(c.under) ?? 0) + 1);
    return [
      {
        section,
        why: 'cut',
        sent: of - out.length,
        of,
        ...(hours.length ? { hours: [hours[0], (hours[hours.length - 1] + 1) % 24] } : {}),
        ...(under.size ? { under: [...under].map(([heading, n]) => ({ heading, n })) } : {})
      }
    ];
  });
  return { packed, omitted, cut, budget };
}

/** Two lists taken in turn, the first's line first, each cite once. */
function inTurn<C extends { cite: string }>(a: C[], b: C[]): C[] {
  const seen = new Set<string>();
  const out: C[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    for (const c of [a[i], b[i]])
      if (c && !seen.has(c.cite)) {
        seen.add(c.cite);
        out.push(c);
      }
  return out;
}

/** The packed list without a heading whose items all fell to the budget. */
function withItems<C extends Candidate>(packed: C[]): C[] {
  const under = new Set(packed.flatMap((c) => (c.under ? [c.under] : [])));
  return packed.filter(
    (c) =>
      c.cite !== cite('list') || c.under || !c.text.endsWith(':') || under.has(c.text.slice(0, -1))
  );
}

/**
 * Sections that send the nearest few of many, not a record: a cut there leaves nothing out of what
 * was asked, so it is not named (the AI would say part of Uuli's memory was missing).
 */
const SAMPLED: ReadonlySet<Section> = new Set<Section>([
  'believes',
  'memory',
  'topics',
  'cares',
  'buckets',
  'ranked',
  'reveal'
]);

/** Whether a left-out section is named in the prompt: a cut from a sample is not. */
const worthSaying = (o: Omitted): boolean => o.why !== 'cut' || !SAMPLED.has(o.section);

/**
 * What memory holds for a question, in a fixed order (the `lines` list below), every line
 * through `keep` on the caller's gate, then `pack` to the budget. A time ahead, the days asked
 * about and the word-for-word passages each fill a budget of their own on top. `earlier` is a
 * chat's earlier user lines, newest first, so a follow-up still gets what they named. `context`
 * is a day pin ('day:YYYY-MM-DD'); `withText` false keeps other people's message text out, and
 * `passageText` decides the same for the passages (it follows `withText` unless given).
 */
export async function recall(
  q: RecallQuery,
  opts: {
    gate: Gate;
    now?: Date;
    context?: string | null;
    withText?: boolean;
    passageText?: boolean;
    earlier?: string[];
    /**
     * The working set: what the chat's last answer cited (`chat_messages.refs`), read again first,
     * through the truth layer, in the told budget, so a follow-up has the lines it rested on.
     */
    refs?: string[];
    /** Keep what was gathered, sent, cut and held, for a chat turn's debug trace (`trace.ts`). */
    trace?: boolean;
    /**
     * The core only, for a chat whose AI looks things up with Uuli's tools (the lean turn): what
     * they told Uuli, who their people are as the People page says, the working set and a day
     * they pinned. Nothing is chosen by the question: no search, no list, no day, no time ahead.
     */
    core?: true;
    /** Rank only evidence for this explicit lookup before filling any section's budget. */
    search?: {
      vector: number[] | null;
      signal?: AbortSignal;
      matches: Awaited<ReturnType<typeof memoryMatches>>;
      scores: Map<string, number>;
    };
  }
): Promise<Recalled> {
  const { gate } = opts;
  // A live search can expire while another request holds the database. Stop between reads
  // and before any model work, without interrupting the shared connection or the gate's ledger.
  const signal = opts.search?.signal;
  signal?.throwIfAborted();
  const core = opts.core === true;
  // The gate keeps one running count for its call; recall reports the part it held itself.
  const heldBefore = gate.withheld();
  const now = opts.now ?? new Date();
  const withText = opts.withText ?? true;
  const passageText = opts.passageText ?? withText;
  // Others' passages go only where this exit lets them out (the gate fences them); else they stay
  // out and take no room.
  const theirPassages = passageText && gate.passages;
  const question = q.question?.trim() ?? '';
  const earlier = question ? (opts.earlier ?? []).map((l) => l.trim()).filter(Boolean) : [];
  // The core reads nothing by the question, so nothing is embedded for it.
  const asked = question && !core ? [question, ...earlier] : [];
  // The window is the caller's, never read from the words. A chat's day pin is no window: it
  // brings the day itself.
  const w = q.when;
  const mem = await memory();
  const vectors = opts.search
    ? opts.search.vector
      ? [opts.search.vector]
      : []
    : await Promise.all(asked.map((line) => embedOne(line, { query: true })));
  const qvec = vectors[0] ?? null;
  // Failed readers, each named in the prompt as not read just now, so a gap never reads as "no".
  const failed: Omitted[] = [];
  const fail = (section: Section) => failed.push({ section, why: 'failed', sent: 0, of: 0 });

  // A calendar title is a hit (and picks a ranked list) only where this exit may carry it: a
  // ranked list would carry an invite's title unfenced.
  const sayable = (h: SearchHit) => maySayNode(h, gate);
  const meaning = (await nearest(mem, vectors)).filter(sayable);
  // A hit's why: its meaning score when the meaning search found it, else a word match.
  signal?.throwIfAborted();
  const scoreOf = new Map(meaning.map((h) => [h.id, h.score]));
  const hitWhy = <C extends Candidate>(cs: C[]): C[] =>
    cs.map((c) => {
      const score = scoreOf.get(c.cite.slice(c.cite.indexOf(':') + 1));
      return {
        ...c,
        why:
          score === undefined
            ? { kind: 'words' as const }
            : { kind: 'meaning' as const, score: Math.round(score * 1000) / 1000 }
      };
    });
  const words = [...new Set(asked.flatMap((l) => tokenize(l)).filter((x) => x.length >= 4))];
  // Connected search uses chat's direct matches, passed through this caller's gate and budget.
  const direct =
    opts.search?.matches ??
    (q.purpose === 'mcp:search_thoughts' && question
      ? await memoryMatches(mem, searchWords(question), qvec, RELEVANT, (p) =>
          maySend(p, gate, theirPassages)
        )
      : undefined);
  const around = interleave(
    meaning,
    words.length ? (await mem.wordNodes(words, 24, signal)).filter(sayable) : []
  );
  const found = direct
    ? interleave(direct.nodes.filter(sayable).slice(0, FOUND_NODES), around)
    : around;
  // A node that says a claim the user replaced is not sent: their word is among the told lines.
  signal?.throwIfAborted();
  const replaced = await replacedNodes(found);
  const hits = found.filter((h) => !replaced.has(h.id));
  const hitVectors = await storedVectors(
    mem,
    hits.map((h) => h.id)
  );
  // The headline as built, only its sentences whose claims all stand, marked as Uuli's guess.
  signal?.throwIfAborted();
  const headline: Candidate[] = core
    ? []
    : await headlineLine().catch((e: unknown) => {
        console.error('uuli: the headline could not be read', e);
        return [];
      });

  // The pinned day, else today in a chat: no word of the question picks a day. The chat's AI asks
  // for any other day by its date (`read_day`,
  // docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md); the user's connected AI has
  // `my_day`. Other exits get no day unless one is pinned.
  const pin = opts.context?.startsWith('day:') ? opts.context.slice(4) : null;
  // The user's today: before 4 AM it is still the day before.
  const userToday = dayOf(userDayStart(now));
  // The core sends a pinned day only: the AI reads today with `read_day` when it needs it.
  const past: PastDays | null = isDay(pin)
    ? pastDay({ day: pin }, now)
    : q.purpose === 'chat' && !core
      ? pastDay({ day: userToday }, now)
      : null;
  // The day, in a budget of its own, never more than twice the rest's. Other app time comes when
  // the chat's AI asks for it (`app_time`).
  const dayRoom = Math.min(dayBudget(q.purpose), 2 * q.budget);
  const day: Candidate[] = past
    ? (
        await pastLines(mem, past, {
          gate,
          now,
          order: false,
          withText,
          theirs: theirPassages,
          budget: dayRoom,
          near: qvec
        }).catch((e: unknown) => {
          console.error('uuli: the day could not be read', e);
          fail('day');
          return [];
        })
      ).map((l) => ({
        ...l,
        part: 'day' as const,
        why: { kind: 'window' as const, note: 'the day asked about' }
      }))
    : [];

  // A time ahead ("this weekend", "tomorrow", "Saturday"): what falls in it goes first, in a
  // budget of its own. What is left of today goes with the day and the list. Every time the
  // question names is one window. A follow-up keeps the time the newest earlier line asked about,
  // so a plan corrected ("that was last Sunday, tidy it up") still holds the week first asked for.
  // `aheadFrom` still reads the words for it: no read tool takes days ahead yet.
  const today = dayOf(now);
  const goneBy = !!past && past.days.every((d) => d < userToday);
  // The core reads no time from the words: the AI reads the calendar for the days it names.
  const timeNamed = goneBy || !question || core ? undefined : aheadFrom(question, now);
  const carried =
    question && !core ? earlier.map((line) => aheadFrom(line, now)).find((a) => !!a) : undefined;
  const asOfWhen = mergeAhead([timeNamed, carried]);
  const ahead =
    asOfWhen && past?.days.includes(userToday) && asOfWhen.to <= startOfDay(addDays(today, 1))
      ? undefined
      : asOfWhen;
  signal?.throwIfAborted();
  const coming = ahead
    ? await aheadLines(ahead, {
        now,
        gate,
        theirWords: fencesTheirs(gate, withText)
      }).catch((e: unknown) => {
        console.error('uuli: what is coming up could not be read', e);
        fail('ahead');
        return null;
      })
    : null;

  // Each item carries the other side's newest message on it, fenced, once: on its Coming up line
  // when it has one there, else on its list line. A plan then has the place and the hours its title
  // leaves out, whatever the question names (round 2b, Shape G).
  const aheadCarries = new Set((coming ?? []).flatMap((l) => l.carries ?? []));
  const onAhead = new Set(
    (coming ?? []).flatMap((l) => (l.cite.startsWith('ahead:keeper:') ? (l.refs ?? []) : []))
  );
  // The core sends no list: the AI reads it with `list_items`.
  signal?.throwIfAborted();
  const listBlock = core
    ? { rows: [] as ListRow[], held: [] as string[], heldText: [] as string[], unread: 0 }
    : await keepersContext(gate, withText, now);
  signal?.throwIfAborted();
  const listRowsNewest = fencesTheirs(gate, withText)
    ? await withTheirNewest(
        listBlock.rows,
        (id) => !onAhead.has(`item:${id}`),
        gate,
        now,
        [...day, ...(coming ?? [])].flatMap((c) => (c.theirs ?? []).map((x) => x.words))
      ).catch((e: unknown) => {
        console.error("uuli: the other side's newest words on the list could not be read", e);
        return { rows: listBlock.rows, carries: [] as string[] };
      })
    : { rows: listBlock.rows, carries: [] as string[] };
  // A message an item line carries is not said again under Coming up, the day or as a passage.
  const onLines = new Set([...aheadCarries, ...listRowsNewest.carries]);
  const dayOnce = day.filter(
    (c) => !(c.cite.startsWith('passage:') && onLines.has(c.cite.slice('passage:'.length)))
  );
  const comingOnce = (coming ?? []).filter(
    (l) =>
      !(l.cite.startsWith('ahead:passage:') && onLines.has(l.cite.slice('ahead:passage:'.length)))
  );
  const aheadCands: Candidate[] =
    ahead && coming
      ? [
          {
            text: `Today is ${aheadWhen(now, now)}. The time asked about: ${ahead.label}, ${aheadWhen(ahead.from, now)} to ${aheadWhen(new Date(ahead.to.getTime() - 1), now)}${comingOnce.length ? '' : '. Nothing on their list, their calendar or in recent messages falls in it.'}. Uuli read their calendar only in this time, so it stops at ${aheadWhen(new Date(ahead.to.getTime() - 1), now)}: never say a day outside it is clear or holds only what is here; say Uuli did not look there.`,
            cite: cite('ahead')
          },
          ...comingOnce
        ].map((l) => ({ ...l, part: 'ahead' as const, why: { kind: 'window' as const } }))
      : [];
  // Each item cites itself, so a chat's Noted line can close the one it finished.
  const asCandidates = (rows: ListRow[]): Candidate[] =>
    rows.map(({ text, under, theirs, id, mine, refs }) => ({
      text,
      cite: id ? cite('list', id) : cite('list'),
      ...(refs ? { refs } : {}),
      ...(under ? { under } : {}),
      ...(theirs ? { theirs } : {}),
      ...(mine ? { mine } : {})
    }));
  const list = asCandidates(listRowsNewest.rows);
  signal?.throwIfAborted();
  const picture = core
    ? null
    : await pictured(gate, withText, now).catch((e: unknown) => {
        console.error('uuli: the picture could not be read', e);
        fail('cares');
        return null;
      });
  // What they told Uuli, as it stands: a line they corrected is gone, their word in its place.
  signal?.throwIfAborted();
  const told: Candidate[] = EXITS[gate.exit].picture
    ? (
        await toldLines(qvec, now, EXITS[gate.exit].picture ?? 'inside', true, signal).catch(
          (e: unknown) => {
            signal?.throwIfAborted();
            console.error('uuli: what they told Uuli could not be read', e);
            fail('told');
            return [];
          }
        )
      ).map((l) => ({
        ...l,
        part: 'told' as const,
        why: { kind: 'always' as const, note: 'what they told Uuli' }
      }))
    : [];
  // The working set: what the last answer cited, read again first, in a budget of its own, so a
  // follow-up always has what the answer before rested on (a blind run, 8 Dec: the message an
  // answer cited was cut from the next one, and Uuli said it could not find it).
  const working: Candidate[] = opts.refs?.length
    ? (
        await workingLines(opts.refs, gate, withText, now).catch((e: unknown) => {
          console.error("uuli: the last answer's lines could not be read again", e);
          return [];
        })
      ).map((l) => ({ ...l, part: 'working' as const, why: { kind: 'working' as const } }))
    : [];
  // The parts of their life, so a request finds its calendar, address and money. Not over MCP.
  const lives =
    gate.exit.startsWith('mcp:') || core
      ? []
      : await lifeLines(now).catch((e: unknown) => {
          console.error('uuli: the buckets could not be read', e);
          fail('buckets');
          return [] as Candidate[];
        });
  signal?.throwIfAborted();
  // The named things and the most messaged people use the same visible entities.
  const things = core ? [] : await timeRead('recall.entities', () => mem.entityNames(signal));
  const named: string[] = [];
  for (const line of asked)
    named.push(...(await timeRead('recall.names', () => namedThings(things, line, signal))));
  signal?.throwIfAborted();
  // Read complete nodes only for the starts, rechecking visibility after the name scan.
  const starts = await aboutNodes(mem, [...new Set([...(q.about ?? []), ...named])]);
  const about = starts.filter((n) => q.about?.includes(n.id));
  // The people sheet goes with every question: it carries who each person is to the user. The
  // core sends the People page's lines alone, as the user wrote them.
  signal?.throwIfAborted();
  const folks = await timeRead('recall.people', () => people(mem, things, now, gate, core, signal));
  if (folks.failed) fail('people');
  // A coming event the question finds goes beside the day's events, with its time, so Uuli's claims
  // never crowd it out; one already under Coming up is not said twice.
  const underAhead = new Set(
    (coming ?? []).flatMap((l) => (l.cite.startsWith('ahead:node:') ? [l.cite.slice(11)] : []))
  );
  const isEvent = (h: SearchHit) => h.source === 'calendar' && h.kind === 'upcoming';
  signal?.throwIfAborted();
  const eventHits = await settledHits(
    hitLines(
      hits.filter((h) => isEvent(h) && !underAhead.has(h.id)),
      hitVectors,
      gate
    ),
    now
  );
  const otherHits = hitLines(
    hits.filter((h) => !isEvent(h)),
    hitVectors,
    gate,
    !!opts.search && gate.exit === 'live:search_memory'
  );
  signal?.throwIfAborted();
  const topicLines = core ? [] : await topics(mem, qvec, w, q.budget);
  // The list and a day ahead's calendar fill a budget of their own, so a plan always has what they
  // owe and what is on: the day's events, the day's items, the list, then any event the question found.
  const onList = (cs: Candidate[]) => cs.map((c) => ({ ...c, part: 'list' as const }));
  // What the question names gets room before Uuli's claims, so the one it asks about is sent: open
  // items, then the person's newest messages, then done and past items. Jodie, eval 13: five done
  // items with Matt took the room and his "Yep I'll get them" was cut.
  signal?.throwIfAborted();
  const walked = await walkFrom(mem, starts, now, withText, gate, signal);
  const walk = (kind: WalkKind) => walked.filter((x) => x.kind === kind).map((x) => x.line);
  const byName = because({ kind: 'named' });
  signal?.throwIfAborted();
  const lines: Candidate[] = [
    ...told,
    ...because({ kind: 'order', note: 'what matters to them' })(picture?.cares ?? []),
    ...because({ kind: 'order', note: 'their buckets' })(lives),
    ...onList([...because({ kind: 'always', note: 'their list' })(list), ...hitWhy(eventHits)]),
    ...byName(walk('item')),
    ...byName(walk('said')),
    ...byName(walk('closed')),
    // Uuli's own beliefs and ranked lists are never core: the AI finds them with `search_memory`.
    ...(core
      ? []
      : because({
          kind: 'meaning',
          note: "Uuli's claims about what the question is about, then the nearest"
        })(
          await uuliLines(
            qvec,
            about.map((n) => n.id),
            await hiddenTopics(mem),
            {
              now,
              ...(w ? { w } : {}),
              held: !!w,
              signal,
              search: !!opts.search
            }
          )
        )),
    ...byName(walk('node')),
    ...because({ kind: 'named', note: 'the question asks about people' })(folks.lines),
    ...hitWhy(otherHits),
    ...because(
      w ? { kind: 'window', note: 'topics in the time asked about' } : { kind: 'meaning' }
    )(topicLines),
    ...(core
      ? []
      : because({ kind: 'meaning', note: 'a ranked list of a kind the nearest hits share' })(
          await rankedLists(mem, meaning, now)
        ))
  ];
  // Each event and item line carries how it stands (`truth/`), so nothing here is patched by words.
  // A local reveal's headline only joins its observations: it is not said twice.
  const statements = lines.flatMap((c) => {
    const said = (c as { statement?: string }).statement;
    return said && !c.held ? [said] : [];
  });
  const candidates: Candidate[] = [
    ...lines,
    ...because({ kind: 'always', note: 'the reveal headline' })(
      headline.filter((h) => !headlineRepeats(h.text.replace(/ \(Uuli's guess\)$/, ''), statements))
    )
  ];
  // Each record once. A window topic line wins over the same topic as a hit, though it comes late.
  const seen = new Set<string>(
    (w ? topicLines : []).map((c) => c.cite.replace(/^topic:/, 'record:'))
  );
  // A thing, a person, a node and a coming event are all nodes: one record, one line. A claim
  // formed twice in the same words goes once.
  const sameWords = new Set<string>();
  // The working set is read apart and goes first; a line that repeats one of it is taken off only
  // once both are packed, so a working line cut for room never takes its copy with it.
  const workingSeen = new Set<string>();
  const repeats: Candidate[] = [];
  const workingOnce = working.filter((c) => {
    const key = recordKey(c.cite);
    if (workingSeen.has(key)) return !repeats.push(c);
    workingSeen.add(key);
    return true;
  });
  const unique = candidates.filter((c) => {
    if (SHARED_CITES.has(c.cite) || c.cite.startsWith(`${cite('ranked')}:`)) return true;
    const key = recordKey(c.cite);
    const said = c.cite.startsWith(`${cite('claim')}:`) && c.text ? c.text : null;
    if (seen.has(key) || (said && sameWords.has(said))) return !repeats.push(c);
    seen.add(key);
    if (said) sameWords.add(said);
    return true;
  });

  // Word for word: the nearest passages, in a budget of their own, so the full text adds to the
  // rest rather than crowding it out. One already under the time ahead or the day is not repeated.
  // A follow-up ("show me his message") also gets the line before's, taken in turn with its own,
  // so a passage an answer rested on is still there when they ask to see it.
  const passagesFor = (line: string, vec: number[] | null) =>
    passageLines(mem, line, vec, {
      gate,
      theirs: theirPassages,
      relevant: opts.search ? FIND_MEANING : RELEVANT,
      direct: line === question ? direct?.passages : undefined,
      nearest: line === question ? opts.search?.matches.nearest : undefined
    });
  // The core sends none: the AI reads them with `search_memory` and `read_text`.
  signal?.throwIfAborted();
  const said = await Promise.all([
    core ? [] : passagesFor(question, qvec),
    earlier[0] && !core ? passagesFor(earlier[0], vectors[1] ?? null) : []
  ])
    .then(([own, before]) =>
      inTurn(
        because({ kind: 'meaning', note: 'nearest the question, or a word match' })(own),
        because({ kind: 'meaning', note: 'nearest the line before, or a word match' })(before)
      )
    )
    .catch((e: unknown) => {
      console.error('uuli: the passages could not be read', e);
      fail('passages');
      return [];
    });
  const already = new Set([
    ...aheadCands.flatMap((c) => (c.cite.startsWith('ahead:passage:') ? [c.cite.slice(6)] : [])),
    ...[...onLines].map((id) => cite('passage', id)),
    ...dayOnce.map((c) => c.cite),
    ...unique.flatMap((c) => (c.cite.startsWith('passage:') ? [c.cite] : []))
  ]);
  const passages: Candidate[] = said
    .filter((l) => !already.has(l.cite) || !repeats.push(l))
    .map((l) => ({ ...l, part: 'passages' as const }));

  // Numbered before anything is held or cut, so a held line's number is never the next line's.
  const numbered = [...aheadCands, ...dayOnce, ...workingOnce, ...unique, ...passages].map(
    (c, i) => ({
      ...c,
      n: i + 1
    })
  );
  signal?.throwIfAborted();
  const sifted = await gate.sift(numbered.filter((c) => !c.held));
  // What was held that bears on the question: in the time asked about, or near it by meaning. The
  // rest is counted for the ledger only, so an answer never mentions a hold that has nothing to do
  // with what was asked.
  const heldRead: HeldRead[] = [
    ...listBlock.held.map((category, i) => ({ text: listBlock.heldText[i] ?? '', category })),
    ...sifted.held.map(({ line, category }) => ({
      text: line.whole ?? line.text,
      category,
      // A line with a stand-in is timed in the time asked about: Coming up, or the day asked.
      inTime: line.part === 'ahead' || line.part === 'day' || !!line.heldAs,
      vector: line.vector
    }))
  ];
  const matters = await heldMatters(heldRead, question, qvec, signal).catch((e: unknown) => {
    signal?.throwIfAborted();
    console.error('uuli: whether what was held bears on the question could not be read', e);
    return heldRead.map(() => true);
  });
  signal?.throwIfAborted();
  gate.aside(besides(heldRead, matters));
  // A held line keeps its place and its number as a stand-in: a timed one as its time (`heldAs`),
  // so a day the user's own settings hold something on is never read as free, and any other that
  // bears on the question as its kind, so it is never missing, only unnamed
  // (docs/decisions/2026-12-07_held-never-missing.md).
  const stubs: (Candidate & { n: number })[] = [];
  const unnamed = new Set<number>();
  for (const [i, { line }] of sifted.held.entries()) {
    const stub = (text: string) => {
      stubs.push({
        text,
        cite: line.cite,
        n: line.n,
        part: line.part,
        at: line.at,
        ...(line.why ? { why: line.why } : {})
      });
      unnamed.add(i);
    };
    if (line.heldAs) stub(line.heldAs);
    // An MCP answer is read by another AI as it is, with nothing put back: a timed line's time is
    // all it gets of a held thing.
    else if (matters[listBlock.held.length + i] && !gate.exit.startsWith('mcp:')) {
      const standIn = await gate.standIn(line, standInOf(line, now));
      if (standIn) stub(standIn);
    }
  }
  const allowed = [...sifted.kept, ...stubs].sort((a, b) => a.n - b.n);
  const search = opts.search;
  const ranks = new Map<number, number>();
  if (search) {
    const words = searchWords(question);
    // Cares and the reveal headline have no stored vectors. Compare their permitted text in one batch.
    const unstored = qvec
      ? allowed.filter((l) => !l.vector && (l.cite === 'reveal' || l.cite.startsWith('cares:')))
      : [];
    const vectors = await embed(
      unstored.map((l) => l.text),
      { signal }
    );
    const extra = new Map(unstored.map((l, i) => [l.n, vectors[i]]));
    const related = new Set(walked.map(({ line }) => line.cite));
    const direct = new Set(starts.map((n) => n.id));
    const nodeScores = new Map(
      meaning.filter((n) => n.score >= FIND_MEANING).map((n) => [n.id, n.score])
    );
    for (const line of allowed) {
      const key = line.cite.replace(/^(node|thing|person|topic):/, '');
      if (line.cite === 'list') continue;
      const content = line.passage
        ? [line.passage.head, line.passage.passage].join(' ')
        : [line.text, ...(line.theirs ?? []).map((w) => w.words)].join(' ');
      const vector = line.vector ?? extra.get(line.n);
      const meaning = qvec && vector ? similarity(qvec, vector) : undefined;
      const rank =
        search.matches.route === 'deep' && line.passage && search.scores.has(line.cite)
          ? search.scores.get(line.cite)!
          : Math.max(
              searchScore(words, line.whole ?? content, meaning, RELEVANT),
              search.scores.get(key) ?? search.scores.get(line.cite) ?? 0,
              nodeScores.get(key) ?? 0,
              direct.has(key) ? 1 : related.has(line.cite) ? FIND_MEANING : 0
            );

      if (rank) ranks.set(line.n, rank);
    }
    rankRevisions(question, allowed, ranks);
  }
  signal?.throwIfAborted();
  const kept = search
    ? allowed.filter((l) => ranks.has(l.n)).sort((a, b) => ranks.get(b.n)! - ranks.get(a.n)!)
    : allowed;
  const stubOf = new Map(stubs.map((s) => [s.n, s.text]));
  // Each section's held lines by category, so the AI hears what is missing and never denies it. A
  // line said as a stand-in is not missing.
  const heldIn: HeldIn[] = [
    ...listBlock.held.map((category) => ({ section: 'list' as const, category, n: 1 })),
    ...sifted.held.map(({ line, category }) => ({
      section: sectionOf(line.cite),
      category,
      n: 1
    }))
  ].filter((_, i) => matters[i] && !unnamed.has(i - listBlock.held.length));
  const asideSections = new Set<Section>(w ? ['reveal', 'topics'] : ['reveal']);
  const theRest = pack(
    kept.filter((c) => !c.part),
    q.budget,
    (c) => asideSections.has(sectionOf(c.cite)),
    { cares: q.budget * SHARES.cares }
  );
  // What they told Uuli fills a budget of its own, so the rest never squeezes it out of a chat. Never
  // more than the rest's, so a tight budget stays tight. Its first line that does not fit ends it.
  const toldRoom = Math.min(toldBudget(q.purpose), q.budget);
  const theTold = pack(
    kept.filter((c) => c.part === 'told'),
    toldRoom,
    () => false,
    { told: toldRoom }
  );
  const comingUp = fill(
    kept.filter((c) => c.part === 'ahead'),
    aheadBudget(q.purpose)
  );
  const theDay = fill(
    kept.filter((c) => c.part === 'day'),
    dayRoom
  );
  // Never more than twice the rest's, like the day: a message that only shares gets a small list.
  const theList = fill(
    kept.filter((c) => c.part === 'list'),
    Math.min(listBudget(q.purpose), 2 * q.budget)
  );
  const listed = withItems(theList.packed);
  // A passage cut for room is no gap: they are the nearest extras, not a record read in order.
  const wordForWord = fill(
    kept.filter((c) => c.part === 'passages'),
    passageBudget(q.purpose)
  );
  const theWorking = fill(
    kept.filter((c) => c.part === 'working'),
    workingBudget(q.purpose)
  );
  // A line the working set already sent is not sent twice: taken off after packing, never before.
  const sentWorking = new Set(theWorking.packed.map((c) => recordKey(c.cite)));
  const notWorking = <C extends Candidate>(cs: C[]) =>
    cs.filter((c) => SHARED_CITES.has(c.cite) || !sentWorking.has(recordKey(c.cite)));
  const sent = [
    ...comingUp.packed,
    ...theDay.packed,
    // A list heading whose items the working set sent goes with them.
    ...withItems(notWorking(listed)),
    ...theWorking.packed,
    ...notWorking(theTold.packed),
    ...notWorking(theRest.packed),
    ...notWorking(wordForWord.packed)
  ];
  return {
    evidence: sent.map(({ text, at, cite: c, label, n, theirs, passage, mine, refs }) => ({
      text,
      cite: c,
      ...(search ? { searchScore: ranks.get(n) } : {}),
      n,
      ...(refs?.length ? { refs } : {}),
      ...(at ? { at } : {}),
      ...(label ? { label } : {}),
      ...(theirs?.length ? { theirs } : {}),
      ...(passage ? { passage } : {}),
      ...(mine ? { mine } : {})
    })),
    // What the gate held during this recall only.
    withheld: heldSince(heldBefore, gate.withheld()),
    omitted: [
      ...failed,
      ...comingUp.omitted,
      ...theDay.omitted,
      ...[...theList.omitted, ...theWorking.omitted, ...theTold.omitted, ...theRest.omitted].filter(
        worthSaying
      )
    ],
    gaps: (await readGaps()).map(gapLine),
    heldIn,
    ...(opts.trace
      ? {
          trace: traceRecall({
            sent,
            fills: [
              poolFill('ahead', comingUp),
              poolFill('day', theDay),
              poolFill('list', theList),
              poolFill('working', theWorking),
              poolFill('told', theTold),
              poolFill('rest', theRest),
              poolFill('passages', wordForWord)
            ],
            unread: { list: listBlock.unread },
            repeats,
            held: [
              ...listBlock.held.map((category, i) => ({
                text: listBlock.heldText[i] ?? '',
                category
              })),
              ...sifted.held.map(({ line, category }) => ({
                text: line.whole ?? line.text,
                category,
                n: line.n,
                cite: line.cite,
                ...(stubOf.get(line.n) ? { standIn: stubOf.get(line.n) } : {})
              }))
            ]
          })
        }
      : {}),
    ...(ahead
      ? {
          ahead: { from: ahead.from.toISOString(), to: ahead.to.toISOString(), label: ahead.label }
        }
      : {})
  };
}
