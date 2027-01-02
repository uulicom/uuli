// The core shapes: what a source reads, what a processor learns, what recall returns. Ids and
// kinds are open strings so a plugin can add its own; a plugin writes only through `MemoryWriter`.

import type { Confidence, Due, MissedWhy } from './index.ts';

/** A value an event body may hold: JSON only, so a source could run in another process. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** `<source id>:<the source's own id>`. Reading the same thing twice gives the same id. */
export type EventId = `${string}:${string}`;

/**
 * One thing that happened, guarded before it is written. The core takes a message's text out
 * once its readers have passed it, and puts it back when the source reads it again.
 */
export interface UuliEvent {
  id: EventId;
  /** When it happened, ISO 8601. */
  at: string;
  /** When Uuli saw it, ISO 8601. */
  seen: string;
  /** The source's id. Open, so a plugin can name its own: 'uuli.git', 'acme.reading-list'. */
  source: string;
  /**
   * 'commit', 'page', 'message', 'correction', or a plugin's own. 'gone': a key this source listed
   * before is no longer there; `body.itemId` names it.
   */
  kind: string;
  /** What it names: an email address, a repo path, an app id. Read by the guard and resolver. */
  handles: string[];
  body: { [key: string]: JsonValue };
  /** The switch that allowed the read, for audit and Forget. */
  allowedBy?: string;
}

/** A yes the user gives in Settings. A switch that reads contents is off until they turn it on. */
export interface Switch {
  id: string;
  label: string;
  /** What it lets Uuli read, in plain words. */
  reads: string;
  contents: boolean;
}

/** What the core hands a source when it reads. */
export interface SourceContext {
  /** The home folder to read: the user's, or a synthetic person's. */
  home: string;
  /** The folders the user picked. */
  folders: string[];
  now: Date;
  /** The user's yeses by switch id. A contents source reads nothing unless `gatedBy.id` is true. */
  switches: Readonly<Record<string, boolean>>;
  /** Where to start next time. The core keeps it and passes it back as `since`. */
  cursor(next: string): void;
  log(line: string): void;
}

/** A `SourceContext` that can say what a read missed. Only a complete read may end anything. */
export interface ReadContext extends SourceContext {
  missed(part: string, why: MissedWhy): void;
}

/** Something on the Mac Uuli reads, turned into events. */
export interface Source {
  id: string;
  /** What it reads, in plain words, shown in Settings. */
  reads: string;
  /** The switch that gates it. Absent: names, counts and dates only, read by default. */
  gatedBy?: Switch;
  runs: 'scan' | { everyMinutes: number } | 'live';
  /** Events since a cursor the core keeps. Never writes anywhere. */
  read(ctx: SourceContext, since?: string): AsyncIterable<UuliEvent>;
}

export type ThingKind = 'person' | 'project' | 'tool' | 'place' | 'org' | 'topic';

/** Someone or something the user's events name, known by every handle it goes by. */
export interface Thing {
  id: string;
  kind: ThingKind;
  name: string;
  aliases: string[];
  handles: string[];
  /**
   * Normalised linking keys: `email:<lowercased>`, or `phone:<last ten digits>` for a handle of
   * at least seven digits. Linking only; `handles` keeps the raw ones. A person named inside a
   * group also keeps the id that name alone gave them, so a "Same person" yes still finds them.
   */
  keys?: string[];
  /** Where `name` came from: the user's Contacts card or a message, which never replaces it. */
  named?: { by: 'contacts' | 'message' };
  firstSeen: string;
  lastSeen: string;
}

/**
 * How a line Uuli shows the user stands for them: Uuli heard it, they confirmed it, they corrected
 * it, or it stopped being true.
 */
export type LineStatus = 'heard' | 'confirmed' | 'corrected' | 'ended';

/** The only way a processor changes memory. A plugin never gets a database handle. */
export interface MemoryWriter {
  /** Also finds a thing by one of its linking keys (`facts.keys`). */
  thingByHandle(handle: string): Promise<Thing | null>;
  /** The thing with this id, or null. */
  thingById(id: string): Promise<Thing | null>;
  /** Every thing with this linking key (`facts.keys`), in id order; none gives []. */
  thingsByKey(key: string): Promise<Thing[]>;
  thing(input: Omit<Thing, 'id'> & { id?: string }): Promise<string>;
  /** Deletes a thing this processor wrote, with its edges; another processor's thing stays. */
  dropThing(id: string): Promise<void>;
}

/** Reads events of the kinds it listens to and writes what they show into memory. */
export interface Processor {
  id: string;
  /** Bump it and the log replays through the new code. */
  version: number;
  /** Event kinds it reads. */
  listens: string[];
  apply(event: UuliEvent, memory: MemoryWriter): Promise<void>;
}

/** Who asks. The purpose decides what may be included. */
export type RecallPurpose = 'chat' | 'panel' | 'make' | 'mirror' | 'reveal' | `mcp:${string}`;

/** A question to memory, and how many characters the answer may take. */
export interface RecallQuery {
  question?: string;
  about?: string[];
  when?: { from?: string; to?: string };
  purpose: RecallPurpose;
  /** Characters. */
  budget: number;
}

/** One line recall gives back, with what it rests on. */
export interface RecalledEvidence {
  text: string;
  /** Absent when the line has no single date, as with a topic or the list. */
  at?: string;
  /** What it rests on: a prefixed id or a context section (`cite` in recall/prompt.ts). */
  cite: string;
}

/** What the guardrails held back, by category and count only. */
export interface Withheld {
  category: string;
  count: number;
}

export interface RecallResult {
  evidence: RecalledEvidence[];
  withheld: Withheld[];
}

export type Recall = (query: RecallQuery) => Promise<RecallResult>;

/** What the guard reads when there is no scanned item: the text and the handles it names. */
export interface GuardInput {
  text: string;
  handles?: string[];
  /** Tokens, never prose (a topic's keywords): a rule word at either end of one holds it. */
  tokens?: string[];
}

/** One tool the user's AI ran on a request: server and name, never its input or output. */
export interface ToolUse {
  /** The MCP server's name, or 'builtin' for the AI app's own tools (a shell, a file read). */
  server: string;
  tool: string;
  /** How many times the AI called it, refused and failed calls included. */
  n: number;
  /** How many of those calls finished without error. Absent on older rows. */
  done?: number;
}

import type { WorkflowAttribution } from './workflows.ts';

export interface TokenCounts {
  /** Cost explicitly reported by the provider, when available. */
  costUsd?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Total reported, including input served from cache. Missing is different from zero. */
  tokens: number | null;
  inputTokens?: number;
  outputTokens?: number;
}

export interface EgressFinish extends TokenCounts {
  ok: boolean;
  ms: number;
  toolsUsed?: ToolUse[] | null;
  /** For Codex: the counts hold this turn alone, never earlier turns of a resumed thread. */
  turnOnly?: boolean;
}

/** One request that left the Mac for an AI: how much, never the words. */
export interface EgressEntry extends TokenCounts, WorkflowAttribution {
  id: string;
  /** When it was sent, ISO 8601. */
  at: string;
  /** What the request was for: a recall purpose or another of Uuli's own uses. */
  purpose: string;
  /** Where it went: 'claude', 'codex', 'elevenlabs' or 'mcp'. */
  to: string;
  /** The AI login's profile folder, when one was picked. */
  profile: string | null;
  model: string | null;
  /** Whether the AI could use its own MCP servers and tools on this request. */
  tools: boolean;
  /** The size of what was sent. */
  bytes: number;
  withheld: Withheld[];
  /** How many lines the request drew from memory, when it drew any. */
  pieces: number | null;
  /** Null until the request finishes. */
  ok: boolean | null;
  ms: number | null;
  /**
   * The tools the AI ran, from its event stream. Empty when tools were off. Null when Uuli could
   * not tell (a Claude call with tools on whose events it did not read).
   */
  toolsUsed: ToolUse[] | null;
}

/** What is known before a request leaves. Tools used are known only after. */
export type EgressStart = Omit<
  EgressEntry,
  'id' | 'at' | 'ok' | 'ms' | keyof TokenCounts | 'toolsUsed'
> & {
  /** For ACP: the preset id, or 'custom'. Never a name, a path or an account. */
  acpAgent?: string;
};

/** An open item on the user's list: an ask, a promise, a plan or a thing to remember. */
export interface ListItem {
  id: string;
  /** Open, so a plugin's list may differ: the core passes its own kinds. */
  kind: string;
  title: string;
  who: string | null;
  /** A day for an item due on a day, an instant for one due at a time; null when it has none. */
  due: Due | null;
  committed: boolean;
  /** Found in the one-time catch-up read. A nudge leaves these alone. */
  catchup: boolean;
  /** ISO 8601: a nudge leaves it alone until then, as the user asked. Absent or null: not quiet. */
  quietUntil?: string | null;
  /** Whose words the title is: the user's, someone else's, or their AI's. Absent means unknown. */
  titleBy?: 'you' | 'them' | 'ai';
}

/**
 * A note an ability returns. `about` is a list item id; after `at`, `/api/notes` drops it. The same
 * id twice is the same note. No screen shows notes; Home's marks come from the list order.
 */
export interface Note {
  id: string;
  text: string;
  about?: string;
  /** ISO 8601. */
  at?: string;
}

/** What an ability may read. It has no way to write: what an ability can do is what this offers. */
export interface AbilityContext {
  now: Date;
  list(): Promise<ListItem[]>;
}

/** Something Uuli does on its own, on a clock. It returns its notes as they stand now. */
export interface Ability {
  id: string;
  /** Names the ability in logs and beside its notes in what `/api/notes` gives. */
  title: string;
  runs: { everyMinutes: number };
  run(ctx: AbilityContext): Promise<Note[]>;
}
