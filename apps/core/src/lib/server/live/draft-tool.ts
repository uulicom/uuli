// A piece of writing is what the chat's AI declares: `draft` makes a card of what it wrote for the
// user to send, and `how_they_write` gives it the user's voice for one reader when it is about to
// write. Nothing here reads the user's words or the answer's: who a card is for is the call's
// `to`, looked up by the one matcher (`gate/reader.ts`), and no `to` is the user's own screen.
// No code reads the piece for a rule: the AI was told every rule (`gate/going-out.ts`) and names
// the rules it wrote around as ids (`around`), said on the card; what to check before sending is
// lines it names (`check_lines`), said from state by id. Voice samples leave only on a `how_they_write` call, through its own gate and
// the ledger, and only with "Let my AI study how I write" on.
// Decisions: docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md,
// docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md.
import { voiceStudySwitch } from '#lib/capabilities.ts';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DRAFT_AS, DRAFT_CHARS, type ChatDraft, type DraftAs } from '#lib/draft-cards.ts';
import { saveOn } from '../chat-saves.ts';
import { beforeYouSend } from '../drafts.ts';
import { noDash } from '../no-dash.ts';
import { OWN, type Reader } from '../gate/audience.ts';
import type { Gate } from '../gate/index.ts';
import { openOutCheck, type OutLeft } from '../gate/going-out.ts';
import { openReaders, type ReadersOf } from '../gate/reader.ts';
import type { SentLine } from '../recall/index.ts';
import { voiceContext, type VoiceContext } from '../writing/context.ts';
import { REGISTER_LABEL, REGISTERS, type Register } from '../writing/register.ts';
import { FACTS_RULE, FILL_RULE, PUBLIC_RULE } from '../writing/rules.ts';
import { writingChoice } from '../writing/state.ts';
import { said, type LiveRead } from './lines.ts';
import type { LiveTool } from '../ai/purposes.ts';
import type { LiveTurn } from './turn.ts';

/** One card as the turn keeps it: the card, its reader, and the rules it was written around. */
interface Kept {
  draft: ChatDraft;
  reader: Reader;
  left: OutLeft[];
}

/** The voice a turn's `how_they_write` gave, for "Not like me" under the answer. */
export type VoiceUsed = Pick<VoiceContext, 'register' | 'examples' | 'guide' | 'studied' | 'cited'>;

/** What a turn's two tools made, by the turn. */
interface Made {
  cards: Kept[];
  voice: VoiceUsed | null;
  /** The lines the turn's prompt numbered, for `check_lines` (set by the caller). */
  prompt: () => readonly SentLine[];
}

const made = new WeakMap<object, Made>();
const madeOn = (turn: object): Made => {
  let m = made.get(turn);
  if (!m) made.set(turn, (m = { cards: [], voice: null, prompt: () => [] }));
  return m;
};

/** Gives `check_lines` the lines a turn's prompt numbered; a tool's own lines are on the turn. */
export function draftLinesOn(turn: object, lines: () => readonly SentLine[]): void {
  madeOn(turn).prompt = lines;
}

/** The cards a turn made, in their order. */
export const draftsOf = (turn: object | null | undefined): ChatDraft[] =>
  turn ? (made.get(turn)?.cards ?? []).map((c) => c.draft) : [];

/** The rules a turn's cards were written around, each rule once per reader. */
export function draftChecksOf(turn: object | null | undefined): { left: OutLeft[] } {
  const cards = (turn && made.get(turn)?.cards) || [];
  const all = cards.flatMap((c) => c.left);
  return {
    left: all.filter((x, i) => all.findIndex((y) => y.rule === x.rule && y.who === x.who) === i)
  };
}

/** The voice a turn's `how_they_write` gave, or null when it was not called. */
export const voiceOf = (turn: object | null | undefined): VoiceUsed | null =>
  (turn && made.get(turn)?.voice) || null;

/** What a `draft` call may pass. */
export interface DraftArgs {
  to?: unknown;
  as?: unknown;
  text?: unknown;
  around?: unknown;
  replaces?: unknown;
  check_lines?: unknown;
}

/** What a call made, and what the AI is told back. */
export interface DraftTaken {
  said: string;
  card: ChatDraft | null;
}

const strings = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && !!s.trim()) : [];
const numbers = (x: unknown): number[] =>
  Array.isArray(x) ? x.filter((n): n is number => Number.isInteger(n)) : [];

/**
 * One `draft` call: the reader its `to` names, the rules it says it wrote around for that reader,
 * and the card kept on the turn. A `replaces` number that names a card of this answer writes it
 * again in its place. The screen's words have each stand-in in the words that reader may see.
 */
export async function takeDraft(
  turn: object & Partial<Pick<LiveTurn, 'standIns' | 'now' | 'lines'>>,
  a: DraftArgs,
  readers?: ReadersOf
): Promise<DraftTaken> {
  const now = turn.now ?? new Date();
  // No em-dash on screen, as in every answer (`no-dash.ts`); the words are otherwise the call's.
  const text = typeof a.text === 'string' ? noDash(a.text.trim()).slice(0, DRAFT_CHARS) : '';
  if (!text) return { said: 'No card was made: give the piece in text.', card: null };
  const as: DraftAs = (DRAFT_AS as readonly unknown[]).includes(a.as) ? (a.as as DraftAs) : 'text';
  const to = typeof a.to === 'string' && a.to.trim() ? a.to.trim().slice(0, 80) : null;
  const reader: Reader = to ? (readers ?? (await openReaders()))(to) : OWN;
  const m = madeOn(turn);
  const notes: string[] = [];
  const was =
    typeof a.replaces === 'number' ? m.cards.find((c) => c.draft.n === a.replaces) : undefined;
  if (a.replaces !== undefined && !was)
    notes.push(`No card ${String(a.replaces)} is under this answer, so this is a new card.`);
  const check = await openOutCheck(reader);
  const left = check.around(strings(a.around));
  const swapped = turn.standIns ? turn.standIns.swap(text, reader) : text;
  const shown = turn.standIns ? turn.standIns.final(swapped, OWN) : swapped;
  const studied = (await writingChoice().catch(() => null))?.study === true;
  const n = was?.draft.n ?? Math.max(0, ...m.cards.map((c) => c.draft.n)) + 1;
  const named = numbers(a.check_lines);
  const before = named.length
    ? await beforeYouSend(named, [...m.prompt(), ...(turn.lines ?? [])], { now }).catch(() => null)
    : null;
  const draft: ChatDraft = {
    n,
    to,
    as,
    text: shown,
    ...(studied ? {} : { unstudied: true as const }),
    ...(before ? { before } : {})
  };
  const kept: Kept = { draft, reader, left };
  if (was) m.cards[m.cards.indexOf(was)] = kept;
  else m.cards.push(kept);
  const whom = to ? `for ${to}` : 'for them to keep';
  return {
    said: [
      `Card ${n} shows under your answer, ${whom}, with its own Copy. Do not write the piece again in your answer.`,
      ...(check.rules.length
        ? [
            `${check.rules.length} audience rules apply. You marked ${left.length} as written around. Review the recipient copy for indirect disclosures and use replaces: ${n} to revise.`
          ]
        : []),
      `Draft wording (private references kept as stand-ins): ${JSON.stringify(text)}`,
      ...(before
        ? [
            `A Before you send note is visible. If the lines only support the draft, revise card ${n} with replaces and omit check_lines.`
          ]
        : []),
      ...notes
    ].join(' '),
    card: draft
  };
}

/** What a `how_they_write` call may pass. */
export interface VoiceArgs {
  to?: unknown;
  register?: unknown;
  about?: unknown;
}

/** What the AI is told with the voice: write as them, from what it is given. */
export const WRITE_AS_THEM = `Write it so it reads as if they wrote it themselves: their words, sentence length and rhythm, how they open and close, their punctuation, capitalisation, emoji and humour. What they told Uuli about their writing wins over everything else. Their own passages are there so you hear the voice: never copy them, and never take facts, names or numbers from them. Their usual style is a guide. Use the length, tone and details this request calls for. Never use em-dashes. ${FACTS_RULE} ${FILL_RULE} ${PUBLIC_RULE}`;
const NOT_STUDIED = `Uuli has not studied how they write. If asked, the switch is “${voiceStudySwitch}” in Settings > Memory & writing. Keep it plain and direct in short sentences, and do not sound like a copywriter.`;

/**
 * One `how_they_write` call: the voice for one reader in one register, every line through the
 * tool's gate (`voiceContext`). Samples go only with the study switch on; with it off, what the
 * user said about their writing and what their edits taught. Kept on the turn for the answer.
 */
export async function howTheyWrite(
  turn: object,
  a: VoiceArgs,
  gate: Gate,
  readers?: ReadersOf
): Promise<LiveRead> {
  const register: Register = (REGISTERS as readonly unknown[]).includes(a.register)
    ? (a.register as Register)
    : 'texting';
  const to = typeof a.to === 'string' && a.to.trim() ? a.to.trim().slice(0, 80) : null;
  const reader = to ? (readers ?? (await openReaders()))(to) : null;
  const about = typeof a.about === 'string' && a.about.trim() ? a.about.trim() : null;
  const voice = await voiceContext(about ?? `a ${REGISTER_LABEL[register]} piece`, register, {
    gate,
    ...(reader?.to === 'someone' ? { reader } : {})
  });
  madeOn(turn).voice = {
    register: voice.register,
    examples: voice.examples,
    guide: voice.guide,
    studied: voice.studied,
    cited: voice.cited
  };
  return said(
    [
      `How they write, ${REGISTER_LABEL[register]}${to ? `, to ${to}` : ''}:`,
      ...(voice.name ? [voice.name] : []),
      voice.text || NOT_STUDIED,
      ...(voice.text && !voice.studied ? [NOT_STUDIED] : []),
      WRITE_AS_THEM
    ].join('\n\n')
  );
}

/** The tool descriptions, said once here so the tests read the same words. */
export const DRAFT_DESCRIPTION = `Use only for a requested file save, an accepted Make idea, or a piece that requires recipient checks for audience rules, private references or conflicting facts. For ordinary writing, answer directly in Markdown instead. Uuli shows each as a card under your answer with its own Copy, and checks it for the person it is for. to: who it is for: their name when you know it from what you are given, else their role in English ("your partner", "your manager"), whatever language the user wrote in; leave it out for a piece that is the user's own. text: the piece alone, ready to paste, line breaks as they should be sent. around: the ids of the rules you wrote it around. check_lines: optional. Include only unresolved conflicts that could change whether they send the draft. The card shows those records on screen. Never write the piece in your answer too. For a revision, keep the latest set together in order, including unchanged companion pieces, unless they request a subset or removal. Respect corrections, changes of reader and current privacy rules. If it was in another chat, find it with search_chats and open it with read_chat. The card stays in this chat. Use save only when they request a separate file or their drafts folder. A quote in your answer is only a quote.`;
export const VOICE_DESCRIPTION = `How the user writes, so a piece sounds like them: Use when asked to match their personal voice or when their usual correspondence matters. Skip for self-contained wording, even when a tone is specified. register: texting, team-chat, long-form or spoken, by where it goes. to: who it is for, as in draft. about: what the piece is about, in a few words. Their own lines in it are to hear the voice only.`;

/**
 * Registers `draft` and `how_they_write` on a chat turn's server. `read` answers a read through
 * the tool's gate and the ledger, numbered like every read (`answer` in `server.ts`).
 */
export function registerDraft(
  server: McpServer,
  turn: LiveTurn,
  read: (work: (gate: Gate) => Promise<LiveRead>) => Promise<{
    content: { type: 'text'; text: string }[];
    isError?: boolean;
  }>
): void {
  server.registerTool(
    'draft' satisfies LiveTool,
    {
      title: 'A piece for the user to send',
      description: DRAFT_DESCRIPTION,
      inputSchema: {
        to: z.string().max(80).optional(),
        as: z.enum(DRAFT_AS),
        text: z.string().min(1).max(DRAFT_CHARS),
        around: z.array(z.string()).optional(),
        replaces: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('The number of the card under this answer that this call writes again'),
        check_lines: z.array(z.number().int()).max(2).optional(),
        save: z
          .boolean()
          .optional()
          .describe(
            'True only for a separate file in Uuli Drafts. Keeping text in chat needs no file'
          ),
        title: z.string().max(80).optional().describe('A short title for the saved piece')
      }
    },
    async (a) => {
      const r = await takeDraft(turn, a);
      // A save they asked for keeps the card's own words (`chat-saves.ts`).
      const saved =
        r.card && !turn.tools.makeIdea
          ? saveOn(turn, { title: a.title ?? '', body: r.card.text }, r.card.n, a.save)
          : null;
      return {
        content: [{ type: 'text' as const, text: saved ? `${r.said} ${saved}` : r.said }],
        ...(r.card ? {} : { isError: true })
      };
    }
  );
  server.registerTool(
    'how_they_write' satisfies LiveTool,
    {
      title: 'How the user writes',
      description: VOICE_DESCRIPTION,
      inputSchema: {
        register: z.enum(REGISTERS),
        to: z.string().max(80).optional(),
        about: z.string().max(400).optional()
      }
    },
    (a) => read((gate) => howTheyWrite(turn, a, gate))
  );
}
