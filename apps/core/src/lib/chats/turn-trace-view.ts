// The words and numbers "What this turn saw" shows. The trace is read from a file an older build
// may have written, so every field is treated as maybe missing: a missing one shows nothing.
import {
  CALL_PART_WORDS,
  CUT_WORDS,
  POOL_WORDS,
  WHY_WORDS,
  tokensFor,
  type HeldLine,
  type PoolTrace,
  type TracedCall,
  type TurnTrace,
  type Why
} from './turn-trace.ts';

const count = new Intl.NumberFormat('en-US');

/** A number of characters, with thousands marked. */
export const chars = (n: number): string => `${count.format(n)} characters`;

export interface Bar {
  /** How full the bar is, 0 to 100. */
  fill: number;
  over: boolean;
  words: string;
}

/** A budget bar: the characters used of the budget, never fuller than full. Null without both. */
export function budgetBar(used: number | undefined, budget: number | undefined): Bar | null {
  if (typeof used !== 'number' || typeof budget !== 'number') return null;
  const words = `${count.format(used)} of ${count.format(budget)}`;
  if (budget <= 0) return { fill: used > 0 ? 100 : 0, over: used > 0, words };
  return {
    fill: Math.min(100, Math.round((used / budget) * 100)),
    over: used > budget,
    words
  };
}

type Parts = Partial<TurnTrace['parts']>;

/** Each part's label, in the order shown: a part added to the trace fails the type check here. */
const PART_WORDS: Record<keyof TurnTrace['parts'], string> = {
  background: 'Background',
  history: 'History',
  otherChats: 'Other chats',
  question: 'Question'
};

/** The prompt's parts as counted before sealing, each with its characters. */
export function partsView(parts: Parts | undefined): { label: string; chars: number }[] {
  return (Object.keys(PART_WORDS) as (keyof Parts)[]).flatMap((key) => {
    const n = parts?.[key];
    return typeof n === 'number' ? [{ label: PART_WORDS[key], chars: n }] : [];
  });
}

type Request = Partial<Pick<TracedCall, 'system' | 'prompt'>>;

/** The AI call that wrote the answer, or undefined when none went or the trace is older. */
export const answerCall = (trace: Partial<TurnTrace>): TracedCall | undefined =>
  trace.calls?.find((c) => c.kind === 'ai' && c.part === 'answer');

/** A timeline row's facts in one line: where in the turn, model, time, tokens, characters back. */
export function callNote(c: Partial<TracedCall>): string {
  return [
    c.part ? (CALL_PART_WORDS[c.part] ?? c.part) : '',
    c.model ?? '',
    typeof c.ms === 'number' ? `${count.format(c.ms)} ms` : '',
    typeof c.tokens === 'number' ? `${count.format(c.tokens)} tokens` : '',
    typeof c.response === 'string' ? chars(c.response.length) : '',
    c.ok === false ? `failed${c.why ? ` (${c.why})` : ''}` : ''
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A step's words as one text to copy: what went, then what came back, each headed. */
export const callText = (c: Partial<TracedCall>): string =>
  (
    [
      ['System', c.system],
      [c.kind === 'tool' ? 'Arguments' : 'Prompt', c.prompt],
      ['Response', c.response]
    ] as const
  )
    .filter(([, t]) => typeof t === 'string' && t)
    .map(([head, t]) => `${head}\n${t}`)
    .join('\n\n');

/** The characters a request sent, its system text and prompt as they went. */
export const sentChars = (r: Request): number =>
  (typeof r.system === 'string' ? r.system.length : 0) +
  (typeof r.prompt === 'string' ? r.prompt.length : 0);

/** A request's system text and prompt, as one text to copy. */
export const requestText = (r: Request): string =>
  [r.system, r.prompt].filter((t) => typeof t === 'string' && t).join('\n\n');

/** The estimated tokens of what a request sent: characters divided by 4. */
export const tokensOf = (r: Request): number => tokensFor(sentChars(r));

/** A pool's or section's counts: sent of found, and what was never read. Nothing without them. */
export function countWords(c: Partial<Pick<PoolTrace, 'sent' | 'found' | 'unread'>>): string {
  if (typeof c.sent !== 'number' || typeof c.found !== 'number') return '';
  const unread =
    typeof c.unread === 'number' && c.unread > 0
      ? `, ${count.format(c.unread)} more never read (past its read cap)`
      : '';
  return `${count.format(c.sent)} sent of ${count.format(c.found)} found${unread}`;
}

/** Why recall picked a line, with its meaning score when the search gave one. */
export function whyWords(why: Partial<Why> | undefined): string {
  if (!why?.kind) return '';
  const head = WHY_WORDS[why.kind] ?? why.kind;
  const score = typeof why.score === 'number' ? ` (score ${why.score.toFixed(2)})` : '';
  return `${head}${score}${why.note ? `: ${why.note}` : ''}`;
}

/** A pool's name in words, or the pool as written when this build does not know it. */
export const poolWords = (pool: string | undefined): string =>
  pool ? (POOL_WORDS[pool as keyof typeof POOL_WORDS] ?? pool) : '';

/** Why a line was cut, in words. */
export const cutWords = (why: string | undefined): string =>
  why ? (CUT_WORDS[why as keyof typeof CUT_WORDS] ?? why) : '';

/** What the gate did with a held line. */
export function heldWords(h: Partial<HeldLine>): string {
  const what =
    h.went === 'stand-in'
      ? h.standIn
        ? `stand-in "${h.standIn}"`
        : 'stand-in'
      : h.went === 'left out'
        ? 'left out'
        : '';
  return [h.category, what].filter(Boolean).join(': ');
}

/** A tool call's arguments as one line of text. */
export function argsText(args: unknown): string {
  if (args === undefined) return '';
  try {
    return JSON.stringify(args) ?? '';
  } catch {
    // A value JSON cannot hold (a cycle) still shows as something rather than breaking the panel.
    return String(args);
  }
}

/** Count each top-level AI request once. Model steps can repeat the provider's totals. */
export function usageFor(calls: readonly TracedCall[]) {
  const requests = calls.filter((c) => c.kind === 'ai');
  const sum = (key: 'tokens' | 'inputTokens' | 'outputTokens') => {
    const known = requests.flatMap((c) =>
      typeof c[key] === 'number' && Number.isSafeInteger(c[key]) && c[key]! >= 0 ? [c[key]!] : []
    );
    return { known: known.length, value: known.length ? known.reduce((a, b) => a + b, 0) : null };
  };
  return {
    count: requests.length,
    total: sum('tokens'),
    input: sum('inputTokens'),
    output: sum('outputTokens')
  };
}
