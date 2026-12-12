// scam_steps: the card of urgent steps after the user acted on a scam, written by the chat's AI
// (docs/decisions/2026-12-09_the-scam-card-is-the-ais-own-steps.md). The AI reads the user's line
// in any words, decides that they acted on a scam and words each step itself. Uuli only checks
// what the AI declared, exactly: a step's link is left out and a number stays only when it is in
// the user's message or a line a tool read this turn (formats, never meaning); a step's `item`
// must be an open item on the list, by id. One card a chat: a later call replaces this turn's
// steps, and the chat's older cards are marked replaced. Nothing here reads the user's words.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { memory } from '@uuli/memory';
import { STEP_CHARS, STEPS_MAX, type ScamFollowUp, type ScamStep } from '#lib/chats/scam-steps.ts';
import { OWN } from '../gate/audience.ts';
import { maskRuns, type MaskKind } from '../their-words.ts';
import { listRow } from '../truth/list.ts';
import type { LiveTurn } from './turn.ts';

/** The card each turn made, by the turn: read once when the answer is kept (`ask.ts`). */
const offered = new WeakMap<object, ScamFollowUp>();

/** What a call may pass: steps with words, each with the id of the open item it already is. */
export interface ScamArgs {
  steps?: { text?: unknown; item?: unknown }[];
}

/** A step's words with what may not be in it left out, and what was. */
interface Checked {
  text: string;
  links: number;
  numbers: number;
}

/** The digits of a run, so "0800 123 456" and "0800-123-456" are one number. */
const digitsOf = (run: string) => run.replace(/\D/g, '');

/** Every number and code in the turn's sources, as digits, read by the one mask's own runs. */
function numbersIn(sources: readonly string[]): Set<string> {
  const known = new Set<string>();
  for (const s of sources)
    maskRuns(s, (kind, real) => {
      if (kind !== 'link') known.add(digitsOf(real));
      return real;
    });
  return known;
}

/**
 * A step's words with every link left out, and every number or code that is in no source of the
 * turn (`known`; null keeps every number). The runs are the ones the mask finds in someone's
 * words (`maskRuns`): the same formats, not a second reading.
 */
export function withoutNewContacts(text: string, known: ReadonlySet<string> | null): Checked {
  let links = 0;
  let numbers = 0;
  const out = maskRuns(text, (kind: MaskKind, real: string) => {
    if (kind === 'link') {
      links++;
      return '';
    }
    if (!known || known.has(digitsOf(real))) return real;
    numbers++;
    return '';
  });
  const tidy = links || numbers ? out.replace(/\s+([.,;:!?])/g, '$1').replace(/\s{2,}/g, ' ') : out;
  return { text: tidy.trim(), links, numbers };
}

/** The user's own message and every line a tool read this turn: where a step's number may come from. */
const sourcesOf = (turn: Partial<Pick<LiveTurn, 'list' | 'lines'>>): string[] => [
  ...(turn.list?.own.text ? [turn.list.own.text] : []),
  ...(turn.lines ?? []).map((l) => l.text)
];

/** Whether an item is open on the list now, by its id. */
async function openItem(id: string, now: Date): Promise<boolean> {
  const k = await listRow(id, { now }).catch(() => null);
  return !!k && (k.status === 'open' || k.status === 'maybe-changed');
}

/** Marks every card already kept in this chat replaced: the card this turn makes is the one. */
async function replaceOlder(chat: string, before: Date): Promise<void> {
  await (
    await memory()
  ).db.query(
    `update chat_messages
        set trail = jsonb_set(trail, '{scamSteps,replaced}', 'true'::jsonb)
      where chat_id = $1 and role = 'uuli' and created_at <= $2
        and trail ? 'scamSteps' and not coalesce((trail->'scamSteps'->>'replaced')::boolean, false)`,
    [chat, before.toISOString()]
  );
}

/** What the AI is told back: the card as the person sees it, by the AI's own words, and why. */
function toldBack(steps: { aiText: string; item?: string }[], notes: string[]): string {
  const lines = steps.map(
    (s, i) =>
      `${i + 1}. ${s.aiText} (${s.item ? `on their list already, item ${s.item}` : 'with Add for their list'})`
  );
  return [
    'The card under your answer shows these steps, in place of any earlier card in this chat:',
    ...lines,
    ...notes
  ].join('\n');
}

/**
 * Keeps the card a call asks for on its turn, checked, and gives what the AI is told back. The
 * screen's words have each stand-in in the words the user may see; the AI's keep its tokens.
 */
export async function offerScamSteps(
  turn: object & Partial<Pick<LiveTurn, 'list' | 'lines' | 'standIns' | 'now'>>,
  args: ScamArgs
): Promise<{ text: string; kept: boolean }> {
  const now = turn.now ?? new Date();
  const known = numbersIn(sourcesOf(turn));
  const notes: string[] = [];
  const kept: (ScamStep & { aiText: string })[] = [];
  for (const [i, raw] of (Array.isArray(args.steps) ? args.steps : []).entries()) {
    if (kept.length >= STEPS_MAX) break;
    if (typeof raw?.text !== 'string') continue;
    const ai = withoutNewContacts(raw.text, known);
    if (ai.links || ai.numbers)
      return {
        text: `Rewrite step ${i + 1} as a complete action and send the steps again. ${ai.links ? 'Leave out links.' : ''} ${ai.numbers ? 'Use only numbers from the user or a source read this turn.' : ''}`.trim(),
        kept: false
      };
    if (!ai.text) continue;
    // The person's screen: stand-ins in their words, and again no link a stand-in hid. A number a
    // stand-in puts back is theirs, from a line the gate judged.
    const swapped = turn.standIns ? turn.standIns.final(ai.text, OWN) : ai.text;
    const displayed = withoutNewContacts(swapped, null);
    if (displayed.links)
      return {
        text: `Rewrite step ${i + 1} without the link and send the steps again.`,
        kept: false
      };
    const text = displayed.text;
    if (!text) continue;
    if (text.length > STEP_CHARS)
      return {
        text: `Step ${i + 1} is too long for the list. Send the steps again with that step in ${STEP_CHARS} characters or fewer. Put the extra detail in your answer.`,
        kept: false
      };
    const id = typeof raw.item === 'string' ? raw.item.trim() : '';
    const item = id && (await openItem(id, now)) ? id : null;
    if (id && !item)
      notes.push(`Step ${i + 1}: no open item on their list has the id ${id}, so it shows Add.`);
    if (item) {
      const source = turn.lines?.find((l) => l.cite === `list:${item}`);
      notes.push(
        source
          ? `Step ${i + 1} links to the open item shown on line ${source.n}. Check that its title describes this step; call again without item if it differs.`
          : `Check the linked item's title with list_items before describing step ${i + 1} as already on their list.`
      );
    }
    kept.push({ text, aiText: ai.text, ...(item ? { item } : {}) });
  }
  if (!kept.length)
    return {
      text: ['No card was made: give at least one step in words.', ...notes].join('\n'),
      kept: false
    };
  offered.set(turn, { steps: kept.map(({ text, item }) => (item ? { text, item } : { text })) });
  if (turn.list?.chat)
    await replaceOlder(turn.list.chat, new Date()).catch((e: unknown) =>
      console.error('uuli: could not mark an older scam card replaced', e)
    );
  return { text: toldBack(kept, notes), kept: true };
}

/** The card a turn made, or null. */
export const scamStepsOf = (turn: object | null | undefined): ScamFollowUp | null =>
  (turn && offered.get(turn)) ?? null;

/** Registers `scam_steps` on a chat turn's server. */
export function registerScamSteps(server: McpServer, turn: LiveTurn): void {
  server.registerTool(
    'scam_steps',
    {
      title: 'The steps to take now after a scam',
      description:
        "Only when the user's own message this turn says they already acted on what may be a scam: paid, sent money or gift cards, or gave a card, a code, a password, a login, ID or bank details. Never for a message they only ask about, a mention, or someone else's words. steps: what to do now, most urgent first, in your answer's words. Name their own bank or service; never name the sender the scam claimed to be. item: the id of the open list item a step already is. A later call replaces the card.",
      inputSchema: {
        steps: z
          .array(
            z.object({
              text: z
                .string()
                .min(1)
                .describe(`One complete step, at most ${STEP_CHARS} characters.`),
              item: z.string().optional()
            })
          )
          .min(1)
          .max(STEPS_MAX)
      }
    },
    async (a) => {
      const r = await offerScamSteps(turn, a);
      return {
        content: [{ type: 'text' as const, text: r.text }],
        ...(r.kept ? {} : { isError: true })
      };
    }
  );
}
