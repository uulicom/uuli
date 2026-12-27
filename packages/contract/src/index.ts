// The contract every part of Uuli builds against: what a scanner returns, what the guardrails
// decide, what memory stores, what the reveal shows. Change it here first.

export type * from './core.ts';
export * from './day.ts';
export * from './truth.ts';
export * from './durable.ts';
import type { ReaderGroup } from './durable.ts';

/** Where a fact came from. Each is one scanner in @uuli/funnel. */
export type SourceKind =
  | 'apps' // installed apps, use counts, last used (Spotlight metadata)
  | 'system' // this Mac: hardware, locale, Dock
  | 'tools' // Homebrew, editor extensions, fonts, games
  | 'git' // repos and commits by the user, hours and weekdays
  | 'agents' // AI agent activity: session counts and hours, by file metadata only
  | 'browser' // domains, page titles, searches, platforms and bookmarks across the history
  | 'files' // names, dates, types and source sites in the folders the user picked
  | 'screenshots' // counts only
  | 'music' // now playing, only if the player is already running
  | 'messages' // Messages, WhatsApp and chat-app alerts: who you talk with, and topics (opt-in)
  | 'calendar' // the Mac's Calendar: kinds of time, the shape of a week, what is coming (opt-in)
  | 'mail'; // Apple Mail: who writes to you and what each mail says, Junk and Trash left out (opt-in)

export const SOURCE_KINDS: readonly SourceKind[] = [
  'apps',
  'system',
  'tools',
  'git',
  'agents',
  'browser',
  'files',
  'screenshots',
  'music',
  'messages',
  'calendar',
  'mail'
];

/** What the user ticked on the access screen. */
export interface AccessChoice {
  /** Allow Photos people metadata and on-device face previews. Independent of Full Disk Access. */
  photos?: boolean;
  /** Local memory and search only. An explicit Settings action is needed to allow external AI. */
  privateMode?: boolean;
  sources: Partial<Record<SourceKind, boolean>>;
  /** Absolute folder paths the `files` and `git` scanners may read (names only). */
  folders: string[];
  /** The AI agent that writes the reveal (layer 4). Absent: Uuli writes a plainer one locally. */
  agent?: AgentChoice;
  /** The deeper reads. Each is local; the text is kept on the Mac as passages. */
  deep?: DeepChoice;
  /**
   * Let chats and the list's Change box use the AI login's own MCP servers and tools. Off by
   * default. Background calls (the reveal, sorting messages, drafts) never get tools.
   */
  agentTools?: boolean;
  /**
   * Whether Uuli's calls load the AI app's own setup (hooks, plugins). True: they do. Absent or
   * false, the default: calls without tools leave it out, where the CLI can, so no hook of the
   * user's sees what Uuli sends. docs/decisions/2026-11-20_your-ais-tools-only-when-you-ask.md
   */
  agentOwnSetup?: boolean;
  /**
   * "Let my AI see my list": `my_list` carries what others asked, fenced with an unguessable tag,
   * and the AI may close items and set due dates, each with Undo. Off by default; off, their
   * titles stay on the Mac and the two write tools answer that it is off.
   */
  aiSeesList?: boolean;
  /**
   * "Let my AI save to Uuli": the connected AI may save, change and forget what
   * the user tells Uuli over MCP (`capture_thought`, `update_thought`, `forget_thought`), each
   * through the door, recorded in the ledger and shown in Uuli with Undo. Only true enables saving.
   */
  aiSaves?: boolean;
  /**
   * When the user answered "Uuli works best fully connected" at setup, as an ISO time: the
   * connected switches then hold what they chose there, not a default they never saw.
   * docs/decisions/2026-12-10_uuli-asks-how-connected-at-setup.md
   */
  connectedChosen?: string;
  /**
   * "Let my AI read the full text": the MCP server's search and `read_text`
   * carry the text Uuli kept (documents, pages, messages, prompts), other people's words fenced.
   * Only true enables full text. With a limited grant, share the current question and counts.
   */
  aiReadsText?: boolean;
  /**
   * "Let Uuli open files when you ask": a chat the user started may read this Mac during the turn,
   * through Uuli's own read tools (`/mcp/local`): folders, files and a repo's history in the home
   * folder and the picked folders, less fixed exclusions. A new setup writes true; absent, an
   * older setup is asked once. False: the file tools are not offered.
   * docs/decisions/2026-12-07_a-chat-reads-the-mac-live.md
   */
  liveReads?: boolean;
  /**
   * "Let Uuli change files when you ask": a chat the user started may change and create files of
   * any kind, make documents, and move and delete files in the write folders (`writeFolders`; until
   * `writeDefaults`, Documents, Desktop and Downloads too), each change waiting for Apply, and in a work
   * session optionally run the repo's checks and commands in a box. Needs `liveReads`. Off by default; absent, an older setup is asked once. False: no write tool is offered.
   * docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
   */
  liveWrites?: boolean;
  /** Independent shortcuts for eligible changes in permitted folders. Otherwise show Apply. */
  autoCreateFiles?: boolean;
  autoEditFiles?: boolean;
  /**
   * "Let Uuli install tools when you say yes", under the write switch: a chat's AI may ask to
   * install a tool through Homebrew, npm, pipx, pip or uv, and a work session's package commands
   * may download packages, each only on the user's click (Install on the card, Allow downloads on
   * the session bar), never on words in the chat. True: on. Absent or false: off, and a new setup
   * writes false. Off: no install is offered and every command stays on localhost.
   * docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md
   */
  liveInstalls?: boolean;
  /**
   * "Change your calendar when you ask": a chat the user started, with the calendar read on, may
   * add, move, rename and remove events of the user's own, at once with Undo when their own words
   * asked for it, otherwise on their one-tap Yes. Absent or true: on. False: no calendar tool.
   * docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
   */
  liveCalendar?: boolean;
  /**
   * "Let Uuli see the window when you ask": an ask from the pill takes one picture of the window
   * in front, or of a region the user marked, reads its words on this Mac and sends the picture
   * to the user's own AI for that one answer. True: on. Absent or false: off, and the pill asks
   * once, the first time a picture would help. Nothing is kept after the answer.
   * docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md
   */
  pillSees?: boolean;
  /** Ask Uuli screenshots. Missing on older profiles means protected. */
  pillMaskText?: boolean;
  pillWarmText?: boolean;
  /**
   * The write folders. Until `writeDefaults` is true, Documents, Desktop and Downloads are added to
   * them when the list is read; the first change to the list saves it whole, defaults included.
   */
  writeFolders?: WriteFolder[];
  /** True once the default write folders were saved into `writeFolders`, so a removal sticks. */
  writeDefaults?: boolean;
  /**
   * "Titles and dates only": picked folders (absolute paths, or `~/`) whose files Uuli lists by
   * name and date but never opens. The scan reads no text there, nothing of theirs is kept as a
   * passage or as the user's writing, and a chat's file tools list them but never open one.
   * docs/decisions/2026-12-07_held-never-missing.md
   */
  titlesOnly?: string[];
}

/**
 * A folder a chat may change files in. `code` holds a `.git` folder: a work session may start
 * there. `everyday` is any other: every change waits for Apply.
 */
export interface WriteFolder {
  path: string;
  kind: 'code' | 'everyday';
}

/**
 * What Uuli may read beyond names and counts. `documents`: the text of PDF, Word, Markdown and
 * plain-text files in the picked folders (the first 20 KB of each). `searches`: browser page
 * titles and search queries, guarded before clustering. `aiPrompts`: the first prompt of each of
 * the user's own Claude Code and Codex sessions (opt-in, off by default). `fullDisk`: the user
 * granted Full Disk Access, so Screen Time and Safari can be read.
 */
export interface DeepChoice {
  documents: boolean;
  searches: boolean;
  aiPrompts: boolean;
  fullDisk: boolean;
  /**
   * Messages, WhatsApp, and chat-app alerts in Notification Center. Off until turned on. Guarded,
   * clustered and kept word for word as passages on the Mac; an AI reads them for what a question
   * needs, other people's words fenced. The reveal's AI sees roles instead of names unless the
   * user lets names through on the People page.
   */
  messages?: boolean;
  /** The Mac's Calendar: event titles, times and attendee counts. Off until turned on. */
  calendar?: boolean;
  /**
   * Apple Mail: each mail's sender, subject and text, Junk and Trash left out, kept word for word
   * as passages on the Mac, other people's words fenced on every exit. Off until turned on; needs
   * Full Disk Access. docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md
   */
  mail?: boolean;
  /**
   * "Read attachments": the text of each PDF and Office file inside a mail Uuli reads, guarded and
   * kept as passages like document text. Never a picture, never Mail's attachment folder. Off until
   * turned on, asked on its own; needs `mail`. docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md
   */
  mailAttachments?: boolean;
  /** Every message the user typed to their AI apps, not only the first. Needs `aiPrompts`. */
  aiTurns?: boolean;
}

/** Every deep switch, the one list code walks when it must handle each of them. */
export const DEEP_SWITCHES = [
  'documents',
  'searches',
  'aiPrompts',
  'aiTurns',
  'fullDisk',
  'messages',
  'calendar',
  'mail',
  'mailAttachments'
] as const satisfies readonly (keyof DeepChoice)[];

// Fails the type check when `DeepChoice` gains a switch `DEEP_SWITCHES` lacks.
const allDeep: Exclude<keyof DeepChoice, (typeof DEEP_SWITCHES)[number]> extends never
  ? true
  : never = true;

export type AgentCli = 'claude' | 'codex' | 'grok' | 'agy' | 'acp' | 'ollama' | 'lmstudio';

export interface AgentChoice {
  cli: AgentCli;
  /** The profile folder (CLAUDE_CONFIG_DIR, CODEX_HOME, GROK_HOME, ~/.gemini/antigravity-cli, ~/.ollama or ~/.lmstudio). For ACP this is an opaque registration key. Absent: the CLI's default. */
  profileDir?: string;
  /** The model every call asks for unless it names its own. Absent: the CLI's default. */
  model?: string;
}

/** An agent CLI found on this Mac. */
export interface DetectedAgent {
  cli: AgentCli;
  label: string;
  version: string | null;
  path: string | null;
  profiles: { dir: string; label: string; account: string | null }[];
}

/**
 * One thing a scanner found, before any guardrail sees it. Names, counts, dates and metadata;
 * contents only in `body`, behind a deep switch.
 */
export interface RawItem {
  source: SourceKind;
  /** What it is: 'app', 'repo', 'domain', 'file', 'download-site', 'rhythm', 'tool', ... */
  kind: string;
  /** Stable within source + kind: a bundle name, a repo path, a domain. */
  key: string;
  /** Short human label: "Microsoft Edge", "tidewick", "github.com". */
  label: string;
  /** One plain sentence for embeddings and the AI. Never a secret, never a path outside ~. */
  text: string;
  /** How strongly it shows up: use count, visits, commits. 0 when not meaningful. */
  weight: number;
  /** Last activity, ISO 8601, when known. */
  at?: string;
  /** First activity, ISO 8601, when known. */
  firstAt?: string;
  /** Structured numbers, such as { commits90d: 823 }. A repo's are `RepoFacts`. */
  facts?: Record<string, string | number | boolean | null>;
  /** Lowercase words that link this item to others across sources (project names, brands). */
  tokens?: string[];
  /**
   * Longer text for local topic finding only (a document's first 20 KB, a page title, a search,
   * a prompt), on kinds 'doc', 'page', 'search', 'prompt'. Guarded and clustered on this Mac;
   * the body itself is never stored or sent.
   */
  body?: string;
}

/**
 * A repo's fact keys in reading order. The git scanner writes only these; the Memory map lists
 * them in this order because jsonb hands keys back shortest first.
 */
export const REPO_FACTS = [
  'commits90d',
  'agentCommits90d',
  'firstCommit',
  'lastCommit',
  'linesAdded90d',
  'linesRemoved90d',
  'topFolders',
  'owner',
  'host'
] as const;

/** A repo item's facts: a key `REPO_FACTS` does not name fails the type check. */
export type RepoFacts = {
  [K in (typeof REPO_FACTS)[number]]?: NonNullable<RawItem['facts']>[string];
};

/**
 * Pages, searches, documents or prompts that mean the same thing, clustered on this Mac. The AI
 * sees only its keywords, a few guarded examples and counts, and names it.
 */
export interface Topic {
  id: string;
  /** Where its members came from, and of which kinds (page, search, doc, prompt). */
  sources: SourceKind[];
  kinds: string[];
  /** How many members, and their summed weight (visits, etc.). */
  size: number;
  weight: number;
  /** The most distinctive words, most distinctive first. */
  keywords: string[];
  /** Up to five short member labels nearest its centre, already guarded. */
  examples: string[];
  /**
   * Each example label to the ISO time of its newest input, so an example is never dated by the
   * topic's `last`. Absent when no input had a date, and on older topics.
   */
  exampleLast?: Record<string, string>;
  /** Members per month ('2026-11') and per hour of day ('h00'..'h23'). */
  months: Record<string, number>;
  hours: Record<string, number>;
  first?: string;
  last?: string;
  /** Named by the AI in layer 4. */
  name?: string;
  /** The `itemId` of each member. Used while the scan runs; never stored, never sent. */
  members: string[];
}

/** Why a reader left a part unread. */
export type MissedWhy = 'timeout' | 'cap' | 'unreadable' | 'denied';

/** A part a reader could not read. `part` may hold a path or a name: screens only, no prompt. */
export interface Missed {
  part: string;
  why: MissedWhy;
}

/** Progress a scanner reports while it runs. */
export interface ScanProgress {
  source: SourceKind;
  /** 'partial': it finished but named parts it could not read, so its items are not the whole. */
  phase: 'start' | 'done' | 'partial' | 'skipped' | 'error';
  /** One short line the UI can show: "Read 1,040 file names". */
  message: string;
  count?: number;
  /** What a partial read left unread. */
  missed?: Missed[];
}

/** The guardrail categories Uuli never says out loud by default. */
export type SensitiveCategory =
  | 'money'
  | 'health'
  | 'location'
  | 'home-security'
  | 'children'
  | 'relationships'
  | 'religion'
  | 'politics'
  | 'sexuality'
  | 'career-move'
  | 'other-people'
  | 'legal'
  | 'body'
  | 'credentials';

/**
 * A rule the user controls in Settings (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). `never_say`: a topic the user's AI leaves out of
 * what it writes for the people and groups named, told to the AI in every call that writes for
 * someone; nothing is kept from the AI itself. `never_store`: Uuli's own secrets check
 * (`credentials`), which drops a matching item before memory.
 */
export interface Guardrail {
  id: string;
  kind: 'never_store' | 'never_say';
  /** The topic in the user's own words: "the card scam and the money it cost me". */
  phrase: string;
  category?: SensitiveCategory;
  builtin: boolean;
  enabled: boolean;
  /** The groups it is kept from; people by name are in `people`, who may still know in `except`. */
  groups?: ReaderGroup[];
  /** The people and places it is kept from, as the user named them ("Gary", "the library"). */
  people?: string[];
  /** Who may still know, though a group takes them in: names or groups ("Karen", "work"). */
  except?: string[];
  /** The neutral words to write in its place where it is kept out ("a family commitment"). */
  standIn?: string;
  /** Details the user said may still be said to those it is kept from. */
  maySay?: string[];
}

/**
 * Who a rule keeps something from (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
 * `others`: drafts and sends for anyone else. `work`, `family`, `clients`, `friends`: a group, its
 * members guessed from where and how they talk. `people`: the people named in `Guardrail.people`.
 * `tools`: the user's AI, in their own chats and over MCP, and other agents. `everyone`: also the
 * user's own screens.
 */
export type RuleAudience =
  'others' | 'work' | 'family' | 'clients' | 'friends' | 'people' | 'tools' | 'everyone';

export interface GuardDecision {
  action: 'keep' | 'hide' | 'drop';
  category?: SensitiveCategory | string;
  /** Which guardrail matched, when one did. */
  guardrailId?: string;
}

/** The buckets memory sorts everything into. Seeded; the user can rename them. */
export const BUCKETS = [
  { slug: 'work', name: 'Work', about: 'Companies, clients and the jobs you do' },
  {
    slug: 'projects',
    name: 'Projects',
    about: 'Things you are building: repos, products, launches'
  },
  { slug: 'ai', name: 'AI', about: 'AI agents, models and how you work with them' },
  { slug: 'tools', name: 'Tools', about: 'Software you rely on every day' },
  { slug: 'creative', name: 'Creative', about: 'Video, audio, design, writing, music you make' },
  { slug: 'making', name: 'Making', about: 'Physical making: 3D printing, CAD, hardware' },
  { slug: 'learning', name: 'Learning', about: 'Reading, courses, research, what you study' },
  { slug: 'play', name: 'Play', about: 'Games, shows, music you listen to' },
  { slug: 'people', name: 'Communication', about: 'How and where you talk to people' },
  { slug: 'rhythm', name: 'Rhythm', about: 'When you work, rest and switch' },
  { slug: 'machine', name: 'Your computer', about: 'Hardware, setup and how you keep it' },
  { slug: 'web', name: 'The web', about: 'Sites you live on' }
] as const;

export type BucketSlug = (typeof BUCKETS)[number]['slug'];

/** One piece of evidence behind a claim, in words a person can check. */
export interface Evidence {
  source: SourceKind;
  /** "823 commits in the last 90 days", "Spotlight counts 25,858 uses". */
  detail: string;
}

export type Confidence = 'high' | 'medium' | 'low';

/** A claim about the user, with its receipts. */
export interface Observation {
  id: string;
  /** One bold line: "You run at least four ventures at once." */
  claim: string;
  evidence: Evidence[];
  /** Why it is in: the category and why it is safe to say. */
  why: string;
  confidence: Confidence;
  bucket: BucketSlug;
  /** Short numbers or words the animation can feature: ["823", "602", "138"]. */
  highlights?: string[];
  /** Share of the person's attention, 0 to 1. The AI ranks by it, so a tiny detail never leads. */
  attention?: number;
  /** The chapter this observation belongs to (`Chapter.id`). */
  chapterId?: string;
  /** The claim it was kept as (`truth`), so every screen finds it by id. */
  claimId?: string;
  /**
   * What it is about, by id, from the evidence lines it cites, never from its words: a person or
   * project node, a topic node (`t:<id>`), `activity:<slug>`, `series:<id>`, `routine:<slug>`.
   * Its claim is about the same, so a correction reaches every line on the same thing.
   */
  about?: string[];
  /** It rests only on list items still open (`reveal/write.ts` `checkClaims`): Memory lists it under "Still open". */
  open?: true;
  /** The question the line asks, as the reveal's AI wrote it. A line with none asks nothing. */
  question?: RevealAsk;
}

/**
 * A reveal line's question as the AI that wrote it gave it (round 2, 5D): its words, and whether
 * Yes and No answer it (`yes_no`) or it wants their own words (`open`). No code reads its wording.
 */
export interface RevealAsk {
  text: string;
  expects: 'yes_no' | 'open';
}

/** One side of the person in the reveal; 3 to 6 observations each, strongest chapter first. */
export interface Chapter {
  id: string;
  /** Short and human: "What's on your mind", "The builder", "Game day". */
  title: string;
  /** One line under the title. */
  subtitle?: string;
  bucket?: BucketSlug;
  observationIds: string[];
  /** The chapter's share of the person's attention, 0 to 1. */
  attention?: number;
  /** The observations its subtitle or opener rests on, as the AI cited them. */
  restsOn?: string[];
}

/** What a helpful offer is about, so its "Show me" opens the right thing. */
export type HelpKind = 'large-files' | 'credential-file' | 'other';

/** One spoken line of the reveal, in order. */
export interface ScriptBeat {
  id: string;
  /** `chapter` is a title card that opens a chapter; its `chapterId` names it. */
  kind: 'open' | 'chapter' | 'observation' | 'contrast' | 'question' | 'help' | 'close';
  chapterId?: string;
  text: string;
  /** The observation this beat speaks to, so the animation can show its receipts. */
  observationId?: string;
  /**
   * A question's own answers, shown instead of "Yes" and "Not quite": the focus the
   * reveal ends on offers a few things to work on, each a short line in the user's terms.
   */
  choices?: string[];
}

/** The whole reveal: what the wow moment shows and says. */
export interface Reveal {
  /** Two sentences: who you are. */
  headline: string;
  /** For each headline sentence in order, the observations it rests on, as the AI cited them. */
  headlineRestsOn?: string[][];
  /** The user's first name, when known. */
  name?: string;
  observations: Observation[];
  /** Low-confidence guesses, asked rather than stated. */
  questions: string[];
  /** One useful thing, offered without being asked. `kind` says what "Show me" opens. */
  help?: { text: string; evidence: Evidence[]; kind?: HelpKind };
  /** What the guardrails held back, by category and count only. */
  withheld: { category: string; count: number }[];
  /** The chapters, strongest first. Older reveals have none: their observations stand alone. */
  chapters?: Chapter[];
  /**
   * The spoken script: the open, each chapter's title and its strongest one or two observations,
   * the question, the help, the close. Other observations are shown, not spoken.
   */
  script: ScriptBeat[];
  stats: {
    sources: number;
    items: number;
    ms: number;
    /** Tokens the layer-4 call used, when the agent reports it. */
    tokens?: number;
  };
  /** Which brain wrote it: 'claude', 'codex' or 'local'. */
  generatedBy: string;
  /** An AI was chosen and its call failed, so Uuli wrote this plainer reveal on its own. */
  fellBack?: true;
  /** Only a category, never the provider's output or account information. */
  claudeFailure?: 'sign-in' | 'limit';
  createdAt: string;
}

/** A node in memory: an item, an entity, a bucket or an observation. */
export interface MemoryNode {
  id: string;
  type: 'item' | 'entity' | 'bucket' | 'observation' | 'topic';
  label: string;
  bucket?: BucketSlug;
  source?: SourceKind;
  weight: number;
  hidden: boolean;
  /** The user corrected what it said: `label` is their words. */
  corrected?: true;
  /** Drawn as "Private item" until it is clicked. */
  covered?: true;
  /** The original observation when its label shows a newer deadline from the linked list item. */
  earlierSummary?: string;
  /** An observation resting only on list items still open: Memory lists it under "Still open". */
  open?: true;
}

/** A connection between two nodes. */
export interface MemoryEdge {
  from: string;
  to: string;
  /** 'in-bucket', 'mentions', 'same-entity', 'evidence', 'related'. */
  kind: string;
  weight: number;
}

/** Events the run streams to the UI while Uuli gets to know you. */
export type RunEvent =
  | { type: 'scan'; progress: ScanProgress }
  | {
      type: 'stage';
      stage: 'scan' | 'guard' | 'diff' | 'understand' | 'connect' | 'think' | 'done';
      message: string;
    }
  | { type: 'stat'; label: string; value: number }
  /** Proof of life while a long step runs: what is happening, for how long, how far. */
  | { type: 'activity'; message: string; detail?: string; elapsedMs: number }
  | { type: 'reveal'; reveal: Reveal }
  | { type: 'error'; message: string };
export type * from './workflows.ts';
