// What one chat turn saw, kept for a developer while "Show what each chat turn saw (debug)" is on.
// Plain types and words only, so the page and the server share them.
// docs/decisions/2026-12-09_a-chat-turn-shows-what-it-saw.md

/** Why recall picked a line, as far as its code knows. */
export type WhyKind = 'working' | 'window' | 'always' | 'meaning' | 'words' | 'named' | 'order';

export interface Why {
  kind: WhyKind;
  /** A meaning match's score, when the search gave one. */
  score?: number;
  /** What more the code knows: which always-sent part, what the question named. */
  note?: string;
}

export const WHY_WORDS: Record<WhyKind, string> = {
  working: 'Working set: cited by the last answer, or nearest a correction',
  window: 'Inside the time asked about',
  always: 'Always sent',
  meaning: 'Meaning match',
  words: 'Word match',
  named: 'Named in the question',
  order: 'Order'
};

/** The budgets recall fills, each on its own; `rest` is the one the other sections share. */
export type Pool = 'ahead' | 'day' | 'list' | 'told' | 'working' | 'passages' | 'rest';

export const POOL_WORDS: Record<Pool, string> = {
  ahead: 'Coming up',
  day: 'The day asked about',
  list: 'The list and a day ahead',
  told: 'What they told Uuli',
  working: 'Working set',
  passages: 'Word for word',
  rest: 'Everything else'
};

/** One line the turn sent, with where it came from and why. */
export interface TraceLine {
  n?: number;
  text: string;
  /** The line's cite: its kind, then the claim, node, passage, item or event id. */
  cite: string;
  refs?: string[];
  at?: string;
  label?: string;
  section: string;
  pool: Pool;
  why: Why;
  /** The answer cited it, in a sentence or its Used line. */
  used?: true;
}

export type CutWhy = 'budget' | 'section-closed' | 'cap' | 'repeat' | 'working-repeat' | 'history';

export const CUT_WORDS: Record<CutWhy, string> = {
  budget: 'Over its budget',
  'section-closed':
    'Its section had closed (an ordered section stops at its first line that does not fit)',
  cap: "Over its section's cap",
  repeat: 'A repeat of a line already gathered',
  'working-repeat': 'Already sent in the working set',
  history: 'Conversation history cut for length'
};

export interface CutLine {
  text: string;
  section: string;
  why: CutWhy;
  n?: number;
  cite?: string;
}

/** A line the privacy gate held: the user's own screen, so its words show. */
export interface HeldLine {
  n?: number;
  text: string;
  /**
   * Recall's section; `other-chats` for the user's other chats, `conversation` for this chat's
   * earlier turns, `tools` for a read tool's.
   */
  section: string;
  category: string;
  went: 'stand-in' | 'left out';
  standIn?: string;
}

export interface SectionTrace {
  section: string;
  heading: string;
  pool: Pool;
  /** The budget of the pool most of its lines filled. */
  budget: number;
  chars: number;
  found: number;
  sent: number;
  lines: TraceLine[];
}

export interface PoolTrace {
  pool: Pool;
  budget: number;
  chars: number;
  found: number;
  sent: number;
  /** Lines never read, past a read cap before packing: the list's open items past its first. */
  unread?: number;
}

/** The same thing sent twice in one turn: one id, or near-identical words. */
export interface Duplicate {
  by: 'id' | 'text';
  key: string;
  places: string[];
}

export interface ToolCallTrace {
  tool: string;
  /** As the AI sent them, before the tool checked them. */
  args: unknown;
  chars: number;
  ms: number;
  /** The tool refused the call or failed. */
  error?: true;
}

/** Where in the turn a step ran: before the answer, the answer's own AI call, its tools, after it. */
export type CallPart = 'before' | 'answer' | 'tools' | 'after';

export const CALL_PART_WORDS: Record<CallPart, string> = {
  before: 'Before the answer',
  answer: 'The answer',
  tools: 'A tool call during the answer',
  after: 'After the answer'
};

/**
 * One step of a turn's timeline: a call through `callAi`, one model request or tool call inside
 * it (read from Claude's or Codex's stream), or a step on this Mac with no AI (name and timing only).
 */
export interface TracedCall {
  kind: 'ai' | 'model' | 'tool' | 'local';
  part: CallPart;
  /** An AI call's purpose (its gate's exit); a tool's name; a local step's name. */
  purpose: string;
  label: string;
  model: string | null;
  effort: string | null;
  /** Milliseconds from the turn's start. */
  at: number;
  ms: number;
  /** What the AI app said it used, when it said. */
  tokens: number | null;
  inputTokens?: number;
  outputTokens?: number;
  schemaChars?: number;
  driver?: 'codex-app' | 'claude-sdk';
  /** The system text as it went, with the tool and turn rules added (an AI call only). */
  system?: string;
  /** An AI call's prompt; a tool's arguments; what a later model request was given back. */
  prompt?: string;
  /** What came back, as it came: stand-ins still in place, before Uuli read it. */
  response?: string;
  ok: boolean;
  /** Why a call failed, as `callAi` says it. */
  why?: string;
  /** An AI call's model requests and tool calls, in order, read from its stream. */
  steps?: TracedCall[];
}

export interface TurnTrace {
  chat: string;
  message: string;
  at: string;
  question: string;
  /** The prompt's parts in characters, counted before the gate sealed them: close, not exact. */
  parts: {
    background: number;
    history: number;
    otherChats: number;
    question: number;
  };
  pools: PoolTrace[];
  sections: SectionTrace[];
  cut: CutLine[];
  held: HeldLine[];
  duplicates: Duplicate[];
  tools: ToolCallTrace[];
  /** The numbers the answer cited. */
  used: number[];
  /** What the note tool kept from the user's message, after the answer. */
  noted: string[];
  /** Every step the turn ran, in the order they started, each AI call exactly as it went, after the gate. */
  calls: TracedCall[];
}

/** The estimate of tokens for a number of characters. */
export const tokensFor = (chars: number): number => Math.round(chars / 4);
