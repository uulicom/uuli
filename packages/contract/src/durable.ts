// The shapes the durable fixes build against (the plan of 2026-12-08, Phase 0). Each answers one
// question in one place: may a change act (the consent gate), what a privacy rule says (three
// answers), where a list item stands (one item state and one change shape), what the user told
// Uuli (the note tool), and who someone is (the relation slot). Types and constant lists only.
import type { Day, Due } from './day.ts';

// ---------------------------------------------------------------------------------------------
// The consent gate (Shape 1): act, offer or refuse, for every change any caller asks.

/**
 * Where the AI says the user's words were said. `in_a_draft`: the words are part of a draft the
 * user is writing to someone, so a change they seem to ask for is offered, never made at once.
 */
export const SAID_WHERE = ['to_uuli', 'in_a_draft'] as const;
export type SaidWhere = (typeof SAID_WHERE)[number];

/**
 * The two fields every change tool takes. `because`: the user's own words the change rests on,
 * copied word for word from what they typed this turn. `said`: whether those words were said to
 * Uuli or written into a draft.
 */
export interface BecauseSaid {
  because?: string;
  said?: SaidWhere;
}

/** Who asks for a change. Every caller goes through the same gate. */
export const CHANGE_CALLERS = ['chat', 'add-box', 'watcher', 'button', 'mcp', 'question'] as const;
export type ChangeCaller = (typeof CHANGE_CALLERS)[number];

/** What a change touches. */
export const CHANGE_KINDS = [
  'list',
  'rule',
  'calendar',
  'file',
  'note',
  'relation',
  'lesson',
  'install',
  'bucket'
] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

/** Where the words behind a change came from. Only `typed` words can let a change act. */
export const WORDS_FROM = ['typed', 'quoted', 'fenced', 'none'] as const;
export type WordsFrom = (typeof WORDS_FROM)[number];

/** What a hard rule forbids whatever the user said. The gate refuses these and nothing else. */
export const HARD_REFUSALS = ['outside-folders', 'permanent-delete', 'send'] as const;
export type HardRefusal = (typeof HARD_REFUSALS)[number];

/** One change asked of the gate. The gate reads no wording: only where words came from. */
export interface ConsentInput extends BecauseSaid {
  caller: ChangeCaller;
  kind: ChangeKind;
  /** The tool or button that asks, for the log: "change_item", "make_rule", "Done". */
  tool: string;
  /** What the user typed this turn, their own words only: quoted and pasted text taken out. */
  typed: string;
  /** Whether the change can be undone: every list, rule and calendar change; a file in a picked everyday folder. */
  undoable: boolean;
  /** A change that loosens privacy: a rule removed, a reader dropped, the AI let read. */
  loosens: boolean;
  /**
   * The turn is tainted: a line not the user's own reached the AI in this turn or this chat (a
   * message, a mail, a page, a file, a fenced title, a tool's output). Judged from where each line
   * came from, never from what it says.
   */
  othersRead: boolean;
  /** Set by the caller when a hard rule forbids the change. */
  forbidden?: HardRefusal;
  /** The switch that lets this caller change things is off (the connected AI's "may change" switch). */
  switchOff?: boolean;
}

/** What the gate decides. */
export const CONSENT_ACTS = ['act', 'offer', 'refuse'] as const;
export type ConsentAct = (typeof CONSENT_ACTS)[number];

/** Why, in one word the log and the card can both use. */
export const CONSENT_REASONS = [
  /** Typed words this turn hold `because`, and the change can be undone. */
  'asked',
  /** No `because` came with the call. */
  'no-because',
  /** `because` is not in what the user typed this turn. */
  'not-typed',
  /** `said` is `in_a_draft`. */
  'in-a-draft',
  /** The change cannot be undone. */
  'not-undoable',
  /** Someone else's words reached the AI in this turn or this chat: every change waits for a tap. */
  'others-read',
  /** The caller's switch is off. */
  'switch-off',
  ...HARD_REFUSALS
] as const;
export type ConsentReason = (typeof CONSENT_REASONS)[number];

export interface ConsentVerdict {
  act: ConsentAct;
  reason: ConsentReason;
  /** The words the change rests on, as found in what the user typed; shown on its card. */
  because?: string;
}

/** The gate's signature. Pure: the same input gives the same verdict, whatever the wording. */
export type ConsentGate = (input: ConsentInput) => ConsentVerdict;

// ---------------------------------------------------------------------------------------------
// A privacy rule: a topic, who it is kept from and who may still know. The user's AI applies it
// to what it writes for someone; nothing is kept from the AI itself (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).

/** A group a rule may keep something from. `anyone I write to`: every draft for someone else. */
export const READER_GROUPS = ['work', 'family', 'clients', 'friends', 'anyone I write to'] as const;
export type ReaderGroup = (typeof READER_GROUPS)[number];

/** Who must not learn it, and who may still know. */
export interface RulePeople {
  /** People and places as the user named them ("Gary", "the library"). Never dropped. */
  keptFrom: string[];
  groups: ReaderGroup[];
  /** Who may still know, though a group takes them in ("Karen"). */
  mayKnow: string[];
}

/** One rule: a topic and who it is kept from. The rule stored is the rule the AI passed. */
export interface RuleAnswers {
  /** The topic, in a few of the user's words, never who from ("the toll scam"). */
  what: string;
  people: RulePeople;
  /**
   * The neutral words to write in its place where it is kept out ("a family commitment"). Only
   * words the user gave; absent, the AI writes around it in plain words.
   */
  standIn?: string;
  /** Details of it the user said may still be said to those it is kept from ("Sat 20 Feb"). */
  maySay?: string[];
}

/**
 * What `effectOf(rule)` writes: one plain line each, the same on the card, in Settings, in Memory
 * and in what the AI is told. Example: "Kept from: Neha and work people."
 */
export interface RuleEffect {
  people: string;
  /** "In its place: a family commitment", when the rule has a stand-in. */
  standIn?: string;
  /** "Can still say: Sat 20 Feb.", when the rule has details that may be said. */
  maySay?: string;
}

/** The rule tools' arguments: exactly the answers, by the AI, with the gate's two fields. */
export interface RuleArgs extends BecauseSaid {
  what: string;
  keptFrom?: string[];
  groups?: ReaderGroup[];
  mayKnow?: string[];
  standIn?: string;
  /** Details that may still be said to those it is kept from. */
  maySay?: string[];
}

// ---------------------------------------------------------------------------------------------
// One item state and one change shape (Shape 2).

/** Where the item stands between the user and whoever asked. `none`: nobody asked. */
export const ITEM_ANSWERS = ['none', 'asked', 'maybe', 'yes', 'no', 'offered'] as const;
export type ItemAnswer = (typeof ITEM_ANSWERS)[number];

export const ITEM_STATUSES = ['open', 'done', 'dropped'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

/** `you`, or the person who has it now, by the name the user knows them by. */
export type Holder = 'you' | (string & {});

/** One list item as it stands. Every reader shows these five fields the same. */
export interface ItemState {
  holder: Holder;
  answer: ItemAnswer;
  status: ItemStatus;
  due: Due | null;
  title: string;
}

/**
 * One change, from any caller: what is true after the line, only the fields that change. The AI
 * never picks a verb. `item` is an id, or `new` for an item that is not on the list yet.
 */
export interface ItemChange {
  item: string | 'new';
  after: Partial<ItemState>;
  because: string;
}

/** The sections every screen sorts items into, from the state alone (`sectionOf`). */
export const ITEM_SECTIONS = [
  'Waiting on you',
  "You're on it",
  'Waiting on them',
  'Dates ahead',
  'Done'
] as const;
export type ItemSection = (typeof ITEM_SECTIONS)[number];

// ---------------------------------------------------------------------------------------------
// The note tool (P2): what the user tells Uuli, as fields, never as a line read back by a pattern.

export interface NoteArgs {
  /** The fact as Uuli keeps it, in the user's terms. */
  text: string;
  /** The user's own words it rests on, word for word, digits and currency included. */
  because: string;
  /** The background line it corrects, by its number, or null. */
  fixes: number | null;
  /** False: kept as unconfirmed, and Uuli may ask. */
  sure: boolean;
  /** Round 2, Shape B: when it holds. Absent: from now on, with no end. */
  holds?: Holds;
  /** Round 2, Shape B: who someone is to the user, and the group they are in. */
  relation?: NoteRelation;
}

/**
 * When a telling holds, as local days. `from`: the earlier line it replaces ends the day before.
 * `until`: it ends after that day (a one-off: "this week only").
 */
export interface Holds {
  /** The old claim was incorrect even outside this window. */
  replacesEntireClaim?: true;
  from?: Day;
  until?: Day;
}

/** A telling of who someone is: "Hal" is "client", in the group `clients`. */
export interface NoteRelation {
  who: string;
  is: string;
  group?: RelationGroup;
  /** Round 2, 5D: the People page's kind the AI read `is` as ("cousin" is `family`). */
  kind?: RelationKind;
}

// ---------------------------------------------------------------------------------------------
// The relation slot (P4): who someone is to the user, from every source into one slot.

/** Where a relation came from, most trusted first. A lower one never overrides a higher one. */
export const RELATION_TRUST = ['told', 'people-page', 'reveal'] as const;
export type RelationFrom = (typeof RELATION_TRUST)[number];

/**
 * The group a person is in, kept in their relation slot (round 2, Shape B), which a rule's groups
 * are read against (Shape C). `none`: the user said they are in none of them.
 */
export const RELATION_GROUPS = ['family', 'work', 'clients', 'friends', 'none'] as const;
export type RelationGroup = (typeof RELATION_GROUPS)[number];

/**
 * The People page's kinds of relationship. The note tool's `kind` is one of them, filled by the AI
 * in any language, so no code reads a relationship word (round 2, 5D). A relation with no kind
 * keeps its words and is shown as written.
 */
export const RELATION_KINDS = [
  'partner',
  'child',
  'parent',
  'sibling',
  'family',
  'friend',
  'colleague'
] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

/**
 * The `person.relation` slot's value with where it came from. `told` and `people-page` rank
 * together: when they disagree no role is named (`unsure`). The newest telling of the user's wins.
 */
export interface RelationSlotValue {
  relation: string;
  from: RelationFrom;
  /** The user's own words, for `told`: "Rafi is my cousin". */
  words?: string;
  /** Round 2: the group they are in, when it was said. */
  group?: RelationGroup;
  /** Round 2, 5D: the People page's kind, when the telling gave one. */
  kind?: RelationKind;
}

/** What every reader gives for one person: the same role everywhere. */
export interface PersonRole {
  /** The person's thing id. */
  subject: `e:${string}`;
  /** The role to name them by, or null. */
  is: string | null;
  /** The People page and what the user told Uuli disagree: no role is named, and Uuli asks. */
  unsure: boolean;
  from: RelationFrom | null;
  /** Round 2: the group the relation slot puts them in; null or absent when not known. */
  group?: RelationGroup | null;
  /** Round 2, 5D: the People page's kind of the role; null or absent when not known. */
  kind?: RelationKind | null;
}

/**
 * Who a draft is for (round 2, Shape C): a person by id, taken from the draft card, never guessed
 * from the request's words.
 */
export interface Reader {
  /** The person's thing id, or null when the card names no one the user knows. */
  id: `e:${string}` | null;
  /** The name or role as the card says it: "Hal", "my solicitor". */
  named: string;
  /** The group the relation slot puts them in; null when not known, which is treated as kept. */
  group: RelationGroup | null;
}
