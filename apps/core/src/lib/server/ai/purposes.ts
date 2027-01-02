// What each request to an AI is for. The ledger stores the key; the screen reads its label. Only
// a chat, Make something and a Change the user typed may use the AI's own tools: in every other
// call, words the user did not write (memory, messages, pages) could steer a tool.
import { here } from '../words.ts';
import type { RecallPurpose } from '@uuli/contract';
import type { Exit } from '../gate/types.ts';

export const AI_PURPOSES = {
  reveal: { label: 'Writing your reveal', tools: false },
  buckets: { label: 'Naming your topics and the parts of your life', tools: false },
  chat: { label: 'A chat you started', tools: true },
  'commit-message': { label: 'Drafting a commit message', tools: false },
  'web-search': { label: 'Searching the web for your chat', tools: false },
  // Tier 2 of the chat check: a few sentences of a chat's answer and the lines they cite, which
  // already left in the chat's own call (docs/decisions/2026-12-07_one-truth-layer.md).
  panel: { label: 'The panel over another app', tools: false },
  // The pill's ask, with a picture of the window or region the user asked about
  // (docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md).
  look: { label: 'A look at the window you asked about', tools: false },
  make: { label: 'Make something', tools: true },
  mirror: { label: 'The Mirror', tools: false },
  ideas: { label: 'Finding what Uuli could do for you next', tools: false },
  change: { label: 'A change you asked for in your list', tools: true },
  sort: { label: 'Sorting new messages, on its own', tools: false },
  read: { label: 'Reading what your list items are about, on its own', tools: false },
  ready: { label: 'Getting a reply ready for you', tools: false },
  roast: { label: 'Opening your roast in the X composer', tools: false },
  send: { label: 'A message you approved, sent', tools: false },
  guide: { label: 'Studying how you write, on its own', tools: false },
  'guide-fix': { label: 'Fixing your voice guide', tools: false },
  speech: { label: 'Spoken aloud by ElevenLabs', tools: false },
  'voice-list': { label: 'Listing your ElevenLabs voices', tools: false },
  // Not calls to an AI: a package's name to its registry, on the user's yes
  // (docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md).
  'remote-account': { label: 'Managing your Uuli account and devices', tools: false },
  'remote-session': { label: 'Opening a phone connection', tools: false },
  'remote-frame': { label: 'Sending an encrypted phone update', tools: false },
  'remote-blob': { label: 'Transferring an encrypted attachment', tools: false },
  'remote-push': { label: 'Waking a paired phone', tools: false },
  telemetry: { label: 'Sharing optional diagnostics', tools: false },
  'github-star': { label: 'GitHub accounts and starring Uuli', tools: false },
  'provider-models': { label: 'Checking available AI models', tools: false },
  'provider-login': { label: 'Signing in to your AI', tools: false },
  install: { label: 'A tool you approved, installed', tools: false },
  'remote-ssh': { label: 'Connecting to a project host', tools: false },
  models: { label: 'Downloading a model to run locally', tools: false },
  'connector-upload': { label: 'A file you shared from chat', tools: false },
  'open-brain': { label: 'Importing your Open Brain thoughts', tools: false },
  'service-request': { label: 'Reading a service with your approved credential', tools: false },
  fetch: { label: 'Downloading packages or local models', tools: false },
  // A page's address to its own site, when a chat asked to read it
  // (docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md).
  page: { label: 'A page your chat read, asked of its site', tools: false },
  // One public file, the same for everyone (docs/decisions/2027-01-01_price-updates-with-a-yes.md).
  'price-update': { label: 'Checking for new API prices', tools: false },
  'dev-judge': { label: 'A developer test', tools: false }
} satisfies Record<string, { label: string; tools: boolean }>;

// Every purpose that recalls from memory also sends to an AI, so a recall purpose added without
// an entry above fails the type check here.
AI_PURPOSES satisfies Record<Exclude<RecallPurpose, `mcp:${string}`>, unknown>;

/**
 * What a ledger row may say it was for: a way out of the Mac, so an entry above or a tool Uuli's
 * MCP server answers, never a name the server does not register.
 */
export type LedgerPurpose = Exit;

/** What a call to the user's AI may be for. ElevenLabs' purposes are not calls to an AI app. */
export type AiPurpose = Exclude<
  keyof typeof AI_PURPOSES,
  | 'speech'
  | 'voice-list'
  | 'send'
  | `remote-${string}`
  | 'telemetry'
  | 'github-star'
  | 'provider-login'
  | 'provider-models'
  | 'install'
  | 'models'
  | 'connector-upload'
  | 'open-brain'
  | 'service-request'
  | 'fetch'
  | 'page'
  | 'price-update'
  | 'roast'
>;

/**
 * The calls that may read this Mac during the turn through Uuli's own read tools: a chat the user
 * started, only. The panel carries a page's or another person's words with no question typed.
 * docs/decisions/2026-12-07_a-chat-reads-the-mac-live.md
 */
export const LIVE_PURPOSES: ReadonlySet<AiPurpose> = new Set<AiPurpose>(['chat']);

/**
 * Purposes Uuli no longer sends, with the words their rows had, so a row an older Uuli wrote still
 * reads in words. Never a purpose to send: a new one goes in `AI_PURPOSES`.
 */
const RETIRED_PURPOSES: Record<string, string> = {
  // Folded into Get it ready (`ready`).
  reply: 'A reply you asked Uuli to draft',
  // The sorter reads the user's replies itself (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md).
  'reply-check': 'Checking whether you took on an ask, on its own',
  // Renamed search_thoughts.
  'mcp:search_memory': 'Your AI searched what Uuli knows',
  // Folded into change_item (docs/decisions/2026-12-09_your-list-item-has-one-state.md).
  'live:take_item': 'Your chat took on an item on your list',
  'live:close_item': 'Your chat closed an item on your list',
  'live:move_item': 'Your chat moved an item on your list',
  'live:rename_item': 'Your chat renamed an item on your list',
  'live:set_agreement': 'Your chat said who agreed to an item'
};

/** A ledger row's purpose in words; anything unknown reads as it was stored. */
export function purposeLabel(purpose: string): string {
  if (Object.hasOwn(RETIRED_PURPOSES, purpose)) return RETIRED_PURPOSES[purpose];
  if (purpose.startsWith('live:')) {
    const tool = purpose.slice(5);
    return Object.hasOwn(LIVE_TOOLS, tool)
      ? LIVE_TOOLS[tool as LiveTool].label
      : `Your chat read this ${here.computer} (${tool})`;
  }
  if (purpose.startsWith('mcp:')) {
    const tool = purpose.slice(4);
    return Object.hasOwn(MCP_TOOLS, tool)
      ? MCP_TOOLS[tool as McpTool].label
      : `Your AI asked Uuli (${tool})`;
  }
  if (Object.hasOwn(AI_PURPOSES, purpose))
    return AI_PURPOSES[purpose as keyof typeof AI_PURPOSES].label;
  return purpose;
}

const AI_APPS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  grok: 'Grok Build',
  agy: 'Antigravity',
  acp: 'ACP',
  lmstudio: 'LM Studio',
  ollama: 'Ollama'
};

/** Where an install or a download went: a package's name to its registry. */
const REGISTRIES: Record<string, string> = {
  'huggingface.co': 'To Hugging Face for a dictation model',
  'models.uuli.com': 'To models.uuli.com for local models',
  homebrew: 'To Homebrew',
  npm: 'To the npm registry',
  pypi: 'To PyPI',
  'crates.io': 'To crates.io',
  'proxy.golang.org': "To Go's module proxy",
  git: "To the repo's remote, through git"
};

/** Where a ledger row went, in words. An unknown destination reads as it was stored. */
export function toLabel(to: string, profile: string | null): string {
  if (to.startsWith('installer:')) return 'To the ' + AI_APPS[to.slice(10)] + ' installer';
  if (to.startsWith('login:')) return 'To ' + AI_APPS[to.slice(6)];
  if (to === 'acp') return profile ? 'To ACP · ' + profile.slice(0, 8) : 'To ACP';
  if (to === 'mcp') return profile ? 'To ' + profile : 'To an AI you connected';
  if (to === 'phone-direct') return 'Directly to your phone';
  if (to === 'relay.uuli.com') return 'Through Uuli Relay';
  if (to === 'auth.uuli.com') return 'To Uuli accounts';
  if (to === 'Linear') return 'To Linear';
  if (to === 'open-brain') return 'To Supabase for Open Brain';
  if (to === 'elevenlabs') return 'To ElevenLabs';
  if (to === 'messages') return 'To the person, in Messages';
  if (to.startsWith('web:')) return `To ${to.slice(4)}, the page's own site`;
  if (to.startsWith('prices:')) return `To ${to.slice(7)} for public API prices`;
  if (to.startsWith('ssh:')) return 'SSH · ' + to.slice(4);
  if (to.startsWith('git:')) return `To ${to.slice(4)}, through git`;
  const registry = REGISTRIES[to];
  if (registry) return registry;
  if (to === 'ollama' || to === 'lmstudio') return 'Local · ' + AI_APPS[to] + ' (on device)';
  const app = AI_APPS[to];
  if (!app) return to;
  return `To ${app}, ${profile ?? 'default login'}`;
}

/**
 * The tools Uuli's MCP server answers, each with its words in What left this Mac. The server
 * registers exactly these names. It lives here, not in the server, so the ledger's words never
 * depend on the server's code.
 */
export const MCP_TOOLS = {
  who_am_i: { label: 'Your AI asked who you are' },
  search_thoughts: { label: 'Your AI searched what Uuli knows' },
  read_text: { label: 'Your AI read one whole text' },
  list_buckets: { label: 'Your AI looked at your buckets' },
  explore: { label: 'Your AI explored your memory map' },
  working_on: { label: "Your AI asked what you're working on" },
  my_list: { label: 'Your AI asked for your list' },
  my_day: { label: 'Your AI asked for your day' },
  app_time: { label: 'Your AI asked for app time' },
  how_i_work: { label: 'Your AI asked how you like things done' },
  my_rules: { label: 'Your AI read your privacy rules' },
  close_item: { label: 'Your AI closed an item on your list' },
  set_due: { label: 'Your AI set when an item is due' },
  capture_thought: { label: 'Your AI saved a thought to Uuli' },
  update_thought: { label: 'Your AI changed a saved thought' },
  forget_thought: { label: 'Your AI forgot a saved thought' },
  list_thoughts: { label: 'Your AI listed what you told Uuli' },
  why_believe: { label: 'Your AI asked why Uuli believes something' },
  thought_stats: { label: 'Your AI counted your saved thoughts' }
} satisfies Record<string, { label: string }>;

export type McpTool = keyof typeof MCP_TOOLS;

/**
 * Uuli's own read tools a chat's AI may call during the turn (`live/server.ts`, `/mcp/local`),
 * each with its words in What left this Mac. Each answer is its own way out, with its own row.
 * docs/decisions/2026-12-07_a-chat-reads-the-mac-live.md
 * `does` says what each is: a read gives the AI something to read, a change or a keep changes what
 * Uuli holds, an offer puts a card under the answer.
 */
export type LiveToolDoes = 'read' | 'change' | 'keep' | 'offer';

export const LIVE_TOOLS = {
  list_folder: { label: 'Your chat listed a folder', does: 'read' },
  read_file: { label: 'Your chat opened a file', does: 'read' },
  list_skills: { label: 'Your chat listed your installed skills', does: 'read' },
  inspect_window: { label: 'Your chat read a Mac window', does: 'read' },
  use_control: { label: 'Your chat used a Mac control', does: 'change' },
  run_skill: { label: 'Your chat requested a skill command', does: 'change' },
  use_skill: { label: 'Your chat read an installed skill', does: 'read' },
  search_files: { label: 'Your chat searched your files', does: 'read' },
  repo_history: { label: "Your chat read a repo's history", does: 'read' },
  read_calendar: { label: 'Your chat read your calendar', does: 'read' },
  search_messages: { label: 'Your chat searched your messages', does: 'read' },
  search_mail: { label: 'Your chat searched your mail', does: 'read' },
  uuli_help: { label: 'Your chat checked Uuli help', does: 'read' },
  search_memory: { label: 'Your chat searched what Uuli knows', does: 'read' },
  read_text: { label: 'Your chat read one whole text', does: 'read' },
  search_web: { label: 'Your chat read web search results', does: 'read' },
  read_page: { label: 'Your chat read a page', does: 'read' },
  // docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md: the browsers' own history, any day.
  search_history: { label: 'Your chat searched your browser history', does: 'read' },
  // The write tools (docs/decisions/2026-12-07_uuli-writes-on-the-mac.md): each answer says what
  // changed, never a file's text; a run's answer carries the end of its output, fenced.
  edit_file: { label: 'Your chat changed a file', does: 'change' },
  write_file: { label: 'Your chat wrote a file', does: 'change' },
  delete_file: { label: 'Your chat deleted a file', does: 'change' },
  move_file: { label: 'Your chat moved a file', does: 'change' },
  design_file: { label: 'Your chat tested a file design', does: 'read' },
  finish_file: { label: 'Your chat made a file', does: 'change' },
  make_document: { label: 'Your chat made a document', does: 'change' },
  make_spreadsheet: { label: 'Your chat made a spreadsheet', does: 'change' },
  convert_image: { label: 'Your chat changed an image', does: 'change' },
  combine_pdf: { label: 'Your chat made a PDF from pages', does: 'change' },
  offer_work_session: { label: 'Your chat offered a work session', does: 'change' },
  archive_chat: { label: 'Your chat requested chat archiving', does: 'change' },
  delete_chat: { label: 'Your chat requested chat deletion', does: 'change' },
  work_session: { label: 'Your chat checked a work session', does: 'change' },
  list_checks: { label: "Your chat listed a repo's checks", does: 'read' },
  run_check: { label: 'Your chat ran a check', does: 'read' },
  connection_tools: { label: 'Your chat inspected connected tools', does: 'read' },
  connection_call: { label: 'Your chat used a connected tool', does: 'read' },
  read_service: { label: 'Your chat read an authenticated service', does: 'read' },
  dev_server: { label: 'Your chat managed a local development server', does: 'change' },
  pull_request: { label: 'Your chat managed a code review', does: 'change' },
  request_mac_command: { label: 'Your chat requested a Mac command', does: 'offer' },
  inspect_git: { label: 'Your chat inspected Git', does: 'read' },
  run_command: { label: 'Your chat ran a command', does: 'read' },
  commit: { label: 'Your chat made a commit', does: 'change' },
  // docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md
  install_tool: { label: 'Your chat asked to install a tool', does: 'offer' },
  // The list tools (docs/decisions/2026-12-07_chat-edits-the-list.md): the list with ids, or what
  // one change did, never more.
  capability_help: { label: 'Your chat checked tool guidance', does: 'read' },
  list_items: { label: 'Your chat read your list', does: 'read' },
  change_item: { label: 'Your chat changed an item on your list', does: 'change' },
  add_item: { label: 'Your chat added to your list', does: 'change' },
  merge_items: { label: 'Your chat made items on your list one', does: 'change' },
  // The rule tools (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md): the user's
  // rules with ids, or what one change did.
  list_rules: { label: 'Your chat read your rules', does: 'read' },
  make_rule: { label: 'Your chat added to your rules', does: 'change' },
  change_rule: { label: 'Your chat changed one of your rules', does: 'change' },
  remove_rule: { label: 'Your chat removed one of your rules', does: 'change' },
  // The calendar tools (docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md): what
  // one change did, never more. The change itself stays on this Mac.
  add_event: { label: 'Your chat added to your calendar', does: 'change' },
  move_event: { label: 'Your chat moved an event on your calendar', does: 'change' },
  rename_event: { label: 'Your chat renamed an event on your calendar', does: 'change' },
  remove_event: { label: 'Your chat took an event off your calendar', does: 'change' },
  // The urgent steps after a scam (docs/decisions/2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md):
  // the AI names known steps; what goes back is Uuli's own line, never the user's words.
  folder_settings: { label: 'Your chat requested folder settings', does: 'change' },
  spawn_worker: { label: 'Your chat assigned work', does: 'offer' },
  message_worker: { label: 'Your chat followed up with a worker', does: 'change' },
  check_workers: { label: 'Your chat checked team progress', does: 'read' },
  request_access_review: { label: 'Your chat requested a team access review', does: 'offer' },
  control_workers: { label: 'Your chat managed team work', does: 'change' },
  handoff_work: { label: 'Your chat requested a handoff', does: 'offer' },
  handoff_status: { label: 'Your chat checked workflow status', does: 'read' },
  workflow_plan: { label: 'Your team checked or adjusted its plan', does: 'offer' },
  team_message: { label: 'Parallel agents coordinated their work', does: 'offer' },
  report_handoff: { label: 'Your chat reported a result', does: 'change' },
  report_blocker: { label: 'Your chat reported a blocker', does: 'change' },
  reply_to_worker: { label: 'Your chat suggested worker guidance', does: 'offer' },
  manage_handoffs: { label: 'Your chat managed handoffs', does: 'offer' },
  escalate_to_user: { label: 'Your chat asked for your decision', does: 'offer' },
  start_chats: { label: 'Your chat requested separate chats', does: 'offer' },
  open_application: { label: 'Your chat requested an app on this Mac', does: 'change' },
  request_permission: { label: 'Your chat suggested a permission', does: 'offer' },
  ask_question: { label: 'Your chat asked for a decision', does: 'keep' },
  show_image: { label: 'Your chat displayed a local image', does: 'keep' },
  share_update: { label: 'Your chat shared a progress update', does: 'keep' },
  scam_steps: { label: 'Your chat offered the steps after a scam', does: 'keep' },
  // What the user told Uuli (docs/decisions/2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md):
  // what goes back is Uuli's own line, and the lines Uuli holds about the same people as they stand,
  // through the tool's gate (docs/decisions/2026-12-09_a-telling-reaches-everything-it-is-about.md).
  note: { label: 'Your chat kept something you told it', does: 'keep' },
  // The control lines as tools (docs/decisions/2026-12-09_what-the-ai-does-it-does-with-a-tool.md):
  // each keeps its arguments on the turn or keeps one choice with Undo; nothing goes back but
  // Uuli's own line.
  forget: { label: 'Your chat forgot lines you asked it to', does: 'keep' },
  set_bucket_use: { label: 'Your chat kept what a part of your life uses', does: 'keep' },
  // A day gone by and app time, by date (docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md).
  read_day: { label: 'Your chat read your day', does: 'read' },
  app_time: { label: 'Your chat read your app time', does: 'read' },
  // Earlier chats, found and read whole (docs/decisions/2026-12-09_a-chat-can-find-and-open-earlier-chats.md).
  coordinate_chat: { label: 'Your chat checked coordination with another chat', does: 'read' },
  search_chats: { label: 'Your chat searched your earlier chats', does: 'read' },
  read_attachment: { label: 'Your chat reopened an attachment in this chat', does: 'read' },
  read_chat: { label: 'Your chat read one of your earlier chats', does: 'read' },
  // Their own sessions in other AI apps (docs/decisions/2026-12-23_a-chat-can-open-your-ai-sessions.md).
  list_ai_sessions: { label: 'Your chat listed your AI sessions', does: 'read' },
  search_ai_sessions: { label: 'Your chat searched your AI sessions', does: 'read' },
  read_ai_session: { label: 'Your chat read one of your AI sessions', does: 'read' },
  // A piece for the user to send, and how they write (docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md):
  // a card checked for its reader is kept, never sent; the voice is read through its own gate.
  draft: { label: 'Your chat wrote a draft for you', does: 'keep' },
  how_they_write: { label: 'Your chat read how you write', does: 'read' }
} satisfies Record<string, { label: string; does: LiveToolDoes }>;

export type LiveTool = keyof typeof LIVE_TOOLS;
