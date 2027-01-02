import { available } from '@uuli/platform';
import { retireThread } from '../ai/continuity.ts';
import type { scope } from '../diagnostics.ts';
import type { PageVisit } from '#lib/chats/progress.ts';
// One chat turn's read tools: a token made for that one call, and every line the tools
// gave, numbered after the prompt's own, so the answer's check reads them as evidence. The local
// endpoint answers only while a turn is open, and only to its token.
import { createHash, randomBytes } from 'node:crypto';
import type { AccessChoice, AgentChoice } from '@uuli/contract';
import { os } from '@uuli/platform';
import type { SentLine } from '../recall/index.ts';
import { isScratchCopy, readHome } from '../homes.ts';
import { typedOf } from './consent.ts';
import type { ListTurn } from './list.ts';
import { calendarChangesOn, calendarTurn, type CalendarTurn } from './calendar-turn.ts';
import type { ToolCallTrace } from '#lib/chats/turn-trace.ts';
import type { StandIns } from '../gate/stand-ins.ts';
import type { ChangeSet } from './changes.ts';
import { installsOn } from './installs.ts';
import type { ChatMode } from '../../chats/models.ts';
import { idOf } from '../chat-models.ts';
import { sessionOf, forMode, type Session } from './session.ts';
import { writeRoots, type WriteRoot } from './write-scope.ts';
import { chatScope, othersCount, othersEntered } from './taint.ts';

/** The files and changed lines a turn may change before each further change waits for Apply. */
export const TURN_FILES = 20;
export const TURN_LINES = 2_000;

/** Said to a call whose turn has ended. */
export const ENDED = 'This question has ended.';

export interface ChatAction {
  requested?: boolean;
  approved?: 'archive_chat' | 'delete_chat';
}

/** Which tools a turn offers: each follows its own switch. */
export interface TurnTools {
  /** list_folder, read_file, search_files, repo_history: a home to read. */
  files: boolean;
  /** read_calendar: the Calendar switch. */
  calendar: boolean;
  /** search_messages: the Messages switch. */
  messages: boolean;
  /** search_mail: the Mail switch. */
  mail?: true;
  /**
   * read_page: always with the read switch; a page is got from its site only for the question
   * (docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md).
   */
  pages?: true;
  /**
   * search_history: the browsers' own history for any day, with "Searches and pages" on and a home
   * to read (docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md).
   */
  history?: true;
  /** The write tools: "Let Uuli change files when you ask" (and a home to write in). */
  writes?: true;
  /**
   * install_tool and package downloads in a work session: "Let Uuli install tools when you say
   * yes", under the write switch. docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md
   */
  installs?: true;
  /**
   * The list tools (`list.ts`): in every chat the user started, whatever the read switch says
   * (docs/decisions/2026-12-07_chat-edits-the-list.md).
   */
  list?: true;
  /** Only the list tools: the read switch is off, so nothing else on this Mac is read. */
  listOnly?: true;
  /** A Make idea can read stored context and draft in this chat only. */
  makeIdea?: true;
  /**
   * add_event, move_event, rename_event and remove_event: "Change your calendar when you ask", in a
   * chat the user started with the calendar read on
   * (docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md).
   */
  calendarChanges?: true;
}

/**
 * What a turn may change, with "Let Uuli change files when you ask" on: the chat, the folders it
 * may write in, the work session if there is one, and the turn's change set, made at its first
 * change. docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
 */
export interface WriteTurn {
  chat: string;
  answerId?: string;
  session: Session | null;
  offered?: string;
  canPreview?: boolean;
  directPush?: string;
  directCliRequest?: string;
  previewIntent?: import('./preview-intent.ts').PreviewIntent;
  cliSignal?: AbortSignal;
  credentialSignal?: AbortSignal;
  noReplay?: boolean;
  macCommand?: { signal: AbortSignal; decision: (text: string) => void };
  requestCommit?: (
    fields: Record<string, string>,
    proposal: import('./proposal.ts').CommitProposal
  ) => Promise<boolean | null>;
  requestCommands?: (command?: string) => Promise<boolean>;
  requestDownloads?: (command: string) => Promise<boolean>;
  roots: WriteRoot[];
  set: ChangeSet | null;
  /** Tell the open chat about a review card before the answer finishes. */
  onChange?: (set: ChangeSet) => void;
  lookupsAfterRead?: number;
  /**
   * The user's own typed words this turn, quoted text taken out: a change whose `because` is found
   * here is made at once (`consent.ts`).
   */
  typed: string;
  /** The files and lines changed so far. */
  files: Set<string>;
  lines: number;
  /**
   * Their Uuli Drafts folder as the AI is shown it, where a new file goes when they name no folder
   * (`draftsFolderOf` in `writes.ts`); absent when no write folder holds it.
   */
  drafts?: string;
  /** Present only while an image-capable provider is running in this turn's private folder. */
  imageHome?: string;
}

export interface LiveTurn {
  noteWords?: string;
  peerQueue?: (message?: string) => Promise<import('./lines.ts').LiveRead>;
  requestedPermissions?: Set<import('#lib/chats/permissions.ts').Permission>;
  /** A server-originated parent wakeup can only use the team coordination tools. */
  coordinating?: boolean;
  connections?: import('../connections/gateway.ts').Scope[];
  capabilityHelp?: ReadonlyMap<string, string>;
  localCoding?: boolean;
  guide?: import('../ai/chat-instructions.ts').ChatGuide;
  snapshots?: import('../chat-files.ts').ChatFile[];
  attachmentLines?: string[];
  handoff?: boolean;
  teamWorker?: import('../workflows/active.ts').Worker;
  native?: import('../ai/native-work.ts').NativeWork;
  connectedOutput?: (command: string, tail: string) => void;
  ask?: import('../ai/questions.ts').QuestionHandler;
  mode?: ChatMode;
  diagnostics?: ReturnType<typeof scope>;
  onTool?: () => void;
  onHandoff?: (terminal: boolean) => void;
  pauseIdle?: () => () => void;
  decision?: (text: string) => void;
  trackImage?: (run: string, key: string, success: boolean) => void;
  imageSlots?: number;
  showImage?: (
    bytes: Buffer,
    alt?: string,
    team?: boolean,
    staged?: (id: string) => void
  ) => boolean;
  shareUpdate?: (text: string, blocked?: boolean) => boolean;
  // Joined specialists have a separate, closed tool catalog, even in Developer Mode.
  guest?: {
    peerReads?: boolean;
    id: string;
    parentProfile: string;
    project?: string;
    check: () => Promise<AccessChoice>;
  };
  canStartChats?: boolean;
  handoffProposal?: string;
  proposalOwner?: AbortSignal;
  onTeam?: (run: string) => void;
  teamRun?: string;
  teamAccessGaps?: Map<string, { runId: string; version: number; scopeVersion: number }>;
  teamAnswerId?: string;
  devTools?: import('./dev-tools.ts').DevTools;
  pagePermit?: import('../ai/permits.ts').PermitCall;
  webModel?: string;
  /** Default for relative paths only. Null if a saved location became unavailable. */
  project?: string | null;
  chatOffers?: import('../../chats/progress.ts').ChatOffer[];
  pages?: PageVisit[];
  readonly token: string;
  readonly agent: AgentChoice;
  access: AccessChoice | null;
  readonly tools: TurnTools;
  /** The write tools, when this turn may change files; absent otherwise. */
  write?: WriteTurn;
  // Used exclusively by dev_server. Plan turns never gain write tools.
  projectPreview?: WriteTurn;
  workflowPreview?: WriteTurn;
  switches?: import('./inline-access.ts').SwitchRequests;
  /** The list tools' turn: the chat, the user's line, their own words and what changed. */
  readonly list?: ListTurn;
  /** The calendar tools' turn: the chat, the user's line, what they asked, what changed. */
  calendar?: CalendarTurn;
  /** The chat this turn answers in, when it is a chat's; null otherwise. */
  readonly chat: string | null;
  /** What the user typed this turn, as they typed it: a page they gave by its address is read. */
  readonly typed: string;
  /** Original chat line and deliberate stop, independent of the provider connection. */
  questionSource?: { line: string; stop?: AbortSignal };
  /** Only user-authored questions in this conversation can supply public search terms. */
  readonly searchQuestions: readonly string[];
  /**
   * Someone else's words had reached the AI before any tool ran: in the prompt, or earlier in
   * this chat. The turn is tainted from the start (`taint.ts`).
   */
  readonly othersBefore: boolean;
  /** How many times others' words had entered the chat when the turn opened (`othersCount`). */
  readonly othersAt: number;
  /** Fires when the call ends, so a command the AI started stops with it. */
  readonly signal: AbortSignal;
  readonly now: Date;
  /** The number the next line a tool gives takes. */
  next: number;
  /** Sequence for file versions, never a quota. */
  calls: number;
  /** A setup refresh must never repeat a side effect, even without a write session. */
  setupBlocked?: true;
  folderLookups?: number;
  /** Every line the tools gave, numbered, in order. */
  readonly lines: SentLine[];
  /**
   * The write tools that changed something this turn, in order, whatever the gate let the AI see.
   * A chat answer is not asked again once any did, since a second answer would change it twice
   * (`noRepair` in `ask.ts`).
   */
  made?: string[];
  chatAction?: ChatAction;
  afterReply?: {
    run: () => Promise<import('./lines.ts').LiveRead>;
    success: string;
    failure: string;
  };
  rebindCheckpoint?: () => Promise<void>;
  closed: boolean;
  /**
   * Hears each tool answer's lines as they leave, before the AI reads them, so tier 1 of the chat
   * check has them by the time a sentence cites one (`ask.ts`).
   */
  heard?: (lines: SentLine[]) => void | Promise<void>;
  /**
   * The chat's held things: a tool's gate makes its stand-ins here, so they swap back with the
   * answer's (`gate/stand-ins.ts`).
   */
  readonly standIns?: StandIns;
  /** Each tool call, kept only while the chat's debug switch is on (`chat/debug.ts`). */
  toolLog?: ToolCallTrace[];
}

// On globalThis, so a code reload in development does not drop a turn the AI is still using.
const open: Map<string, LiveTurn> = ((
  globalThis as { uuliLiveTurns?: Map<string, LiveTurn> }
).uuliLiveTurns ??= new Map());

const keyOf = (token: string) => createHash('sha256').update(token).digest('hex');

/** The Calendar switch, as the sources read it: the deep switch wins where both are stored. */
const calendarOn = (a: AccessChoice | null) => (a?.deep?.calendar ?? a?.sources?.calendar) === true;

/** Linux browser data is opt-in. Both choices are required to share pages with a chat. */
export function historyOn(access: AccessChoice | null): boolean {
  return (
    access?.liveReads === true &&
    access.deep?.searches === true &&
    (os === 'linux'
      ? access.sources?.browser === true && !access.privateMode && access.aiReadsText !== false
      : access.sources?.browser !== false)
  );
}

/**
 * The tools a chat offers with these choices, or null when "Let Uuli open files when you ask" is
 * not on (off, or an older setup not asked yet): the call then goes as it did before.
 */
export function liveTools(access: AccessChoice | null): TurnTools | null {
  if (access?.liveReads !== true) return null;
  // Persona homes provide their own fixtures. A native Linux profile may
  // have settings imported from another device without those readers.
  const linux = os === 'linux' && !isScratchCopy() && !process.env.UULI_SCAN_HOME;
  return {
    files: readHome() !== null,
    calendar: available('calendar') && calendarOn(access),
    messages: !linux && access.deep?.messages === true,
    ...(available('mail') && access.deep?.mail === true ? { mail: true as const } : {}),
    pages: true,
    ...(historyOn(access) && readHome() !== null ? { history: true as const } : {}),
    ...(access.liveWrites === true && readHome() !== null ? { writes: true as const } : {}),
    ...(available('live-commands') &&
    access.liveWrites === true &&
    readHome() !== null &&
    installsOn(access)
      ? { installs: true as const }
      : {})
  };
}

/** Real chats can always read stored context through registerLookups, independently of live files. */
export function turnTools(
  access: AccessChoice | null,
  chatTools: boolean,
  makeIdea = false
): TurnTools | null {
  const reads = makeIdea ? null : liveTools(access);
  if (!chatTools) return reads;
  return {
    ...(reads ?? { files: false, calendar: false, messages: false, listOnly: true }),
    list: true,
    ...(makeIdea ? { makeIdea: true as const } : {})
  };
}

/**
 * Opens a turn for one chat call, its lines numbered from `firstLine`, or null when the switch is
 * not on. Closed by `closeTurn` when the call ends, or at once when `signal` fires.
 */
export function openTurn(opts: {
  mode?: ChatMode;
  makeIdea?: boolean;
  agent: AgentChoice;
  access: AccessChoice | null;
  firstLine: number;
  now: Date;
  signal?: AbortSignal;
  /** The chat, when the call is a chat the user started: a turn may write only then. */
  chat?: string;
  /** The user's own lines this turn, read for their word on commits in a work session. */
  question?: string;
  searchQuestions?: string[];
  /** A chat's list: its tools are offered in every chat turn, the read switch on or off. */
  list?: ListTurn;
  /** The chat gate's held things, shared with each tool's gate. */
  standIns?: StandIns;
  /** Uuli's own last answer in the chat: a yes to a calendar change it offered asks for it. */
  offer?: string;
  /**
   * Someone else's words reached the AI before the turn: `chat`, earlier in this chat; `prompt`,
   * in this prompt, which counts as a new entry for the chat's tool permits.
   */
  othersBefore?: { chat: boolean; prompt: boolean };
}): LiveTurn | null {
  const tools = turnTools(opts.access, !!opts.list, opts.makeIdea);
  if (!tools) return null;
  if (opts.mode === 'plan') {
    delete tools.writes;
    delete tools.installs;
  }
  const calendar =
    opts.mode !== 'plan' &&
    opts.list &&
    opts.chat &&
    tools.calendar &&
    calendarChangesOn(opts.access)
      ? calendarTurn(opts.chat, opts.list.line, opts.question ?? '', opts.offer)
      : undefined;
  if (calendar) tools.calendarChanges = true;
  const write =
    opts.mode !== 'plan' && opts.chat && !tools.listOnly
      ? writeTurn(opts.chat, opts.access, opts.question ?? '')
      : undefined;
  if (write?.session) write.session = forMode(write.session, opts.mode, idOf(opts.agent));
  const ended = new AbortController();
  const chat = opts.chat ?? opts.list?.chat ?? null;
  // Fresh lines of others' words in the prompt are a new entry: a tool the user allowed before
  // asks again (`ai/permits.ts`).
  if (chat && opts.othersBefore?.prompt) othersEntered(chatScope(chat));
  const turn: LiveTurn = {
    token: randomBytes(32).toString('base64url'),
    agent: opts.agent,
    mode: opts.mode,
    access: opts.access,
    tools,
    ...(write ? { write } : {}),
    ...(write?.session ? { project: write.session.folder } : {}),
    ...(opts.list ? { list: opts.list } : {}),
    ...(calendar ? { calendar } : {}),
    ...(opts.standIns ? { standIns: opts.standIns } : {}),
    chat,
    typed: opts.question ?? '',
    searchQuestions: opts.searchQuestions ?? [],
    othersBefore: !!opts.othersBefore?.chat || !!opts.othersBefore?.prompt,
    othersAt: chat ? othersCount(chatScope(chat)) : 0,
    signal: ended.signal,
    now: opts.now,
    next: Math.max(1, opts.firstLine),
    calls: 0,
    lines: [],
    closed: false
  };
  open.set(keyOf(turn.token), turn);
  enders.set(turn, ended);
  if (opts.signal?.aborted) closeTurn(turn);
  else opts.signal?.addEventListener('abort', () => closeTurn(turn), { once: true });
  return turn;
}

const enders = new WeakMap<LiveTurn, AbortController>();

/**
 * The write tools for a chat's turn, or undefined when "Let Uuli change files when you ask" is not
 * on or there is no folder to write in. A commit or an install acts on the user's own words this
 * turn through the consent gate (`commit`, `installTool`); no word of theirs is read here.
 */
export function writeTurn(
  chat: string,
  access: AccessChoice | null,
  question: string
): WriteTurn | undefined {
  if (access?.liveWrites !== true || readHome() === null) return undefined;
  const session = sessionOf(chat);
  return {
    chat,
    session,
    roots: writeRoots(access, session?.folder ?? null).filter(
      (root) => !session?.worktree || root.session
    ),
    typed: typedOf(question),
    set: null,
    files: new Set(),
    lines: 0
  };
}

export function canSwitchTurn(turn: LiveTurn) {
  return (
    !turn.closed &&
    !turn.signal.aborted &&
    !turn.afterReply &&
    !turn.teamWorker &&
    !turn.coordinating &&
    !turn.teamRun &&
    !turn.guest &&
    !turn.projectPreview &&
    !turn.handoffProposal &&
    turn.mode !== 'plan' &&
    !turn.write?.files?.size &&
    !turn.write?.set
  );
}

export async function rebindTurnSession(turn: LiveTurn, session: Session, access: AccessChoice) {
  const work = turn.write!;
  work.session = forMode(session, turn.mode, idOf(turn.agent));
  work.roots = writeRoots(access, session.folder).filter((root) => root.session);
  turn.project = session.folder;
  await turn.rebindCheckpoint?.();
}

/** The open turn this bearer token belongs to, or null. */
export function turnOf(token: string): LiveTurn | null {
  if (!token) return null;
  const turn = open.get(keyOf(token));
  return turn && !turn.closed ? turn : null;
}

/** Leave time for an approval and its bounded action, then restart the silence limit. */
export async function withPausedIdle<T>(turn: LiveTurn, work: () => Promise<T>): Promise<T> {
  const resume = turn.pauseIdle?.();
  try {
    return await work();
  } finally {
    resume?.();
  }
}

/** Ends a turn: its token answers nothing from now on. */
export function closeTurn(turn: LiveTurn): void {
  turn.closed = true;
  delete turn.diagnostics;
  delete turn.onTool;
  delete turn.onHandoff;
  delete turn.pauseIdle;
  open.delete(keyOf(turn.token));
  enders.get(turn)?.abort();
}

// A private CLI card belongs to local work. Provider connectors separately
// control service reads, package credentials and preview credentials.
export function enableCredentialRequests(
  turn: LiveTurn,
  workSignal: AbortSignal,
  providerTools: boolean
) {
  const work = turn.write;
  if (
    !work ||
    (!work.canPreview && !work.session) ||
    turn.mode === 'plan' ||
    turn.tools.makeIdea ||
    work.session?.connectors === false
  )
    return;
  const signal = AbortSignal.any([workSignal, turn.signal]);
  if (os === 'darwin') work.cliSignal = signal;
  if (providerTools && work.canPreview) work.credentialSignal = signal;
}

export function closeChatTurns(chat: string) {
  retireThread(chat);
  for (const turn of open.values()) if (turn.chat === chat) closeTurn(turn);
}

/** How many turns are open now, for tests. */
export const openTurns = (): number => open.size;

/** The address Uuli's own server answers on: the app's port. */
/** The port this server answered a request on, when PORT does not say (a dev server's --port). */
let heard: string | null = null;

/** Notes the port a request came in on, so the chat's tools call this server, not another. */
export function heardOn(url: URL): void {
  if (!heard && url.port && (url.hostname === '127.0.0.1' || url.hostname === 'localhost'))
    heard = url.port;
}

/**
 * Where the chat's tools reach this server: its PORT, else the port it was asked on. Only the app
 * itself may assume 4600; a scratch or persona copy that cannot tell gets a port nothing listens
 * on, so its tools fail instead of calling the owner's own Uuli.
 */
export function localUrl(): string {
  const port =
    process.env.PORT || process.env.UULI_PORT || heard || (isScratchCopy() ? '9' : '4600');
  return `http://127.0.0.1:${port}/mcp/local`;
}
