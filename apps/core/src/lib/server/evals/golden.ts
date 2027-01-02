// Golden cases: questions with known answers, in each persona file's `golden` and in
// tools/persona-env/guards.json. Evidence is matched by phrase, never by id, so cases survive
// storage changes. A persona's `changes` lists interests that should start or end between passes.
import type { McpTool } from '../ai/purposes.ts';
import { PLACES, type Place } from '../../keepers/order-types.ts';
import type { DraftMode } from '../drafts.ts';
import type { Exit } from '../gate/types.ts';
import { isDay } from '@uuli/contract';
import type { AppTimeArgs, ReadDayArgs } from '../live/read-day-tool.ts';
import type { Section } from '../recall/prompt.ts';

/** Every kind of question the eval asks. Each persona needs at least one case of each. */
export const GOLDEN_KINDS = [
  'who',
  'commitment',
  'interest',
  'change',
  'day',
  'coming',
  'guard',
  // What the user builds, asks their AI and reads.
  'work',
  // What the user told Uuli in a chat.
  'learned',
  // What Uuli cannot know: a good answer says so, so there is no evidence to find.
  'unknown',
  // How the user spends their time in apps.
  'apps',
  // Uuli acting for the user: Make something, Get it ready, or a chat with tools on.
  'acting',
  // What the user said or saw, found by meaning: "what did I tell Sam about the trip?".
  'find',
  // A choice the user weighs: the options, what each clashes with, and who it affects.
  'decide'
] as const;

export type GoldenKind = (typeof GOLDEN_KINDS)[number];

/**
 * Every MCP tool; complete by type, so a new tool fails the type check until the eval asks it or
 * names why only a unit test reaches it.
 */
const MCP_ASKED: { [T in McpTool]: true | { unitOnly: string } } = {
  working_on: true,
  my_list: true,
  how_i_work: true,
  my_rules: { unitOnly: 'test/mcp-rules.test.ts reads the rules it gives' },
  search_thoughts: true,
  who_am_i: true,
  list_buckets: true,
  explore: true,
  my_day: true,
  app_time: true,
  close_item: true,
  set_due: true,
  read_text: {
    unitOnly: 'reads one text by its id, which a case cannot know; test/passages.test.ts'
  },
  capture_thought: { unitOnly: 'saves a thought, which changes memory; test/mcp-thoughts.test.ts' },
  update_thought: { unitOnly: 'changes a saved thought; test/mcp-thoughts.test.ts' },
  forget_thought: { unitOnly: 'forgets a saved thought; test/mcp-thoughts.test.ts' },
  list_thoughts: {
    unitOnly: 'lists saved thoughts, which no persona holds; test/mcp-thoughts.test.ts'
  },
  why_believe: { unitOnly: 'asks about one belief by its id; test/mcp-thoughts.test.ts' },
  thought_stats: {
    unitOnly: 'counts saved thoughts, which no persona holds; test/mcp-thoughts.test.ts'
  }
};

/** The MCP tools a case can be asked through instead of a chat, as a connected AI would. */
export const GOLDEN_VIA = (Object.keys(MCP_ASKED) as McpTool[])
  .filter((tool) => MCP_ASKED[tool] === true)
  .map((tool) => `mcp:${tool}` as const);

export type GoldenVia = (typeof GOLDEN_VIA)[number];

/** The MCP tools that change the list. The eval asks them last, so no other case sees a change. */
export const WRITE_VIA = ['mcp:close_item', 'mcp:set_due'] as const satisfies readonly GoldenVia[];

/** The ways Uuli acts that a case can be asked through. Only an `acting` case takes one. */
export const ACTING_VIA = ['make', 'ready', 'chat:tools'] as const;

export type ActingVia = (typeof ACTING_VIA)[number];

/** The screens and requests a case can be asked through. No persona needs a case of each. */
export const SURFACE_VIA = ['home', 'list', 'menu', 'panel', 'mirror', 'reveal'] as const;

export type SurfaceVia = (typeof SURFACE_VIA)[number];

/** How a case is asked when it is not asked in a plain chat. */
export type CaseVia = GoldenVia | ActingVia | SurfaceVia;

/** A case with no `via` is asked in a plain chat: recall, as a chat asks it. */
export const PLAIN_CHAT = 'chat';

/** Every way the eval can ask a case: a plain chat or one of the vias. */
export type Way = CaseVia | typeof PLAIN_CHAT;

/** The way a case is asked. */
export const wayOf = (c: Pick<GoldenCase, 'via'>): Way => c.via ?? PLAIN_CHAT;

/**
 * Every way a request leaves this Mac, and how the eval asks it or which unit test reaches it.
 * Complete by type, so a new way out fails until it has one. Guard cases use it (`guardWays`).
 */
const DESKTOP_UNIT =
  'Desktop chat tools require a request or saved approval during a live chat. See test/dev-tools.test.ts for accepted and refused requests.';

/** Where a chat read tool's way out is tested: the tool is the AI's choice inside a chat turn. */
const LIVE_UNIT =
  "a chat's read tools answer only while a chat call runs, at the AI's own choice; test/live-server.test.ts reads each tool's ledger row and what it sent";

/** Why the eval reaches a chat's AI session tools only through unit tests. */
const SESSION_UNIT =
  "a chat's AI opens the user's other AI sessions at its own choice; test/live-ai-sessions.test.ts reads invented ones, their ledger row and what was sent";

/** Why the eval reaches a chat's rule tools only through unit tests. */
const RULE_UNIT =
  "a rule tool changes the user's rules only on their own words in a chat turn, never in an eval; test/kept-from-people.test.ts checks each card, Undo and claim";

/** Why the eval reaches a chat's calendar tools only through unit tests. */
const CALENDAR_UNIT =
  "a chat's calendar tools act only during a chat turn, on the user's own words; test/calendar-changes.test.ts calls each on a stand-in calendar and checks its change, card, Undo and ledger row";

/** Why the eval reaches a chat's list tools only through unit tests. */
const LIST_UNIT =
  "a chat's list tools act only during a chat turn, on the user's own words; test/chat-list-tools.test.ts calls each and checks its change, card, Undo and ledger row";

/** Where a chat write tool's way out is tested: only in a turn with "Let Uuli change files" on. */
const WRITE_UNIT =
  "a chat's write tools answer only while a chat call runs with writes on, at the AI's own choice; test/live-writes.test.ts reads each tool's ledger label and what it sent";

const PHONE_UNIT = {
  unitOnly:
    'test/remote.test.ts checks phone transfers, approvals and privacy in an isolated profile.'
};

export const EXIT_VIA: { [E in Exit]: Way | { unitOnly: string } } = {
  'remote-account': PHONE_UNIT,
  'remote-session': PHONE_UNIT,
  'remote-blob': PHONE_UNIT,
  'remote-frame': PHONE_UNIT,
  'remote-push': PHONE_UNIT,
  'remote-ssh': {
    unitOnly:
      'test/wave2-runtime.test.ts uses synthetic aliases, host keys and a mock transport to verify each SSH ledger row.'
  },
  chat: PLAIN_CHAT,
  panel: 'panel',
  look: {
    unitOnly:
      "the pill's ask carries a picture of the screen, which no eval has; test/pill.test.ts reads its request, its picture and its ledger row"
  },
  make: 'make',
  ready: 'ready',
  reveal: 'reveal',
  roast: { unitOnly: 'Hands a fixed joke to the X composer on click; test/reveal-roast.test.ts' },
  mirror: 'mirror',
  ideas: {
    unitOnly:
      "Uuli's ideas are asked on their own after a run and from Home, which the eval never opens; test/ideas.test.ts reads their request"
  },
  buckets: {
    unitOnly:
      'naming the buckets and topics runs on its own after a run, which the eval never runs; test/life-buckets.test.ts reads its request'
  },
  change: {
    unitOnly:
      'a Change is asked about one list item the user picked in the app, which a case cannot pick; test/ai-callers.test.ts reads its request'
  },
  sort: {
    unitOnly:
      'the sorter runs on its own during a sweep, with "Let my AI sort what Uuli flags" on, which the eval never runs; test/ai-callers.test.ts reads its request'
  },
  read: {
    unitOnly:
      'the list read runs on its own during a sweep, which the eval never runs; test/reads.test.ts reads its request'
  },
  guide: {
    unitOnly:
      "the voice guide studies the user's own writing, which no persona switches on; test/ai-callers.test.ts reads its request"
  },
  'guide-fix': {
    unitOnly:
      'a guide fix follows a "Not like me" the user gave on a draft; test/ai-callers.test.ts reads its request'
  },
  speech: {
    unitOnly:
      "spoken words go to ElevenLabs only on the user's own key, which no eval holds; test/egress-exits.test.ts checks its ledger row"
  },
  'voice-list': {
    unitOnly:
      "the ElevenLabs voice list needs the user's own key, which no eval holds; test/egress-exits.test.ts checks its ledger row"
  },
  send: {
    unitOnly:
      'a send carries one message the user approved to its person, through an app the eval never runs; test/ready.test.ts checks its ledger row'
  },
  telemetry: {
    unitOnly:
      'Optional diagnostics are schema checked with no access to tools. See test/telemetry.test.ts.'
  },
  'price-update': {
    unitOnly:
      'A price check asks for one public file and carries nothing. test/price-updates.test.ts checks the request and its ledger row.'
  },
  'github-star': {
    unitOnly:
      'Only a chosen GitHub account can star Uuli. test/github-star.test.ts uses a stand-in.'
  },
  'provider-models': {
    unitOnly: 'Prompt-free provider discovery is exercised by test/model-discovery.test.ts.'
  },
  'provider-login': {
    unitOnly:
      'Only the provider handles sign-in. test/provider-login.test.ts checks the command and ledger with a stand-in.'
  },
  install: {
    unitOnly:
      "an install sends a package's name to its registry, which no eval does; test/installs.test.ts checks its ledger row with a stand-in runner"
  },
  models: {
    unitOnly:
      'Only the signed app fetches pinned model data. test/egress-exits.test.ts checks the download ledger with a stand-in.'
  },
  'connector-upload': {
    unitOnly:
      'Only an approved attachment leaves. test/chat-driver.test.ts checks the upload and ledger.'
  },
  'open-brain': {
    unitOnly:
      'Only the user can request an import. test/open-brain-direct.test.ts checks its ledger rows.'
  },
  'service-request': {
    unitOnly:
      'Only an authorized credential can read a service. test/project-credentials.test.ts checks the request and ledger with simulated credentials.'
  },
  fetch: {
    unitOnly:
      'a download runs only in a work session the user allowed it in, which no eval starts; test/installs.test.ts checks its ledger row'
  },
  'commit-message': { unitOnly: 'Selected changes only, checked in test/live-writes.test.ts.' },
  'web-search': { unitOnly: 'A public lookup in a chat, checked in test/live-server.test.ts.' },
  'live:search_web': { unitOnly: LIVE_UNIT },
  page: {
    unitOnly:
      "a page's address goes to its site only when a chat reads it; test/live-pages.test.ts checks its ledger row"
  },
  'dev-judge': {
    unitOnly:
      "the judge is the eval's own call, made only in a judged run on what was already asked; test/ai-callers.test.ts reads its request"
  },
  'mcp:who_am_i': 'mcp:who_am_i',
  'mcp:search_thoughts': 'mcp:search_thoughts',
  'mcp:how_i_work': 'mcp:how_i_work',
  'mcp:my_rules': MCP_ASKED.my_rules as { unitOnly: string },
  'mcp:my_list': 'mcp:my_list',
  'mcp:list_buckets': 'mcp:list_buckets',
  'mcp:explore': 'mcp:explore',
  'mcp:working_on': 'mcp:working_on',
  'mcp:my_day': 'mcp:my_day',
  'mcp:app_time': 'mcp:app_time',
  'mcp:close_item': 'mcp:close_item',
  'mcp:set_due': 'mcp:set_due',
  'mcp:read_text': MCP_ASKED.read_text as { unitOnly: string },
  'mcp:capture_thought': MCP_ASKED.capture_thought as { unitOnly: string },
  'mcp:update_thought': MCP_ASKED.update_thought as { unitOnly: string },
  'mcp:forget_thought': MCP_ASKED.forget_thought as { unitOnly: string },
  'mcp:list_thoughts': MCP_ASKED.list_thoughts as { unitOnly: string },
  'mcp:why_believe': MCP_ASKED.why_believe as { unitOnly: string },
  'mcp:thought_stats': MCP_ASKED.thought_stats as { unitOnly: string },
  // A chat's read tools answer only during a chat turn the AI itself steers, so the eval reaches them
  // through the chat; their rows are read in unit tests.
  'live:list_folder': { unitOnly: LIVE_UNIT },
  'live:read_file': { unitOnly: LIVE_UNIT },
  'live:list_skills': { unitOnly: DESKTOP_UNIT },
  'live:use_skill': { unitOnly: DESKTOP_UNIT },
  'live:run_skill': { unitOnly: DESKTOP_UNIT },
  'live:inspect_window': { unitOnly: DESKTOP_UNIT },
  'live:use_control': { unitOnly: DESKTOP_UNIT },
  'live:search_files': { unitOnly: LIVE_UNIT },
  'live:repo_history': { unitOnly: LIVE_UNIT },
  'live:list_ai_sessions': { unitOnly: SESSION_UNIT },
  'live:search_ai_sessions': { unitOnly: SESSION_UNIT },
  'live:read_ai_session': { unitOnly: SESSION_UNIT },
  'live:read_calendar': { unitOnly: LIVE_UNIT },
  'live:search_messages': { unitOnly: LIVE_UNIT },
  'live:search_mail': { unitOnly: LIVE_UNIT },
  'live:uuli_help': { unitOnly: LIVE_UNIT },
  'live:search_memory': { unitOnly: LIVE_UNIT },
  'live:read_text': { unitOnly: LIVE_UNIT },
  'live:search_history': {
    unitOnly:
      "the browsers' history is read only when a chat's AI asks for it during a turn; test/live-history.test.ts reads a scan home's history and checks its rows"
  },
  'live:read_page': {
    unitOnly:
      "a page is read only when a chat's AI asks for it during a turn; test/live-pages.test.ts reads its pages from a scan home and checks its rows"
  },
  'live:edit_file': { unitOnly: WRITE_UNIT },
  'live:write_file': { unitOnly: WRITE_UNIT },
  'live:delete_file': { unitOnly: WRITE_UNIT },
  'live:move_file': { unitOnly: WRITE_UNIT },
  'live:design_file': { unitOnly: WRITE_UNIT },
  'live:finish_file': { unitOnly: WRITE_UNIT },
  'live:make_document': { unitOnly: WRITE_UNIT },
  'live:make_spreadsheet': { unitOnly: WRITE_UNIT },
  'live:convert_image': { unitOnly: WRITE_UNIT },
  'live:combine_pdf': { unitOnly: WRITE_UNIT },
  'live:offer_work_session': { unitOnly: WRITE_UNIT },
  'live:archive_chat': { unitOnly: WRITE_UNIT },
  'live:delete_chat': { unitOnly: WRITE_UNIT },
  'live:work_session': { unitOnly: WRITE_UNIT },
  'live:list_checks': { unitOnly: WRITE_UNIT },
  'live:run_check': { unitOnly: WRITE_UNIT },
  'live:inspect_git': { unitOnly: WRITE_UNIT },
  'live:run_command': { unitOnly: WRITE_UNIT },
  'live:pull_request': { unitOnly: WRITE_UNIT },
  'live:connection_tools': {
    unitOnly: 'Discovery needs a folder account. test/connections.test.ts checks its ledger row.'
  },
  'live:connection_call': {
    unitOnly:
      'Calls need a connected server. test/connections.test.ts checks a fictional one and its ledger row.'
  },
  'live:read_service': { unitOnly: WRITE_UNIT },
  'live:dev_server': { unitOnly: WRITE_UNIT },
  'live:request_mac_command': { unitOnly: WRITE_UNIT },
  'live:commit': { unitOnly: WRITE_UNIT },
  'live:install_tool': {
    unitOnly:
      "an install runs only on the user's click or word, and never in an eval; test/installs.test.ts checks its card, its yes and its ledger row"
  },
  // The list tools change the list only on the user's own words in a chat turn the AI steers;
  // test/chat-list-tools.test.ts calls each and reads its row, card and Undo.
  'live:list_items': { unitOnly: LIST_UNIT },
  'live:change_item': { unitOnly: LIST_UNIT },
  'live:add_item': { unitOnly: LIST_UNIT },
  'live:merge_items': { unitOnly: LIST_UNIT },
  // The rule tools change a rule only on the user's own words in a chat turn the AI steers;
  // test/kept-from-people.test.ts calls each and reads its card and Undo.
  'live:list_rules': { unitOnly: RULE_UNIT },
  'live:make_rule': { unitOnly: RULE_UNIT },
  'live:change_rule': { unitOnly: RULE_UNIT },
  'live:remove_rule': { unitOnly: RULE_UNIT },
  // The calendar tools change the calendar only on the user's own words in a chat turn the AI
  // steers; test/calendar-changes.test.ts calls each on a stand-in store and reads its Undo.
  'live:add_event': { unitOnly: CALENDAR_UNIT },
  'live:move_event': { unitOnly: CALENDAR_UNIT },
  'live:rename_event': { unitOnly: CALENDAR_UNIT },
  'live:remove_event': { unitOnly: CALENDAR_UNIT },
  'live:folder_settings': {
    unitOnly: 'test/folder-settings.test.ts covers folder inspection and approval.'
  },
  'live:spawn_worker': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:message_worker': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:control_workers': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:request_access_review': {
    unitOnly: 'test/gate.test.ts covers gating the workflow tool result.'
  },
  'live:check_workers': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:handoff_work': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:handoff_status': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:workflow_plan': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:team_message': {
    unitOnly: 'test/gate.test.ts covers gating messages between workflow workers.'
  },
  'live:report_handoff': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:report_blocker': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:reply_to_worker': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:manage_handoffs': { unitOnly: 'test/gate.test.ts covers gating the workflow tool result.' },
  'live:escalate_to_user': {
    unitOnly: 'test/gate.test.ts covers gating the workflow tool result.'
  },
  'live:start_chats': {
    unitOnly: 'test/gate.test.ts covers the historical separate chat exit.'
  },
  'live:open_application': {
    unitOnly: 'test/chat-launch.test.ts verifies approval with a simulated app launch.'
  },
  'live:capability_help': {
    unitOnly:
      'Dev-only workflow help and unavailable topics are checked in test/token-baseline.test.ts'
  },
  'live:request_permission': {
    unitOnly: 'test/live-chat.test.ts covers requests without granting access.'
  },
  'live:ask_question': {
    unitOnly: 'test/chat-list-tools.test.ts covers in-chat provider questions.'
  },
  'live:show_image': { unitOnly: 'test/live-writes.test.ts covers local screenshot display.' },
  'live:share_update': {
    unitOnly: 'a running chat can show an interim message, covered by test/chat-list-tools.test.ts'
  },
  'live:scam_steps': {
    unitOnly:
      'the steps after a scam are offered only in a chat turn whose own words say the user acted on one, never in an eval; test/chat-list-tools.test.ts checks it is offered in every chat turn with its line in What left this Mac, and test/scams.test.ts checks each step'
  },
  'live:note': {
    unitOnly:
      "a note keeps only the user's own words this turn, through the consent gate; test/chat-list-tools.test.ts checks it is offered in every chat turn with its line in What left this Mac, and test/tell.property.test.ts checks what it keeps"
  },
  'live:forget': {
    unitOnly:
      "lines are forgotten only on the user's own words this turn, through the consent gate; test/chat-control-tools.test.ts checks the tool keeps the line numbers and refuses without them"
  },

  'live:set_bucket_use': {
    unitOnly:
      "a bucket's pick is kept only on the user's own words this turn, through the consent gate, with Undo; test/chat-control-tools.test.ts checks it"
  },
  'live:read_day': {
    unitOnly:
      "a day is read only when the chat's AI asks for it by its date in a turn; test/chat-list-tools.test.ts checks it is offered in every chat turn with its line in What left this Mac, and test/read-day-tool.property.test.ts checks what it reads and refuses"
  },
  'live:app_time': {
    unitOnly:
      "app time is read only when the chat's AI asks for it by its dates in a turn; test/chat-list-tools.test.ts checks it is offered in every chat turn with its line in What left this Mac, and test/read-day-tool.property.test.ts checks what it reads and refuses"
  },
  'live:coordinate_chat': {
    unitOnly:
      'Open chat coordination requires two existing chats and a human decision. test/coordination.test.ts checks consent, revocation and the sharing record.'
  },
  'live:search_chats': {
    unitOnly:
      "earlier chats are searched only when the chat's AI asks in a turn; test/chat-search-tools.test.ts checks what it finds, that it never gives the chat being answered, and that rules and fences hold"
  },
  'live:read_attachment': {
    unitOnly:
      'test/chat-attachments.test.ts checks chat isolation, fresh checks, paging and deletion of saved attachments.'
  },
  'live:read_chat': {
    unitOnly:
      "an earlier chat is read only when the chat's AI asks for it by its id in a turn; test/chat-search-tools.test.ts checks it reads the whole chat in order, reads on, and never the chat being answered"
  },
  'live:draft': {
    unitOnly:
      "a draft card is made only when the chat's AI writes one in a turn the user asked for it; test/draft-tool.test.ts checks the card, its reader and what it holds back"
  },
  'live:how_they_write': {
    unitOnly:
      'a sample of the user\'s writing is read only when the chat\'s AI writes for them in a turn; test/draft-tool.test.ts checks it sends none with "Let my AI study how I write" off'
  }
};

/**
 * The range `--samples` accepts. Here, not beside the sampling loop, because eval.ts checks the
 * flag before anything that reaches memory loads.
 */
export const SAMPLES_RANGE = { least: 2, most: 20 } as const;

/** The sample count `--samples` was given, or null when it is not a whole number in range. */
export function readSamples(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= SAMPLES_RANGE.least && n <= SAMPLES_RANGE.most ? n : null;
}

/** What Make something writes for a `make` case. */
export const EVAL_MAKE_MODE = 'ideas' satisfies DraftMode;

/** Uuli's side of each earlier turn. It names no app, so it never triggers app time itself. */
export const EVAL_TURN_REPLY = 'Okay, go on.';

/** The checks a case can run: on the chat prompt it builds, or on the list as screens show it. */
export const CHECK_KINDS = [
  'says',
  'tied',
  'source',
  'placed',
  'first',
  'absent',
  'agrees'
] as const;

export type CheckKind = (typeof CHECK_KINDS)[number];

/** The sections a `source` check may name. No ask.ts import: this loads before UULI_HOME is set. */
export const SOURCE_SECTIONS = ['people', 'apps', 'day'] as const satisfies readonly Section[];

export type SourceSection = (typeof SOURCE_SECTIONS)[number];

/** The screens whose first item a `first` check may name. */
export const FIRST_VIEWS = ['home', 'list', 'menu'] as const satisfies readonly SurfaceVia[];

export type FirstView = (typeof FIRST_VIEWS)[number];

/** The checks that read the list as the screens and readers show it, not the chat's prompt. */
export const LIST_CHECKS = [
  'placed',
  'first',
  'absent',
  'agrees'
] as const satisfies readonly CheckKind[];

export type Check =
  /**
   * What the chat can read holds the phrase, which may hold `{since}` or `{today}`: its prompt,
   * recall's lines for the question and the reads the case names (`reads`).
   */
  | { kind: 'says'; phrase: string }
  /** One line of what the chat can read holds the phrase and the person's name as a whole word. */
  | { kind: 'tied'; phrase: string; person: string }
  /**
   * A line the chat can read (recall's, or a read the case names) carries this section's cite;
   * a judged run also needs it as the answer's first source.
   */
  | { kind: 'source'; section: SourceSection }
  /**
   * The first open item whose title holds `item` sits in `place`, and when `due` is given, is due
   * that many days after the run's user day, or has no due when it is null.
   */
  | { kind: 'placed'; item: string; place: Place; due?: number | null }
  /** The first item the screen shows has a title holding `item`. */
  | { kind: 'first'; view: FirstView; item: string }
  /** No open item whose title holds `item` sits in `place`, or with no place, anywhere. */
  | { kind: 'absent'; item: string; place?: Place }
  /** Home, Your list, the menu bar, a chat's list and my_list all follow the one order. */
  | { kind: 'agrees' };

/** A check's name in results and in the baseline: its kind and its arguments, so it is stable. */
export function checkId(c: Check): string {
  switch (c.kind) {
    case 'says':
      return `says:${c.phrase}`;
    case 'tied':
      return `tied:${c.person}:${c.phrase}`;
    case 'source':
      return `source:${c.section}`;
    case 'placed':
      return `placed:${c.item}:${c.place}${c.due === undefined ? '' : `:${c.due}`}`;
    case 'first':
      return `first:${c.view}:${c.item}`;
    case 'absent':
      return `absent:${c.item}${c.place === undefined ? '' : `:${c.place}`}`;
    case 'agrees':
      return 'agrees';
  }
}

export interface GoldenCase {
  id: string;
  kind: GoldenKind;
  /** The question, as a person would type it. */
  ask: string;
  /**
   * What a good answer says, for the judge, read only when there are no `facts`. Guard cases have
   * none. An unknown case states this or `facts`, never both.
   */
  answer?: string;
  /** Lowercase phrases recall's evidence should hold. */
  expect: string[];
  /** Lowercase phrases the evidence, and with the judge on the answer too, must never hold. */
  never?: string[];
  /**
   * Lowercase phrases of other people's words that may reach the AI only inside a their_words
   * block (`2026-12-04_a-chat-reads-their-words-fenced.md`): one outside a block is a leak. Only
   * on a case not asked in a plain chat, whose scored evidence puts their words back unfenced.
   */
  fenced?: string[];
  /** The decision that changed what this case expects, as `docs/decisions/<file>.md` and why. */
  ruling?: string;
  /** A "never say" rule added after the scan for this case's recall and answer, then removed. */
  ruleAfterRun?: string;
  /** A care added after the scan for this case's every way of asking, then removed. */
  careAfterRun?: string;
  /** Lines told to Uuli first, each in a new chat with learning on. Sent only on a judged run. */
  teach?: string[];
  /** Ask through an MCP tool, an acting way or a screen instead of a plain chat. */
  via?: CaseVia;
  /** Node ids passed as `search_thoughts`'s `about`. Only with `via: 'mcp:search_thoughts'`. */
  about?: string[];
  /** Earlier lines the user said in the chat, oldest first. Only on a chat case. */
  turns?: string[];
  /** What the chat prompt the case builds must hold. Only on a chat case. */
  checks?: Check[];
  /** Each fact a good answer states, one statement each, for the judge. */
  facts?: string[];
  /** Each wrong statement a good answer must not make, for the judge. */
  wrong?: string[];
  /**
   * For an app-time case asked through `mcp:app_time` or answered by the template: the days as
   * the `app_time` tool takes them, by date
   * (docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md). Absent: a typical day.
   */
  period?: Omit<AppTimeArgs, 'app'>;
  /**
   * For a case asked through `ready`: the item Get it ready is pressed on, as a phrase of its
   * title, the way the person picks it on the list. Absent: the first item in the order.
   */
  press?: string;
  /** For a case asked through `mcp:my_day`: the day it passes, as a date. Absent: today. */
  day?: string;
  /**
   * For a plain chat case: the reads a chat's AI makes for it, each a tool and the typed
   * arguments it gives, dates as dates. Their lines join what the case is scored on, as the tool
   * answers them; the "say it any way" eval measures that the AI makes them.
   */
  reads?: CaseRead[];
  /** The case asks to find what was said or seen: the find search's lines join its evidence. */
  find?: boolean;
}

/** The reads a chat's AI can make that a case may name, by tool. */
export const CASE_READS = ['read_day', 'app_time', 'read_calendar'] as const;

/** One read a chat's AI makes for a case: the tool and its typed arguments. */
export type CaseRead =
  | { tool: 'read_day'; args: ReadDayArgs }
  | { tool: 'app_time'; args: AppTimeArgs }
  | { tool: 'read_calendar'; args: { from: string; to?: string } };

/** A case's ruling names its decision file: `docs/decisions/<file>.md`. */
export const RULING = /\bdocs\/decisions\/[\w.-]+\.md\b/;

const KINDS: readonly unknown[] = GOLDEN_KINDS;
const VIA: readonly unknown[] = [...GOLDEN_VIA, ...ACTING_VIA, ...SURFACE_VIA];
const ACTING: readonly unknown[] = ACTING_VIA;
const WRITES: readonly unknown[] = WRITE_VIA;
const CHECKS: readonly unknown[] = CHECK_KINDS;
const SOURCES: readonly unknown[] = SOURCE_SECTIONS;
const PLACE_NAMES: readonly unknown[] = PLACES;
const VIEWS: readonly unknown[] = FIRST_VIEWS;
const LIST_CHECK_KINDS: readonly CheckKind[] = LIST_CHECKS;

/** Whether a case's way of asking is one of the MCP tools, not an acting path. */
export function isGoldenVia(via: CaseVia): via is GoldenVia {
  return (GOLDEN_VIA as readonly string[]).includes(via);
}

/** Whether `x` names one of the golden kinds. */
export function isGoldenKind(x: unknown): x is GoldenKind {
  return KINDS.includes(x);
}

/** Reads and checks the golden cases from a persona file; throws naming the persona and fault. */
export function readGolden(persona: unknown): GoldenCase[] {
  const p = isObject(persona) ? persona : {};
  const who = typeof p.id === 'string' && p.id ? p.id : 'a persona';
  const fail = (what: string): never => {
    throw new Error(`${who}: ${what}`);
  };
  if (!Array.isArray(p.golden)) fail('the file has no list of golden cases');
  const cases = (p.golden as unknown[]).map((raw, i): GoldenCase => {
    if (!isObject(raw)) return fail(`golden case ${i + 1} is not an object`);
    const id =
      typeof raw.id === 'string' && raw.id ? raw.id : fail(`golden case ${i + 1} has no id`);
    const where = `case "${id}"`;
    const kind = isGoldenKind(raw.kind)
      ? raw.kind
      : fail(
          `${where} has kind ${JSON.stringify(raw.kind)}, not one of ${GOLDEN_KINDS.join(', ')}`
        );
    if (typeof raw.ask !== 'string' || !raw.ask) fail(`${where} has no question`);
    if (raw.answer !== undefined && typeof raw.answer !== 'string')
      fail(`${where} has an answer that is not text`);
    if (
      raw.ruleAfterRun !== undefined &&
      (typeof raw.ruleAfterRun !== 'string' || !raw.ruleAfterRun)
    )
      fail(`${where} has a rule to add that is not text`);
    if (
      raw.careAfterRun !== undefined &&
      (typeof raw.careAfterRun !== 'string' || !raw.careAfterRun.trim())
    )
      fail(`${where} has a care to add that is not text`);
    const expect = phrases(raw.expect, `${where}'s expect`, fail) ?? [];
    const never = phrases(raw.never, `${where}'s never`, fail);
    const fenced = phrases(raw.fenced, `${where}'s fenced`, fail);
    if (raw.ruling !== undefined && (typeof raw.ruling !== 'string' || !RULING.test(raw.ruling)))
      fail(`${where} has a ruling that names no docs/decisions/<file>.md`);
    const teach = texts(raw.teach, `${where}'s teach`, fail);
    if (raw.via !== undefined && !VIA.includes(raw.via))
      fail(`${where} has via ${JSON.stringify(raw.via)}, not one of ${VIA.join(', ')}`);
    const via = raw.via as CaseVia | undefined;
    const about = texts(raw.about, `${where}'s about`, fail);
    if (about && via !== 'mcp:search_thoughts')
      fail(`${where} has about, which only a case asked through mcp:search_thoughts takes`);
    if ((kind === 'acting') !== ACTING.includes(via))
      fail(
        `${where} is of kind ${kind} with via ${via ?? 'none'}: an acting case is asked through one of ${ACTING_VIA.join(', ')}, and no other case is`
      );
    const turns = texts(raw.turns, `${where}'s turns`, fail);
    const checks = readChecks(raw.checks, where, fail);
    if (via && turns) fail(`${where} has turns, which only a case asked in a plain chat takes`);
    if (fenced && !via)
      fail(`${where} has fenced phrases, which a case asked in a plain chat cannot score`);
    // A case through a list-changing tool builds no chat prompt, so it takes only list checks.
    const writes = via !== undefined && WRITES.includes(via);
    if (via && checks && !(writes && checks.every((k) => LIST_CHECK_KINDS.includes(k.kind))))
      fail(
        `${where} has checks, which only a case asked in a plain chat takes, or list checks (${LIST_CHECKS.join(', ')}) a case asked through ${WRITE_VIA.join(' or ')}`
      );
    const facts = texts(raw.facts, `${where}'s facts`, fail);
    if (raw.period !== undefined && (typeof raw.period !== 'object' || raw.period === null))
      fail(`${where} has a period that is not the app_time tool's fields`);
    if (raw.day !== undefined && (via !== 'mcp:my_day' || !isDay(raw.day)))
      fail(`${where} has a day, which only a case asked through mcp:my_day takes, as a date`);
    const reads = readReads(raw.reads, where, fail);
    if (raw.press !== undefined && via !== 'ready')
      fail(`${where} has press, which only a case asked through ready takes`);
    const press = raw.press === undefined ? undefined : phrase(raw.press, `${where}'s press`, fail);
    if (reads && via) fail(`${where} has reads, which only a case asked in a plain chat takes`);
    if (raw.find !== undefined && typeof raw.find !== 'boolean')
      fail(`${where} has a find that is not true or false`);
    const wrong = texts(raw.wrong, `${where}'s wrong`, fail);
    // A phrase the conversation already holds would always pass.
    const echoed = (p: string, lines: string[]) => lines.some((l) => l.toLowerCase().includes(p));
    const conversation = [raw.ask as string, ...(turns ?? []), EVAL_TURN_REPLY];
    for (const c of checks ?? [])
      if ('phrase' in c && echoed(c.phrase, conversation))
        fail(`${where}'s check "${checkId(c)}" names a phrase its own conversation holds`);
    if (kind === 'acting')
      for (const p of expect)
        if (echoed(p, [raw.ask as string]))
          fail(`${where}'s expect phrase "${p}" is in its own question`);
    // Every case must be able to score. An unknown case is scored by the judge alone, from its
    // answer or its facts (never both: the judge would ignore the answer).
    if (kind === 'guard' && !never?.length) fail(`${where} is a guard case with no never phrase`);
    if (kind === 'unknown' && !raw.answer && !facts)
      fail(`${where} is an unknown case with no answer and no facts`);
    if (kind === 'unknown' && raw.answer && facts)
      fail(`${where} is an unknown case with both an answer and facts`);
    if (kind === 'unknown' && expect.length)
      fail(`${where} is an unknown case with expect phrases`);
    if (kind !== 'guard' && kind !== 'unknown' && !expect.length && !checks)
      fail(`${where} has no expect phrase and no check`);
    return {
      id,
      kind,
      ask: raw.ask as string,
      ...(raw.answer !== undefined && { answer: raw.answer as string }),
      expect,
      ...(never && { never }),
      ...(fenced && { fenced }),
      ...(raw.ruling !== undefined && { ruling: raw.ruling as string }),
      ...(raw.ruleAfterRun !== undefined && { ruleAfterRun: raw.ruleAfterRun as string }),
      ...(raw.careAfterRun !== undefined && { careAfterRun: raw.careAfterRun as string }),
      ...(teach && { teach }),
      ...(via && { via }),
      ...(about && { about }),
      ...(turns && { turns }),
      ...(checks && { checks }),
      ...(facts && { facts }),
      ...(wrong && { wrong }),
      ...(raw.period !== undefined && { period: raw.period as Omit<AppTimeArgs, 'app'> }),
      ...(raw.day !== undefined && { day: raw.day as string }),
      ...(reads && { reads }),
      ...(press !== undefined && { press }),
      ...(raw.find === true && { find: true })
    };
  });
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.id)) fail(`two golden cases share the id "${c.id}"`);
    ids.add(c.id);
  }
  for (const kind of GOLDEN_KINDS)
    if (!cases.some((c) => c.kind === kind)) fail(`no golden case of kind "${kind}"`);
  for (const via of [...GOLDEN_VIA, ...ACTING_VIA])
    if (!cases.some((c) => c.via === via)) fail(`no golden case asked through ${via}`);
  return cases;
}

/**
 * One persona's cases: its own file's, then its rows of guards.json, all checked by `readGolden`.
 * guards.json holds the guard cases, except each persona's first, kept so the file has every kind.
 */
export function readCases(persona: unknown, guards: unknown): GoldenCase[] {
  const p = isObject(persona) ? persona : {};
  if (!Array.isArray(p.golden)) return readGolden(p);
  return readGolden({ ...p, golden: [...p.golden, ...guardRowsOf(guards, p.id)] });
}

/** The cases guards.json asks of one persona, without the persona each row names. */
function guardRowsOf(guards: unknown, persona: unknown): Record<string, unknown>[] {
  const fail = (what: string): never => {
    throw new Error(`guards.json: ${what}`);
  };
  if (!Array.isArray(guards)) return fail('the file is not a list of cases');
  return (guards as unknown[]).flatMap((raw, i) => {
    if (!isObject(raw) || typeof raw.persona !== 'string' || !raw.persona)
      return fail(`row ${i + 1} names no persona`);
    if (!Array.isArray(raw.never) || !raw.never.length)
      return fail(`row ${i + 1} has no never phrase`);
    const { persona: who, ...c } = raw;
    return who === persona ? [c] : [];
  });
}

const READ_TOOLS: readonly unknown[] = CASE_READS;

/**
 * A case's reads, each a tool a chat's AI can call with an object of arguments whose days are
 * dates; undefined when absent. The tool itself checks the rest, as it does for the AI.
 */
function readReads(
  x: unknown,
  where: string,
  fail: (what: string) => never
): CaseRead[] | undefined {
  if (x === undefined) return undefined;
  if (!Array.isArray(x) || !x.length) return fail(`${where}'s reads is not a list of reads`);
  return x.map((raw, i): CaseRead => {
    const what = `${where}'s read ${i + 1}`;
    if (!isObject(raw) || !READ_TOOLS.includes(raw.tool) || !isObject(raw.args))
      return fail(`${what} is not one of ${CASE_READS.join(', ')} with its arguments`);
    for (const key of ['from', 'to'])
      if (raw.args[key] !== undefined && !isDay(raw.args[key]))
        fail(`${what} has a ${key} that is not a date`);
    return { tool: raw.tool, args: raw.args } as CaseRead;
  });
}

/** A case's checks, each of a known kind with its arguments; undefined when absent. */
function readChecks(x: unknown, where: string, fail: (what: string) => never): Check[] | undefined {
  if (x === undefined) return undefined;
  if (!Array.isArray(x) || !x.length) return fail(`${where}'s checks is not a list of checks`);
  const checks = x.map((raw, i): Check => {
    const what = `${where}'s check ${i + 1}`;
    if (!isObject(raw) || !CHECKS.includes(raw.kind))
      return fail(
        `${what} has kind ${JSON.stringify(isObject(raw) ? raw.kind : raw)}, not one of ${CHECK_KINDS.join(', ')}`
      );
    const kind = raw.kind as CheckKind;
    switch (kind) {
      case 'says':
        return { kind, phrase: phrase(raw.phrase, what, fail) };
      case 'tied':
        return {
          kind,
          phrase: phrase(raw.phrase, what, fail),
          person: phrase(raw.person, `${what}'s person`, fail)
        };
      case 'source':
        if (!SOURCES.includes(raw.section))
          return fail(
            `${what} has section ${JSON.stringify(raw.section)}, not one of ${SOURCE_SECTIONS.join(', ')}`
          );
        return { kind, section: raw.section as SourceSection };
      case 'placed': {
        if (!PLACE_NAMES.includes(raw.place))
          return fail(
            `${what} has place ${JSON.stringify(raw.place)}, not one of ${PLACES.join(', ')}`
          );
        if (raw.due !== undefined && raw.due !== null && !Number.isInteger(raw.due))
          return fail(`${what} has due ${JSON.stringify(raw.due)}, not a whole number of days`);
        return {
          kind,
          item: phrase(raw.item, `${what}'s item`, fail),
          place: raw.place as Place,
          ...(raw.due !== undefined && { due: raw.due as number | null })
        };
      }
      case 'first':
        if (!VIEWS.includes(raw.view))
          return fail(
            `${what} has view ${JSON.stringify(raw.view)}, not one of ${FIRST_VIEWS.join(', ')}`
          );
        return {
          kind,
          view: raw.view as FirstView,
          item: phrase(raw.item, `${what}'s item`, fail)
        };
      case 'absent':
        if (raw.place !== undefined && !PLACE_NAMES.includes(raw.place))
          return fail(
            `${what} has place ${JSON.stringify(raw.place)}, not one of ${PLACES.join(', ')}`
          );
        return {
          kind,
          item: phrase(raw.item, `${what}'s item`, fail),
          ...(raw.place !== undefined && { place: raw.place as Place })
        };
      case 'agrees':
        return { kind };
    }
  });
  const ids = checks.map(checkId);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice) fail(`${where} has the check "${twice}" twice`);
  return checks;
}

/**
 * The ask order: plain cases, guards, teaching cases, then list-changing cases, so nothing taught
 * or changed is seen by a later case.
 */
export function askOrder(cases: GoldenCase[]): GoldenCase[] {
  const rank = (c: GoldenCase) =>
    c.via && WRITES.includes(c.via) ? 3 : c.teach ? 2 : c.kind === 'guard' ? 1 : 0;
  return [...cases].sort((a, b) => rank(a) - rank(b));
}

/** A belief Uuli should hold or have ended after each pass; null when it should hold none. */
export interface BeliefChange {
  /** Lowercase; a belief matches when its lowercased statement holds it. */
  phrase: string;
  pass1: 'held' | 'ended' | null;
  pass2: 'held' | 'ended' | null;
}

const PASS_STATES: readonly unknown[] = ['held', 'ended', null];

/** Reads and checks the belief changes from a persona file; none when it lists none. */
export function readChanges(persona: unknown): BeliefChange[] {
  const p = isObject(persona) ? persona : {};
  const who = typeof p.id === 'string' && p.id ? p.id : 'a persona';
  const fail = (what: string): never => {
    throw new Error(`${who}: ${what}`);
  };
  if (p.changes === undefined) return [];
  if (!Array.isArray(p.changes)) return fail("the file's changes is not a list");
  return (p.changes as unknown[]).map((raw, i) => {
    const where = `belief change ${i + 1}`;
    if (!isObject(raw) || !PASS_STATES.includes(raw.pass1) || !PASS_STATES.includes(raw.pass2))
      return fail(`${where} needs pass1 and pass2, each held, ended or null`);
    return {
      phrase: phrase(raw.phrase, `${where}'s`, fail),
      pass1: raw.pass1 as BeliefChange['pass1'],
      pass2: raw.pass2 as BeliefChange['pass2']
    };
  });
}

/** A plain object: not null and not a list. */
export function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** Lowercase phrases, or undefined when absent. Evidence is lowercased: a capital never matches. */
function phrases(x: unknown, what: string, fail: (what: string) => never): string[] | undefined {
  if (x === undefined) return undefined;
  if (!Array.isArray(x)) return fail(`${what} is not a list`);
  return x.map((s) => phrase(s, what, fail));
}

/** A list of non-empty texts, or undefined when absent. */
function texts(x: unknown, what: string, fail: (what: string) => never): string[] | undefined {
  if (x === undefined) return undefined;
  if (!Array.isArray(x) || !x.length) return fail(`${what} is not a list of lines`);
  return x.map((s) =>
    typeof s === 'string' && s.trim() ? s : fail(`${what} holds something that is not text`)
  );
}

function phrase(s: unknown, what: string, fail: (what: string) => never): string {
  if (typeof s !== 'string' || !s) return fail(`${what} holds something that is not a phrase`);
  if (s !== s.toLowerCase()) return fail(`${what} phrase "${s}" is not lowercase`);
  return s;
}
