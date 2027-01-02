import { here } from '../words.ts';
import { fullTextAllowed } from '../mcp-grants.ts';
// The gate on every way out. Each call that sends what Uuli knows off the Mac opens one gate for
// its exit: sources pass `keep`, and what leaves passes `seal` (an AI request) or `sealValue` (an
// MCP answer), which judge every data line again, name people per the exit's policy, fence every
// word found in what Uuli keeps, labelled with who wrote it (the user's own too), and keep the only
// held count for the ledger row. A passage keeps its names as written.
// docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md `callAi` and `elevenSpeech` take only sealed types, and only this file can make one.
// The send exit carries only the user's own approved words, unsealed.
import type { AccessChoice, Withheld } from '@uuli/contract';
import { memory } from '@uuli/memory';
import {
  AIMED_AT_AI,
  aimedAtAi,
  fence,
  fenceable,
  fenceBody,
  KEPT_ON_MAC,
  scrubWords,
  type Mask,
  wordsRule,
  wordsTag
} from '../their-words.ts';
import type { Reader } from './audience.ts';
import {
  heldSince,
  joinWithheld,
  judgedOf,
  openMatcher,
  type Hold,
  type Judged,
  type Verdict
} from './match.ts';
import { openNamer } from './names.ts';
import { writerOf } from '../passages/part.ts';
import { MASKED, STAND_IN_RULE, StandIns, type HeldKind } from './stand-ins.ts';
import type { Exit, ExitPolicy, OutboundLine, Part, PassagePart } from './types.ts';

export { heldSince, joinWithheld };

// What each exit may carry. One line each to change.
const ASKED: ExitPolicy = {
  carries: 'data',
  names: 'as-noted',
  theirs: 'fence',
  picture: 'inside',
  calendar: false,
  passages: 'fence'
};
const ON_ITS_OWN: ExitPolicy = { ...ASKED, names: 'labels', passages: 'own' };
const ABOUT_YOU: ExitPolicy = { ...ASKED, names: 'labels', theirs: 'none', passages: 'own' };
const VOICE: ExitPolicy = { ...ABOUT_YOU, names: 'as-noted', picture: null };
const OWN_WORDS: ExitPolicy = { ...VOICE, carries: 'own' };
const CONNECTED: ExitPolicy = { ...ABOUT_YOU, names: 'labels-everywhere', picture: 'connected' };
const READS: ExitPolicy = { ...CONNECTED, picture: null };
export const FULL_TEXT_NOTICE =
  'Full text is off for this AI. Check “Let my AI read the full text” in Settings > AI providers.';
const FULL_TEXT: ExitPolicy = { ...READS, passages: 'switch' };

export const EXITS = {
  chat: ASKED,
  'commit-message': { ...ASKED, picture: null },
  'web-search': { ...ASKED, picture: null },
  'live:search_web': ASKED,
  // The chat's own policy: the check sends only lines the chat's own call already sent.
  panel: ASKED,
  // The pill's ask with a picture of the window or region the user asked about
  // (docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md).
  look: ASKED,
  make: ASKED,
  change: ASKED,
  ready: ASKED,
  // With the Calendar switch on, the sorter is shown the titles of events near its lines, so a
  // plan names its event by number (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md).
  sort: { ...ON_ITS_OWN, calendar: true },
  read: ON_ITS_OWN,
  buckets: { ...ON_ITS_OWN, theirs: 'none', picture: null },
  reveal: { ...ABOUT_YOU, passages: 'fence' },
  mirror: ABOUT_YOU,
  // Uuli's ideas: what the Mirror hears, plus calendar titles while the Calendar switch is on, so
  // a date coming can be an idea (docs/decisions/2026-12-10_uuli-suggests-what-it-could-do-next.md).
  ideas: { ...ABOUT_YOU, calendar: true },
  guide: VOICE,
  'guide-fix': VOICE,
  speech: VOICE,
  send: OWN_WORDS,
  roast: OWN_WORDS,
  'voice-list': OWN_WORDS,
  // A package's name to its registry, nothing else (docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md).
  install: OWN_WORDS,
  'remote-account': OWN_WORDS,
  'remote-session': OWN_WORDS,
  'remote-frame': OWN_WORDS,
  'remote-blob': OWN_WORDS,
  'remote-push': OWN_WORDS,
  telemetry: OWN_WORDS,
  'github-star': OWN_WORDS,
  'provider-login': OWN_WORDS,
  'provider-models': OWN_WORDS,
  'remote-ssh': OWN_WORDS,
  models: OWN_WORDS,
  'connector-upload': OWN_WORDS,
  'open-brain': OWN_WORDS,
  'service-request': OWN_WORDS,
  fetch: OWN_WORDS,
  // A page's address to its own site, nothing else.
  page: OWN_WORDS,
  // The public price file. The request carries nothing.
  'price-update': OWN_WORDS,
  'dev-judge': OWN_WORDS,
  'mcp:close_item': OWN_WORDS,
  'mcp:set_due': OWN_WORDS,
  'mcp:capture_thought': OWN_WORDS,
  'mcp:update_thought': OWN_WORDS,
  'mcp:forget_thought': OWN_WORDS,
  'mcp:who_am_i': { ...CONNECTED, calendar: true },
  'mcp:search_thoughts': { ...CONNECTED, passages: 'switch' },
  'mcp:read_text': FULL_TEXT,
  'mcp:list_thoughts': READS,
  'mcp:why_believe': READS,
  'mcp:thought_stats': READS,
  'mcp:how_i_work': CONNECTED,
  'mcp:my_rules': READS,
  'mcp:my_list': { ...CONNECTED, theirs: 'fence' },
  'mcp:list_buckets': READS,
  'mcp:explore': READS,
  'mcp:working_on': READS,
  'mcp:my_day': { ...READS, calendar: true },
  'mcp:app_time': READS,
  // A chat's read tools, during the turn the user started: the chat's own policy, file text and
  // other people's words fenced (docs/decisions/2026-12-07_a-chat-reads-the-mac-live.md). The
  // calendar tool carries titles while the Calendar switch is on, as the chat's own lines do.
  'live:list_folder': ASKED,
  'live:read_file': ASKED,
  'live:list_skills': ASKED,
  'live:use_skill': ASKED,
  'live:run_skill': ASKED,
  'live:inspect_window': ASKED,
  'live:use_control': ASKED,
  'live:search_files': ASKED,
  'live:repo_history': ASKED,
  'live:read_calendar': { ...ASKED, calendar: true },
  'live:search_messages': ASKED,
  'live:search_mail': ASKED,
  'live:uuli_help': ASKED,
  'live:search_memory': ASKED,
  'live:read_text': ASKED,
  // A page's text, fenced, aimed-at-AI lines held (docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md).
  'live:read_page': ASKED,
  // Pages and searches from the browsers' own history, page titles fenced as web text
  // (docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md).
  'live:search_history': ASKED,
  // The write tools: what changed and a run's output, under the same policy as the reads
  // (docs/decisions/2026-12-07_uuli-writes-on-the-mac.md).
  'live:edit_file': ASKED,
  'live:write_file': ASKED,
  'live:delete_file': ASKED,
  'live:move_file': ASKED,
  'live:design_file': ASKED,
  'live:finish_file': ASKED,
  'live:make_document': ASKED,
  'live:make_spreadsheet': ASKED,
  'live:convert_image': ASKED,
  'live:combine_pdf': ASKED,
  'live:offer_work_session': ASKED,
  'live:archive_chat': ASKED,
  'live:delete_chat': ASKED,
  'live:work_session': ASKED,
  'live:list_checks': ASKED,
  'live:run_check': ASKED,
  'live:inspect_git': ASKED,
  'live:run_command': ASKED,
  'live:pull_request': ASKED,
  'live:connection_tools': ASKED,
  'live:connection_call': ASKED,
  'live:read_service': ASKED,
  'live:dev_server': ASKED,
  'live:request_mac_command': ASKED,
  'live:commit': ASKED,
  'live:install_tool': ASKED,
  // The list tools: the list with ids, others' titles fenced, as the chat's own list lines go
  // (docs/decisions/2026-12-07_chat-edits-the-list.md).
  'live:list_items': ASKED,
  'live:change_item': ASKED,
  'live:add_item': ASKED,
  'live:merge_items': ASKED,
  // The rule tools: the user's own rules, by id (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
  'live:list_rules': ASKED,
  'live:make_rule': ASKED,
  'live:change_rule': ASKED,
  'live:remove_rule': ASKED,
  // The calendar tools: what one change did, the event's own title as the user's calendar shows
  // it (docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md).
  'live:add_event': ASKED,
  'live:move_event': ASKED,
  'live:rename_event': ASKED,
  'live:remove_event': ASKED,
  // The steps after a scam: the AI's answer is Uuli's own line, the policy the other chat tools have.
  'live:folder_settings': ASKED,
  'live:spawn_worker': ASKED,
  'live:message_worker': ASKED,
  'live:control_workers': ASKED,
  'live:request_access_review': ASKED,
  'live:check_workers': ASKED,
  'live:handoff_work': ASKED,
  'live:handoff_status': ASKED,
  'live:workflow_plan': ASKED,
  'live:team_message': ASKED,
  'live:report_handoff': ASKED,
  'live:report_blocker': ASKED,
  'live:reply_to_worker': ASKED,
  'live:manage_handoffs': ASKED,
  'live:escalate_to_user': ASKED,
  'live:start_chats': ASKED,
  'live:open_application': ASKED,
  'live:capability_help': ASKED,
  'live:request_permission': ASKED,
  'live:ask_question': ASKED,
  'live:show_image': ASKED,
  'live:share_update': ASKED,
  'live:scam_steps': ASKED,
  // What the user told Uuli: the answer is Uuli's own line with the user's own words in it.
  'live:note': ASKED,
  // Forget, the lines an answer rests on, and a bucket's pick: the answer is Uuli's own line.
  'live:forget': ASKED,
  'live:set_bucket_use': ASKED,
  // A day gone by and app time, asked by date: the chat's own policy, others' words fenced.
  'live:read_day': ASKED,
  'live:app_time': ASKED,
  // Earlier chats: the user's lines and Uuli's, all fenced, Uuli's as a message is (links, codes
  // and long numbers out, held when aimed at an AI) (docs/decisions/2026-12-09_a-chat-can-find-and-open-earlier-chats.md).
  'live:coordinate_chat': ASKED,
  'live:search_chats': ASKED,
  'live:read_attachment': ASKED,
  'live:read_chat': ASKED,
  // Their own AI sessions: transcript text fenced as a file's is, code and commands included
  // (docs/decisions/2026-12-23_a-chat-can-open-your-ai-sessions.md).
  'live:list_ai_sessions': ASKED,
  'live:search_ai_sessions': ASKED,
  'live:read_ai_session': ASKED,
  // A piece for the user to send is checked inside its call; the voice for one reader, the user's
  // own lines judged as they leave (docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md).
  'live:draft': ASKED,
  'live:how_they_write': ASKED
} as const satisfies Record<Exit, ExitPolicy>;

/**
 * The calls the user started that go to their own AI working for them: a chat and its tools, the
 * panel, Make something, a Change and Get it ready.
 */
const OWN_AI: ReadonlySet<Exit> = new Set<Exit>([
  'chat',
  'panel',
  'look',
  'make',
  'change',
  'ready'
]);

/** Whether an exit is a call the user started to their own AI (`OWN_AI`, or a chat's tool). */
export const ownAi = (exit: Exit): boolean => OWN_AI.has(exit) || exit.startsWith('live:');

/**
 * How the held line ends: what the AI may say of what was held, and never that it is not there. In
 * a piece it writes, what was held is left out with one line saying so, never a placeholder.
 */
export const HELD_LINE = `The omitted context was withheld from this request. Never say it does not exist or that Uuli has no record of it. When they ask for it, say the omitted context stayed on their ${here.computer}. In a message or piece you write for them, leave it out: never put a placeholder or a blank for it.`;

/** Omitted context is reported to the AI by count. */
export function heldLine(held: Withheld[], _exit?: Exit): string {
  const n = joinWithheld(held).reduce((sum, w) => sum + w.count, 0);
  return `Uuli held back ${n === 1 ? 'one line' : `${n} lines`} here. ${HELD_LINE}`;
}

/** Text a gate sealed for its exit. Only this file makes one, so nothing unsealed can be sent. */
class Sealed<E extends Exit> {
  readonly #gate: Gate<E>;
  readonly text: string;
  /** A counts-only overview is plain text, even when the caller provided a structured value. */
  readonly countsOnly?: true;
  constructor(gate: Gate<E>, text: string, countsOnly?: true) {
    this.#gate = gate;
    this.text = text;
    if (countsOnly) this.countsOnly = true;
  }
  /** The gate that sealed it: its exit is the ledger row's purpose, its count the row's. */
  get gate(): Gate<E> {
    return this.#gate;
  }
}

export type SealedText<E extends Exit = Exit> = Sealed<E>;
/**
 * A picture of the screen a gate let out, as a PNG file on this Mac. Only this file makes one, and
 * only for an approved screen look or an image attached to a chat.
 */
class Picture<E extends Exit> {
  readonly #gate: Gate<E>;
  readonly path: string;
  readonly bytes: number;
  constructor(gate: Gate<E>, path: string, bytes: number) {
    this.#gate = gate;
    this.path = path;
    this.bytes = bytes;
  }
  get gate(): Gate<E> {
    return this.#gate;
  }
}
export type SealedPicture<E extends Exit = Exit> = Picture<E>;

/** A request to an AI as it leaves: its system text and its prompt, sealed by one gate. */
export interface SealedRequest<E extends Exit = Exit> {
  readonly system: SealedText<E>;
  readonly prompt: SealedText<E>;
}

/**
 * Words in a value, by whose they are. `own`: Uuli's, never judged. `theirs`: someone else's,
 * fenced where the exit carries them, else left out, labelled with `who` when known. `yours`: the
 * user's own as memory holds them, fenced, labelled "You:" and judged as theirs are.
 */
class Words<K extends 'own' | 'theirs' | 'yours'> {
  readonly whose: K;
  readonly text: string;
  readonly who: string | undefined;
  constructor(whose: K, text: string, who?: string) {
    this.whose = whose;
    this.text = text;
    this.who = who;
  }
}

export type Own = Words<'own'>;
export type Theirs = Words<'theirs'>;
export type Yours = Words<'yours'>;

/** A calendar title someone else wrote: fenced while the gate carries calendar, else left out. */
export type Invite = Extract<Part, { theirs: string }> & { invite: true };
export const own = (s: string): Own => new Words('own', s);
export const theirs = (s: string, who?: string): Theirs => new Words('theirs', s, who);
export const yours = (s: string): Yours => new Words('yours', s);

/** What an MCP answer is made of. Every plain string is data and is judged. */
export type Value =
  | string
  | number
  | boolean
  | null
  | undefined
  | Own
  | Theirs
  | Yours
  | Invite
  | PassagePart
  | readonly Value[]
  | { readonly [key: string]: Value };

export interface Gate<E extends Exit = Exit> {
  readonly exit: E;
  /** The exit's calendar policy and the Calendar switch, read once when the gate opened. */
  readonly calendar: boolean;
  /** When false, only the current request and aggregate counts may go to the AI. */
  readonly fullText: boolean;
  /** Whether this exit can also include passages by other people. */
  readonly passages: boolean;
  /** Keeps the lines the rules let out and counts the rest. Sources call it before they pick. */
  keep<T extends OutboundLine>(lines: T[]): Promise<T[]>;
  /** As `keep`, and each held line with the category it was held under. */
  sift<T extends OutboundLine>(
    lines: T[]
  ): Promise<{ kept: T[]; held: { line: T; category: string }[] }>;
  /**
   * The request as it leaves: every data line judged again (a block left empty goes with its
   * heading), people named, others' words fenced or left out, and `heldLine` added once whenever
   * this gate has held anything.
   */
  seal(req: {
    system: Part[];
    prompt: Part[];
    /** Optional local sizes after masking and filtering, indexed like prompt. */
    promptBytes?: number[];
    currentQuestion?: string;
    answerShape?: string;
  }): Promise<SealedRequest<E>>;
  /**
   * An answer as it leaves. An object in an array is one record, judged and dropped whole; a held
   * string drops its element. Elsewhere strings are judged line by line. Invites are fenced apart.
   */
  sealValue(value: Value): Promise<SealedText<E>>;
  /**
   * A checked screen look or a user-attached image. A chat refuses the entire
   * attachment if any words read in it must be held.
   * docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md
   */
  picture(file: { path: string; bytes: number }): SealedPicture<E>;
  /** Everything this gate held back, by category: the ledger row's count, and nothing else. */
  withheld(): Withheld[];
  /**
   * Held lines gathered beside the question, not for it (`recall`'s `heldMatters`): still in
   * `withheld` for the ledger, but neither the AI's held line nor the answer says them.
   */
  aside(held: Withheld[]): void;
  /** What this gate held that an answer may say: `withheld` less what was set `aside`. */
  heldSaid(): Withheld[];
  /** The label this exit speaks for a person, as `seal` would. */
  name(person: string): string;
  /**
   * A line's stand-in when the rules hold it, else null: judged as `keep` judges it (counted once),
   * and, when held, mapped on this Mac to its real words and the rule that held it. The AI reads
   * only the stand-in (`stand-ins.ts`); `swap` puts words back in its place.
   */
  standIn(
    line: string | OutboundLine,
    thing: { kind: HeldKind; when?: string; real?: string }
  ): Promise<string | null>;
  /** The call's held things, shared with the gates of its read tools (`openGate` `standIns`). */
  readonly standIns: StandIns;
  /** Each of the call's tokens in `text` as the words `reader` may see. */
  swap(text: string, reader: Reader): string;
  /**
   * What a code, a run of 8 or more digits or a link in someone's words becomes on this exit
   * (`maskRuns` in their-words.ts): a stand-in of this call, or, on the MCP server, its kind only.
   */
  readonly mask: Mask;
}

/** The Calendar switch. The deep switch wins where both are stored, as the sources read it. */
function calendarOn(access: AccessChoice | null): boolean {
  return (access?.deep?.calendar ?? access?.sources?.calendar) === true;
}

/** A plain object shaped as an invite part. */
const isInvite = (x: Value): x is Invite =>
  x !== null &&
  typeof x === 'object' &&
  !Array.isArray(x) &&
  'invite' in x &&
  x.invite === true &&
  typeof (x as { theirs?: unknown }).theirs === 'string';

/** A plain object shaped as a passage part. */
export const isPassage = (x: unknown): x is PassagePart =>
  x !== null &&
  typeof x === 'object' &&
  !Array.isArray(x) &&
  !(x instanceof Words) &&
  typeof (x as { passage?: unknown }).passage === 'string' &&
  typeof (x as { mine?: unknown }).mine === 'boolean';

/** A passage's words as the gate judges them: its head and its text, as one line. */
export const passageJudged = (p: PassagePart): string =>
  [p.head, p.passage].filter((t) => t?.trim()).join('\n');

/** An object in an array: one record, judged whole. */
const isRecord = (x: Value): x is { readonly [key: string]: Value } =>
  x !== null &&
  typeof x === 'object' &&
  !Array.isArray(x) &&
  !(x instanceof Words) &&
  !isInvite(x) &&
  !isPassage(x);

// Tokens change a verdict, so a line judged with them never shares one judged without.
const keyOf = (j: Judged) =>
  [
    j.mine ? '\u0002' : '',
    j.text,
    ...(j.handles ?? []),
    ...(j.tokens ?? []).map((t) => `\u0001${t}`)
  ].join('\u0000');

/** A part of a value the gate leaves out. */
const GONE = Symbol('gone');

/**
 * Opens the gate for one call of `exit`, with the rules, names and Calendar switch as they are
 * now; its count is that call's ledger row. `heldBefore` joins the count only, never `heldLine`.
 */
export async function openGate<E extends Exit>(
  exit: E,
  opts: {
    heldBefore?: Withheld[];
    /** A chat's held things, so a read tool's stand-ins swap back with the answer's. */
    standIns?: StandIns;
  } = {}
): Promise<Gate<E>> {
  const policy: ExitPolicy = EXITS[exit];
  const mem = await memory();
  const [access, matcher, namer] = await Promise.all([
    mem.getSetting<AccessChoice>('access'),
    openMatcher(),
    openNamer(policy.names, exit === 'reveal')
  ]);
  const held: Withheld[] = [];
  // Held lines that were beside the question: counted for the ledger, never said.
  const besides: Withheld[] = [];
  const said = (): Withheld[] => {
    const less = new Map(joinWithheld(besides).map((w) => [w.category, w.count]));
    return joinWithheld(held).flatMap((w) => {
      const count = w.count - (less.get(w.category) ?? 0);
      return count > 0 ? [{ category: w.category, count }] : [];
    });
  };
  const fullText = await fullTextAllowed(access);
  const passagesOpen = fullText && policy.passages !== 'own';

  // A plain string in a normal request can contain an entire saved message. Start fresh.
  async function overview() {
    const { rows } = await mem.db.query<{ docs: number; messages: number; days: number }>(
      "select count(*) filter (where kind='doc')::int docs, count(*) filter (where kind='message')::int messages, count(distinct at::date)::int days from passages"
    );
    const { docs, messages, days } = rows[0];
    return (
      `Full text is turned off. Uuli holds ${docs} document passage${docs === 1 ? '' : 's'} and ` +
      `${messages} message passage${messages === 1 ? '' : 's'} across ${days} day${days === 1 ? '' : 's'}. ` +
      'Only counts are available.'
    );
  }
  // A line is judged once per gate, so a line kept by a source and sealed again counts once.
  const verdicts = new Map<string, Verdict>();
  // The rule that held each held line, by the same key, for its stand-in.
  const holdOf = new Map<string, Hold>();
  const standIns = opts.standIns ?? new StandIns();
  // Stand-ins this gate made, so its own sealed text carries the rule that explains them.
  let madeHere = 0;
  // The held lines said as stand-ins, by key: set aside from the held line once each.
  const unnamed = new Set<string>();
  // A masked code, long number or link in someone's words: a stand-in the answer swaps back to
  // the real words on the person's own screen. An MCP answer never comes back through Uuli, so
  // there it says only what kind of thing was there.
  const mask: Mask = exit.startsWith('mcp:')
    ? KEPT_ON_MAC
    : (kind, real) => {
        madeHere++;
        const shownTo = kind === 'number' ? 'all' : 'own';
        return standIns.add({ kind, real, rule: null, category: MASKED, shownTo });
      };
  // One tag per call, made only when words are fenced.
  let tag: string | null = null;

  const dataRefused = () => {
    throw new Error(`The ${exit} exit carries only Uuli's and the user's own words`);
  };

  async function judge(inputs: Judged[]): Promise<Verdict[]> {
    const fresh = [...new Map(inputs.map((j) => [keyOf(j), j])).values()].filter(
      (j) => !verdicts.has(keyOf(j))
    );
    const found = await matcher.holds(fresh);
    fresh.forEach((j, i) => {
      const h = found[i];
      verdicts.set(keyOf(j), h?.category ?? null);
      if (h) {
        holdOf.set(keyOf(j), h);
        held.push({ category: h.category, count: 1 });
      }
    });
    return inputs.map((j) => verdicts.get(keyOf(j)) ?? null);
  }

  /** Someone else's words as they leave: fenced, or left out uncounted where the exit may not. */
  async function theirWords(
    text: string,
    may: boolean,
    who?: string,
    kept?: { reading?: true; passage?: true; agentBrief?: true; workerReceipt?: true }
  ): Promise<string | null> {
    if (!may) return null;
    const [verdict] = await judge([{ text }]);
    if (verdict !== null) return null;
    // A worker can legitimately report commands or quote instructions. Unlike
    // document reading, its receipt still gets the normal link and number masks.
    const receipt = kept?.workerReceipt && exit === 'chat';
    if (!kept?.reading && !receipt && aimedAtAi(text)) {
      held.push({ category: AIMED_AT_AI, count: 1 });
      return null;
    }
    tag ??= wordsTag();
    // Managed handoffs are bounded reading. Keep the whitespace in their patches.
    // Other briefs keep the ordinary masking and instruction checks.
    const brief = kept?.agentBrief && exit === 'chat';
    // Workflow prose is bounded per field before sealing. Never cut off later stages.
    const clean = kept?.reading
      ? brief
        ? fenceBody(text)
        : fenceable(text, text.length)
      : scrubWords(text, mask, brief || receipt ? Infinity : undefined);
    // On the MCP server a person is a label inside the fence too, but never in a kept passage.
    const words =
      policy.names === 'labels-everywhere' && !kept?.reading && !kept?.passage
        ? namer.rename(clean)
        : clean;
    return `${who ? `${namer.name(who)}: ` : ''}${fence(tag, words)}`;
  }

  /** The user's own words as they leave: fenced where the exit carries data, held as theirs are. */
  async function yourWords(text: string, agentBrief?: true): Promise<string | null> {
    if (policy.carries === 'own') dataRefused();
    const words = await theirWords(text, true, undefined, { agentBrief });
    return words === null ? null : `You: ${words}`;
  }

  /**
   * A passage as one line, or null when it stays out: its words fenced whoever wrote them, its head
   * saying who did (`writerOf`). The store's `from_me` says whose it is, never the words: a message
   * the user forwarded is fenced and labelled as sent by them. Its words keep their names on every
   * exit; only the head names people as the exit does. `judged` is false inside a record judged
   * whole.
   */
  async function passageLine(p: PassagePart, judged = true): Promise<string | null> {
    if (policy.carries === 'own') dataRefused();
    if (!p.mine && !passagesOpen) return null;
    const attached =
      (exit === 'chat' || exit === 'live:read_attachment') && p.file && p.chatAttachment;
    if (judged && !attached && (await judge([{ text: passageJudged(p) }]))[0] !== null) return null;
    if ((p.message || p.web) && aimedAtAi(p.passage)) {
      held.push({ category: AIMED_AT_AI, count: 1 });
      return null;
    }
    tag ??= wordsTag();
    // Someone else's message loses its codes, long numbers and links; the user's keeps them.
    const words = fence(
      tag,
      p.message && !p.mine
        ? scrubWords(p.passage, mask)
        : fenceable(p.passage, p.passage.length, p.file || p.web || p.mine)
    );
    const head = [p.head?.trim() ? namer.rename(p.head) : null, writerOf(p, namer.name)]
      .filter(Boolean)
      .join(' · ');
    return `${p.n !== undefined ? `[${p.n}] ` : ''}[${head}] ${words}`;
  }

  /** The rule said above fenced words, in one place for `seal` and `sealValue`. */
  const fenceRules = (): string[] => (tag ? [wordsRule(tag)] : []);

  async function render(parts: Part[], sizes?: number[]): Promise<string> {
    const out: string[] = [];
    for (const p of parts) {
      const start = out.length;
      if (typeof p === 'string') {
        out.push(p);
      } else if (isPassage(p)) {
        const line = await passageLine(p);
        if (line !== null) out.push(line);
      } else if ('passages' in p) {
        const lines: string[] = [];
        for (const l of p.passages) {
          const line = await passageLine(l);
          if (line !== null) lines.push(line);
        }
        if (lines.length)
          out.push(p.heading ? `${p.heading}:\n${lines.join('\n')}` : lines.join('\n'));
      } else if ('lines' in p) {
        if (policy.carries === 'own') dataRefused();
        const said = p.lines.filter((l) => judgedOf(l).text.trim() !== '');
        const verdictOf = new Map(
          (await judge(said.map(judgedOf))).map((v, i) => [said[i], v] as const)
        );
        const lines = p.lines
          .filter((l) => (verdictOf.get(l) ?? null) === null)
          .map((l) => (typeof l === 'string' ? namer.rename(l) : namer.rename(l.text, l.people)));
        if (lines.some((l) => l.trim() !== ''))
          out.push(p.heading ? `${p.heading}:\n${lines.join('\n')}` : lines.join('\n'));
      } else if ('yours' in p) {
        const words = await yourWords(p.yours, p.agentBrief);
        if (words !== null) out.push(words);
      } else {
        const may = p.invite
          ? gate.calendar
          : p.passage || p.reading
            ? passagesOpen
            : policy.theirs === 'fence';
        const words = await theirWords(p.theirs, may, p.who, p);
        if (words !== null) out.push(words);
      }
      if (sizes) sizes.push(out.length > start ? Buffer.byteLength(out[start]) : 0);
    }
    return out.filter(Boolean).join('\n\n');
  }

  /** A record's data words, as one text: its strings at any depth, wrapped words aside. */
  const recordText = (v: Value): string[] =>
    typeof v === 'string'
      ? [v]
      : isPassage(v)
        ? [passageJudged(v)]
        : v instanceof Words || v === null || typeof v !== 'object' || isInvite(v)
          ? []
          : (Array.isArray(v) ? (v as Value[]) : Object.values(v)).flatMap(recordText);

  /**
   * One part of a value as it leaves, or `GONE`. At the top or in an object each line is judged;
   * an array element is held whole; inside a record that passed whole, it is only named (a bare
   * field judged alone is over-held by meaning).
   */
  async function sealed(v: Value, at: 'top' | 'element' | 'record'): Promise<unknown> {
    if (typeof v === 'string') {
      if (policy.carries === 'own') dataRefused();
      if (at === 'record') return namer.rename(v);
      const lines = v.split('\n');
      const verdict = await judge(lines.map(judgedOf));
      const kept = lines.filter((l, i) => verdict[i] === null || l.trim() === '');
      if (at === 'element') return kept.length === lines.length ? namer.rename(v) : GONE;
      const text = kept.map((l) => namer.rename(l)).join('\n');
      return text.trim() === '' && v.trim() !== '' ? GONE : text;
    }
    if (v instanceof Words) {
      if (v.whose === 'own') return v.text;
      if (v.whose === 'theirs')
        return (await theirWords(v.text, policy.theirs === 'fence', v.who)) ?? GONE;
      return (await yourWords(v.text)) ?? GONE;
    }
    if (isInvite(v)) return (await theirWords(v.theirs, gate.calendar, v.who)) ?? GONE;
    if (isPassage(v)) return (await passageLine(v, at !== 'record')) ?? GONE;
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      const items: unknown[] = [];
      for (const x of v as Value[]) {
        let place: 'element' | 'record' = at === 'record' ? 'record' : 'element';
        if (place === 'element' && isRecord(x)) {
          const words = recordText(x).join('\n');
          if (words.trim() !== '' && (await judge([{ text: words }]))[0] !== null) continue;
          place = 'record';
        }
        const s = await sealed(x, place);
        if (s !== GONE) items.push(s);
      }
      return items;
    }
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      const s = await sealed(x, at === 'record' ? 'record' : 'top');
      if (s !== GONE) out[k] = s;
    }
    return out;
  }

  const gate: Gate<E> = {
    exit,
    calendar: policy.calendar && calendarOn(access),
    fullText,
    passages: passagesOpen,
    async keep(lines) {
      return (await gate.sift(lines)).kept;
    },
    async sift(lines) {
      if (policy.carries === 'own') dataRefused();
      const verdict = await judge(lines.map(judgedOf));
      return {
        kept: lines.filter((_, i) => verdict[i] === null),
        held: lines.flatMap((line, i) => {
          const category = verdict[i];
          return category === null ? [] : [{ line, category }];
        })
      };
    },
    async seal(req) {
      if (!fullText) {
        const direct = exit === 'chat' || exit === 'panel';
        const question = direct ? req.currentQuestion : undefined;
        const system = question
          ? [
              'Answer only from the current question and local counts. Explain when more context is needed. You have no history or tools.',
              FULL_TEXT_NOTICE,
              req.answerShape
            ]
              .filter(Boolean)
              .join(' ')
          : '';
        return {
          system: new Sealed(gate, system),
          prompt: new Sealed(
            gate,
            question
              ? (await overview()) + '\n\nQuestion: ' + question
              : (exit === 'live:search_memory' || exit === 'live:search_history') &&
                  req.prompt.includes(FULL_TEXT_NOTICE)
                ? FULL_TEXT_NOTICE
                : ''
          )
        };
      }
      const prompt = await render(req.prompt, req.promptBytes);
      const system = [await render(req.system)];
      system.push(...fenceRules());
      const heard = said();
      if (heard.length) system.push(heldLine(heard, exit));
      if (madeHere) system.push(STAND_IN_RULE);
      await namer.saved();
      return {
        system: new Sealed(gate, system.filter(Boolean).join('\n\n')),
        prompt: new Sealed(gate, prompt)
      };
    },
    async sealValue(value) {
      if (
        (exit.startsWith('mcp:') || exit.startsWith('live:')) &&
        (!fullText || !(await fullTextAllowed(await mem.getSetting<AccessChoice>('access'))))
      )
        return new Sealed(gate, await overview(), true);
      const v = await sealed(value, 'top');
      const said = v === GONE ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2);
      await namer.saved();
      return new Sealed(
        gate,
        [...fenceRules(), ...(madeHere ? [STAND_IN_RULE] : []), said].join('\n\n')
      );
    },
    picture(file) {
      if (exit !== 'look' && !(exit === 'chat' && fullText))
        throw new Error(`The ${exit} exit carries no picture`);
      return new Picture(gate, file.path, file.bytes);
    },
    withheld: () => joinWithheld(opts.heldBefore ?? [], held),
    aside(h) {
      besides.push(...h);
    },
    heldSaid: () => said(),
    name: (person) => namer.name(person),
    standIns,
    async standIn(line, thing) {
      const j = judgedOf(line);
      const [category] = await judge([j]);
      if (category === null) return null;
      const key = keyOf(j);
      const h = holdOf.get(key);
      madeHere++;
      // Not missing, only unnamed: the AI has the stand-in, so the held line says nothing of it.
      if (!unnamed.has(key)) besides.push({ category, count: 1 });
      unnamed.add(key);
      return standIns.add({
        kind: thing.kind,
        ...(thing.when ? { when: thing.when } : {}),
        real: (thing.real ?? j.text).trim(),
        rule: h?.rule ? (matcher.rules.get(h.rule) ?? null) : null,
        category
      });
    },
    swap: (text, reader) => standIns.swap(text, reader),
    mask
  };
  return gate;
}
