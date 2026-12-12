// The truth layer's shapes (docs/decisions/2026-12-07_one-truth-layer.md): one store of claims with
// random ids, a closed list of slots with typed values, refs a press or a cite names, and text
// built from claims that says which claims each part rests on.
import type { EventId, JsonValue } from './core.ts';
import type { Day, Due } from './day.ts';
import type { Confidence } from './index.ts';

/** The slots a claim may fill. A claim with no slot is prose, held by links only. */
export const SLOTS = [
  'event.start',
  'event.place',
  'event.on',
  'event.attending',
  'item.status',
  'item.due',
  'item.owner',
  'item.summary',
  'person.relation',
  'person.name',
  'routine.when',
  'activity.state'
] as const;
export type Slot = (typeof SLOTS)[number];

/** The value each slot holds. A claim's `value` is the one its slot names. */
export interface SlotValues {
  /** A timed event's start (and end), or the day of an all-day one. */
  'event.start': { at: string; end?: string } | { day: Day };
  'event.place': { place: string };
  /** False: it is cancelled. */
  'event.on': { on: boolean };
  /** Whether the user goes. */
  'event.attending': { going: boolean };
  'item.status': { status: 'open' | 'done' | 'dismissed' | 'past' };
  /** Null: it has no date. */
  'item.due': { due: Due | null };
  /** Who does it: the user, the other side, or a person by their thing id. */
  'item.owner': { owner: 'you' | 'them' | `e:${string}` };
  /** The item in the user's terms, shown above the sender's words. */
  'item.summary': { summary: string };
  'person.relation': { relation: string };
  'person.name': { name: string };
  /**
   * Something on a rhythm: the weekdays (0 Sunday to 6 Saturday), the time on the clock (HH:MM),
   * how long, every how many weeks counted from `from`, and the days it runs between.
   */
  'routine.when': {
    weekdays: number[];
    time?: string;
    minutes?: number;
    everyWeeks?: number;
    from?: Day;
    until?: Day;
    title?: string;
  };
  /** Whether the user still does it, since when and until when. */
  'activity.state': { active: boolean; since?: Day; until?: Day };
}
export type SlotValue<S extends Slot = Slot> = SlotValues[S];

/** What a claim is about. Each is an id Uuli already has, or a slug the claim gives. */
export type SubjectId =
  | 'self'
  /** A person or thing node. */
  | `e:${string}`
  /** A list item: a keepers row. */
  | `item:${string}`
  /** One calendar occurrence: a `calendar_ahead` row. */
  | `event:${string}`
  /** A repeating calendar event: every occurrence of it. */
  | `series:${string}`
  /** Something the user does on a rhythm. */
  | `routine:${string}`
  /** Something the user does or did. */
  | `activity:${string}`
  | `topic:${string}`;

/** The subject kind each slot belongs to. A slot claim on any other subject is refused. */
export const SLOT_SUBJECTS: Readonly<Record<Slot, readonly string[]>> = {
  'event.start': ['event'],
  'event.place': ['event', 'series'],
  'event.on': ['event', 'series'],
  'event.attending': ['event', 'series'],
  'item.status': ['item'],
  'item.due': ['item'],
  'item.owner': ['item'],
  'item.summary': ['item'],
  'person.relation': ['e'],
  'person.name': ['e'],
  'routine.when': ['routine'],
  'activity.state': ['activity']
};

/** A claim's id: random, never made from its words. */
export type ClaimId = `c:${string}`;

/**
 * One fact wherever it is kept, as a press on a card or a cite names it. A part is one sentence or
 * card of built text: its rendering's key and its place, from 0.
 */
export type ClaimRef =
  | `claim:${ClaimId}`
  | `item:${string}`
  | `event:${string}`
  | `series:${string}`
  | `part:${string}#${number}`
  | `clash:${string}+${string}`;

/** How firmly the words say it: they settle it, state it in passing, guess, or ask. */
export const FORCES = ['settles', 'states', 'tentative', 'asks'] as const;
export type ClaimForce = (typeof FORCES)[number];

/**
 * How the claim was tied to its subject: by a press on a card (`exact`), by a check that found one
 * target (`sure`), or not for certain (`unsure`, which asks). No old store is carried over, so
 * there is no legacy binding.
 */
export const BOUNDS = ['exact', 'sure', 'unsure'] as const;
export type ClaimBound = (typeof BOUNDS)[number];

/**
 * Where a claim is now. `standing` holds; `superseded` was replaced; `contested` is one side of an
 * open question; `ended` stopped being true; `retired` its writer stopped forming it; `undone`
 * the user took back the action that made it.
 */
export const CLAIM_STATUSES = [
  'standing',
  'superseded',
  'contested',
  'ended',
  'retired',
  'undone'
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** Who said it: the user, a person (their thing id), the calendar, or one of Uuli's writers. */
export type ClaimSource = 'you' | `person:${string}` | 'calendar' | `uuli.${string}`;

/** Whose the stored words are, so they leave fenced when they are someone else's. */
export type WordsBy = 'you' | 'them' | 'uuli';

/** How two claims relate. Status always agrees with the live links. */
export const LINK_KINDS = ['supersedes', 'contests', 'answers', 'rests-on'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

export interface ClaimLink {
  from: ClaimId;
  to: ClaimId;
  kind: LinkKind;
}

/** One atomic statement Uuli holds, about one subject. */
export interface Claim {
  id: ClaimId;
  subject: SubjectId;
  /** Other subjects it names. */
  about: string[];
  slot: Slot | null;
  /** The slot's value (`SlotValues`); null for prose. */
  value: JsonValue | null;
  /** The claim in Uuli's words, as said to the user. */
  text: string;
  /** The words it came from, as said. */
  words: string | null;
  wordsBy: WordsBy | null;
  source: ClaimSource;
  /** The source kind its words were read from (`messages`, `calendar`), so Forget finds it. */
  origin: string | null;
  force: ClaimForce;
  bound: ClaimBound;
  status: ClaimStatus;
  /** When it was said, ISO 8601. */
  saidAt: string;
  validFrom: string | null;
  validTo: string | null;
  /** The base record's value of the slot when it was said, so a later change shows. */
  over: JsonValue | null;
  question: string | null;
  confidence: Confidence | null;
  evidence: EventId[];
  receipts: { source: string; detail: string }[];
  /**
   * The writer's own name for what it formed, so it finds its claim again run after run: a reveal or
   * Mirror finding (`finding:<uuid>`), a topic (`topic:<id>`), a headline sentence's place, a line
   * in the user's own words. Every claim of one finding shares it. Never how a correction is matched
   * to a claim by words.
   */
  handle?: string | null;
  /**
   * The writer's own keys for finding it again, never its sentence words: a topic's top keywords,
   * a finding's bucket (`bucket:<slug>`).
   */
  keys?: string[] | null;
  /** Write order, for ties. */
  seq: number;
}

/** One sentence or card of built text, and the claims it rests on. */
export interface RenderingPart {
  text: string;
  rests_on: ClaimId[];
  /** The writer's own name for the part (a chapter's id), so its screen finds it. */
  id?: string;
}

/**
 * Text built from claims: `reveal:headline`, `reveal:chapter:<id>`, `mirror:<id>`, `topic:<id>`,
 * `ready:<keeper id>`, `item:<keeper id>`. `builtSeq` is the last truth change it saw.
 */
export interface Rendering {
  key: string;
  parts: RenderingPart[];
  builtSeq: number;
  builtAt: string;
}

/** What Undo puts back for one action: ids and statuses only, never words. */
export interface TruthUndo {
  /** Claims the action added: Undo marks them undone. */
  added: ClaimId[];
  /** Claims whose status it changed, and what each was. */
  statuses: { id: ClaimId; was: ClaimStatus }[];
  links: { added: ClaimLink[]; removed: ClaimLink[] };
}

/** One thing the user (or a writer) did to what Uuli holds, for Undo. */
export interface TruthChange {
  seq: number;
  at: string;
  /** What it was, in a word: `not-right`, `chat-fix`, `clash`, `undo`. */
  action: string;
  /** Every claim it touched. */
  claims: ClaimId[];
  undo: TruthUndo;
  /** The change this one undid, for an undo. */
  undoes: number | null;
  undoneAt: string | null;
}
