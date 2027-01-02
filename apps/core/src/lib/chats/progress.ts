// What a chat shows while Uuli answers (docs/decisions/2026-12-05_a-chat-shows-what-uuli-is-doing.md):
// the real steps of the answer, each as it happens, and the answer as the AI writes it. Shared by
// the server, which builds them (`lib/server/chat-progress.ts`), and the page, which shows them.

import type { AgentCli, HandoffReceipt } from '@uuli/contract';
import type { PermitAsk } from '../permits/types.ts';
import type { Permission } from './permissions.ts';
import type { ReadAsk } from './read-asks.ts';

export type ChatOfferRef = { chat: string; line: string; index: number };
export type ChatOffer = { title: string; prompt: string; provider?: AgentCli; result?: string };
export const AI_NAME = {
  claude: 'Claude',
  codex: 'Codex',
  grok: 'Grok Build',
  agy: 'Antigravity',
  acp: 'ACP',
  lmstudio: 'LM Studio',
  ollama: 'Ollama'
} as const satisfies Record<AgentCli, string>;

export function profileName({ cli, label }: { cli: AgentCli; label: string }, showDefault = true) {
  if (cli === 'acp') return activityName(cli, label);
  return AI_NAME[cli] + (showDefault || label !== 'Default' ? ' · ' + label : '');
}

/** Use the name saved with this turn, never the next turn's profile. */
export function activityName(cli: AgentCli, acpName?: string) {
  return cli === 'acp' && acpName ? acpName : AI_NAME[cli];
}

export function signInMessage(cli: AgentCli) {
  return `Uuli couldn’t use your ${AI_NAME[cli]} sign-in. Sign in again in Uuli, then retry.`;
}

/** Uuli appends this text block to a local tool result when it has created an approval card.
 * Both CLI streams carry the content, including versions that drop MCP metadata. */
export const APPROVAL_RECEIPT = 'Uuli is waiting for your approval.';
export const HANDOFF_RECEIPT = 'Uuli shows the team approval card after you end this turn.';
export const MAC_CONTROL = 'Using a Mac control';

// Only the live permission card knows whether a control is waiting. Navigation
// can proceed without a card. Keep window labels and entered text out of progress.
export function controlApproval(asks: readonly PermitAsk[]) {
  const action = asks.find((ask) => ask.local?.control)?.local?.control;
  if (action === 'press') return 'Waiting for your approval to press a Mac control';
  if (action === 'fill') return 'Waiting for your approval to fill a field';
}

export const FILE_RECEIPT = 'Uuli applied the file change on this computer.';
export const WEB_TIMEOUT =
  'Web search timed out. No findings were returned. Continue with confirmed information and leave unverified details open.';
export const WEB_LIMIT =
  'Web search stopped after too many lookups. Continue with confirmed information. Only retry with a narrower public question.';

/** One real step of an answer. Its words carry counts, plain dates and the user's own words only. */
export interface Step {
  native?: { command?: string; paths?: string[]; output?: string; exit?: number };
  /** The AI actually asked for this answer, even if the user later changes providers. */
  provider?: AgentCli;
  /** Reviewed display name for a registered ACP agent. Older turns have only the CLI. */
  acpName?: string;
  /** The requested model, when the provider was given one. */
  model?: string;
  kind:
    | 'read'
    | 'memory'
    | 'voice'
    | 'ask'
    | 'think'
    | 'tool'
    | 'search'
    | 'command'
    | 'write'
    | 'check';
  /** What Uuli or the AI is doing, in the present tense: "Checking your Google Calendar for Dec 5 to 7". */
  text: string;
  /** What it found or how it ended: "6 events", "3 list items and 2 messages". */
  detail?: string;
  /** When it started and ended, in milliseconds since the answer started. */
  at: number;
  end?: number;
  failed?: boolean;
  /** A tool step: the service it used and what it did there, for the folded line. */
  done?: string;
}

export type DecisionReceipt = { id: string; text: string; at: number; seq: number };
export type DecisionEntry = string | DecisionReceipt;
export const decisionText = (entry: DecisionEntry) =>
  typeof entry === 'string' ? entry : entry.text;

export interface ChatUpdate {
  seq?: number;
  /** Older updates only have elapsed time and live on the final answer. */
  id?: string;
  after?: string;
  sentAt?: number;
  savedNote?: Trail['savedNote'];
  savedTask?: Trail['savedTask'];
  text: string;
  at: number;
  provider: AgentCli;
  acpName?: string;
}

/** Safe for the sidebar, including private chats. No tool names or chat text. */
export interface ChatActivity {
  blocked?: boolean;
  started: number;
  last: number;
  updates: number;
  review?: boolean;
  fileReviews?: number;
  fileReviewIds?: string[];
  fileRevision?: number;
  workApproval?: ProgressView['workApproval'];
  provider?: AgentCli;
}

export interface FollowUp {
  at?: number;
  seq?: number;
  line: string;
  delivery: 'sent' | 'unknown';
}

export interface ProgressView {
  images?: GeneratedImage[];
  contextReport?: import('./context.ts').ContextReport;
  followUps?: FollowUp[];
  started?: number;
  /** Revisions refresh the chat without streaming card contents. */
  cardRevision?: number;
  workApproval?: 'start' | 'commands';
  fileRevision?: number;
  updates?: ChatUpdate[];
  lastActivity?: number;
  decisions?: DecisionEntry[];
  stopLine?: string;
  steps: Step[];
  /** The answer so far, as the AI writes it, with Uuli's own control lines held back. */
  draft: string;
  /** How long the answer has taken, when this view was made. */
  ms: number;
}

/**
 * A line of Uuli's own about an answer: a clash, what a day holds, what a tool did or did not do,
 * what a check found. Shown beside the answer (`Asides.svelte`), never written into it, and never
 * sent to an AI as part of the answer. `sentence` is the line of the answer it is about, as the
 * answer shows it, when it is about one.
 */
export interface Aside {
  text: string;
  sentence?: string;
}

/** What is kept under an answer once it is in: the steps and one line that sums them up. */
export interface PageVisit {
  host: string | null;
  outcome: 'fetched' | 'cached' | 'unavailable';
}

export type HandoffAgent = {
  spec?: import('../permits/types.ts').WorkerSpec;
  id: string;
  name: string;
  icon: string;
};
export type HandoffCardMeta = {
  direction: 'incoming' | 'outgoing';
  runId: string;
  taskId: string;
  stageId: string;
  stageName: string;
  role?: string;
  peerTaskId?: string;
  deltaFiles?: string[];
  attempt: number;
  isRework?: boolean;
  fromAgent?: HandoffAgent;
  toAgent: HandoffAgent;
  peerChatId?: string;
  peers?: { agent: HandoffAgent; chat: string; taskId?: string }[];
  branch?: string;
  goal?: string;
  summary?: string;
  blockers?: { id: string; file?: string; line?: number; summary: string }[];
  artifacts?: { title: string; content: string }[];
  checkGroups?: { agent: string; checks: Omit<HandoffReceipt['checks'][number], 'detail'>[] }[];
  checks?: { passed: number; failed: number };
  changedFiles?: number;
  brief?: string;
  instructions?: string;
  prompt?: string;
};

export interface GeneratedImage {
  delivery?: 'pending' | 'rendered' | 'failed';
  position?: { at: number; seq: number };
  alt?: string;
  id: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  width?: number;
  height?: number;
}

export interface Trail {
  imageReviewRun?: string;
  missingImages?: number;
  teamActions?: {
    id: string;
    run: string;
    task?: string;
    attempt?: number;
    at: number;
    label: string;
  }[];
  /** Parent messages sent from Team chat. The nonce deduplicates the user's send. */
  teamRun?: string;
  teamNonce?: string;
  images?: GeneratedImage[];
  handoff?: HandoffCardMeta;
  internalPrompt?: boolean;
  runs?: { id: string; title: string; status: string }[];
  profileReply?: true;
  invitation?: { slug: string; brief: string };
  guest?: {
    id: string;
    name: string;
    icon: string;
    role: string;
    brief: string;
    folder: string;
    revision: string;
    joined: boolean;
    direct: boolean;
    automatic: boolean;
    recent?: boolean;
    excerpts?: number;
    always?: boolean;
  };
  checkout?: { summary: string; paths: string[]; session?: string; parent?: string };
  contextReport?: import('./context.ts').ContextReport;
  carry?: string[];
  excerpts?: string[];
  followUps?: FollowUp[];
  blocked?: boolean;
  /** Original send time, even if a queued message moves after its pending answer. */
  sentAt?: number;
  /** Independent updates following this line. The answer references them by id. */
  posts?: ChatUpdate[];
  postIds?: string[];
  updates?: ChatUpdate[];
  /** Confirmed clicks after a line was saved. Kept out of the words sent to the AI. */
  cardActions?: { key: string; text: string; at?: number; seq?: number }[];
  savedNote?: { id: string; change: number };
  savedTask?: { id: string; version: string };
  reviewed?: boolean;
  hasFiles?: boolean;
  decisions?: DecisionEntry[];
  attachments?: boolean;
  stopped?: boolean;
  signIn?: { cli: AgentCli; id?: string };
  claudeStop?: import('./claude-recovery.ts').ClaudeStop;
  diagnostic?: { reference: string; request: string };
  chatOffers?: ChatOffer[];
  pages?: PageVisit[];
  steps: Step[];
  ms: number;
  /** "Checked your Google Calendar and read 4 things in memory". */
  summary: string;
  /** Uuli's own lines about the answer, shown beside it (`Asides.svelte`). */
  asides?: Aside[];
  /** Folders a read tool could not open, each offered under the answer (`read-asks.ts`). */
  readAsks?: ReadAsk[];
  permissions?: Permission[];
  handledAccess?: true;
}

/** Seconds as a person says them: "12 s", "1 min 4 s". */
export function took(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
}

/** Each display row represents one activity across the turn, including calls with different queries. */
export interface ActivityRow extends Step {
  key: string;
  count: number;
  failures: number;
}

export const ACTIVITY_PAGE = 3;

export function activityRows(steps: readonly Step[]): ActivityRow[] {
  const rows = new Map<string, ActivityRow>();
  for (const [index, step] of steps.entries()) {
    const key = step.native ? 'native:' + index : step.kind + ':' + (step.done ?? step.text);
    const previous = rows.get(key);
    // A slower call in the group may still be running after a later one has finished.
    // Keep its position too. A completed repeat must not jump ahead of a newer active tool.
    if (previous && previous.end === undefined && step.end !== undefined) {
      previous.count++;
      if (step.failed) previous.failures++;
      continue;
    }
    rows.delete(key);
    rows.set(key, {
      ...step,
      // Older chats saved an empty search as a message.
      ...(step.kind === 'memory' && step.detail === 'nothing close to this'
        ? { detail: undefined }
        : {}),
      key,
      count: (previous?.count ?? 0) + 1,
      failures: (previous?.failures ?? 0) + (step.failed ? 1 : 0)
    });
  }
  // Most recent last, with active groups kept in view.
  return [...rows.values()].sort(
    (a, b) => Number(a.end === undefined) - Number(b.end === undefined)
  );
}

/** Only while waiting for an answer. Between tool results and the next stream event there
 * can be no open step. Show that wait without reopening a tool or changing the saved trail. */
export function liveActivityRows(
  steps: readonly Step[],
  all = false,
  waiting?: string
): ActivityRow[] {
  const rows = activityRows(steps);
  if (waiting) {
    const control = rows.find(
      (row) => row.kind === 'tool' && row.end === undefined && row.text === MAC_CONTROL
    );
    if (control) control.text = waiting;
  }
  const last = rows.at(-1);
  if (last && last.end !== undefined) {
    rows.push({
      kind: 'ask',
      key: 'pending',
      text: 'Waiting for the next step',
      at: last.end,
      count: 1,
      failures: 0
    });
  }
  return all ? rows : rows.slice(-ACTIVITY_PAGE);
}
