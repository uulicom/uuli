// "Forget that" in a chat (eval 12, 8 Dec 2026: Ray asked to forget the old bowls bits and nothing
// changed). The AI calls `forget` with the numbers of the lines the user means and `because`, their
// own words; the consent gate checks those words are in what they typed this turn. Uuli forgets
// each line by id at the end of the turn, as Forget on a Memory card does, with Undo under the
// user's line, and says what it forgot beside the answer. Nothing is found by words: a line the AI
// did not name is not forgotten, and Uuli says so.
// Decision: docs/decisions/2026-12-08_a-correction-retires-the-guess-it-contradicts.md.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { BecauseSaid, Claim, ClaimId } from '@uuli/contract';
import { forgetLine } from '../item-privacy.ts';
import { clearTraces } from './debug.ts';
import { chatConsent, typedOf, type ReadLine } from '../live/consent.ts';
import { apply } from '../truth/apply.ts';
import { targetOf } from '../truth/bind.ts';

/** The forget tool's arguments: the numbered lines, and the user's own words it rests on. */
export interface ForgetCall extends BecauseSaid {
  lines: number[];
}

/** The lines each turn's forget calls named, kept for the answer (`forgetsOf`). */
const asked = new WeakMap<object, Set<number>>();

/**
 * The numbered lines the turn's forget calls named, as one note for `keepNotes` (`noted.ts`), or
 * none. The numbers are read against the turn's lines when the answer is kept (`fixesNamed`).
 */
export function forgetsOf(turn: object | null | undefined): { text: 'Forget'; forget: number[] }[] {
  const lines = turn ? asked.get(turn) : undefined;
  return lines?.size ? [{ text: 'Forget', forget: [...lines] }] : [];
}

/** One forget call: the gate first, then its line numbers kept on the turn. What the AI is told. */
export function takeForget(
  turn: { lines: readonly ReadLine[] },
  typed: string,
  a: ForgetCall
): string {
  const v = chatConsent(turn, typedOf(typed), {
    kind: 'note',
    tool: 'forget',
    undoable: true,
    ...(a.because !== undefined ? { because: a.because } : {}),
    ...(a.said ? { said: a.said } : {})
  });
  if (v.act !== 'act')
    return 'Nothing was forgotten: because must be their own words this turn, copied exactly.';
  const lines = (Array.isArray(a.lines) ? a.lines : []).filter((n) => Number.isInteger(n) && n > 0);
  if (!lines.length)
    return 'Nothing was forgotten: name the numbered lines that are what they mean.';
  const kept = asked.get(turn) ?? new Set<number>();
  for (const n of lines) kept.add(n);
  asked.set(turn, kept);
  return 'Uuli forgets those lines when you answer, each with Undo under their message, and says what it forgot. Never say yourself what was forgotten.';
}

/** Registers `forget` on a chat turn's server; `typed` gives what the user typed this turn. */
export function registerForget(
  server: McpServer,
  turn: { lines: readonly ReadLine[] },
  typed: () => string
): void {
  server.registerTool(
    'forget',
    {
      title: 'Forget lines Uuli holds about them',
      description:
        'Only when the user\'s message this turn asks Uuli to forget something it holds about them. lines: the number of each numbered line that is that thing; the line the conversation was just about when they say "forget that". A list item or a calendar event is not forgotten here.',
      inputSchema: {
        lines: z.array(z.number().int()).min(1).describe('The numbered lines to forget'),
        because: z
          .string()
          .describe('Their own words it rests on, copied exactly from their message this turn'),
        said: z
          .enum(['to_uuli', 'in_a_draft'])
          .optional()
          .describe('"in_a_draft" only when the words are part of a draft to someone')
      }
    },
    async (a) => ({
      content: [{ type: 'text' as const, text: takeForget(turn, typed(), a as ForgetCall) }]
    })
  );
}

/** One line forgotten: its words as the user saw them, and the change Undo takes back. */
export interface Forgot {
  claim: ClaimId;
  text: string;
  change: number;
}

/** What Uuli says beside the answer about a Forget line. */
export const forgotLine = (forgot: readonly Forgot[]): string =>
  forgot.length
    ? `Forgotten, with Undo under your line: ${forgot.map((f) => `"${f.text}"`).join(', ')}.`
    : 'Nothing was forgotten: Uuli could not tell which line you meant. Open Memory, select it and press Forget, or say which one.';

/** A claim a Forget line may take: prose about the user, standing, never a list item or event. */
const forgettable = (c: Claim): boolean =>
  !c.slot && (c.status === 'standing' || c.status === 'contested');

/**
 * Forgets each line the cites name, by id: one of Uuli's (a reveal line, a Mirror insight, a
 * topic, a line a chat learned) is replaced by the user's word with no words of theirs
 * (`forgetLine`, as Memory's Forget), and one they told Uuli themselves ends. Each is its own
 * change, so each has its own Undo. A list item or a calendar event is not a line to forget.
 */
export async function forgetNamed(cites: readonly string[], now = new Date()): Promise<Forgot[]> {
  const out: Forgot[] = [];
  const seen = new Set<string>();
  for (const cite of cites) {
    const t = await targetOf(cite).catch(() => null);
    if (t?.kind !== 'claim' || seen.has(t.claim.id) || !forgettable(t.claim)) continue;
    seen.add(t.claim.id);
    const c = t.claim;
    const change =
      c.source === 'you'
        ? (await apply('forget-told', [{ op: 'end', target: c.id }], { now })).change
        : ((await forgetLine(c.id))?.change ?? null);
    if (change) out.push({ claim: c.id, text: c.words?.trim() || c.text, change });
  }
  // A told line ended here may be in any chat debug trace's prompt: every trace goes, as with
  // Memory's Forget (`forgetLine` clears them for Uuli's own lines).
  if (out.length) await clearTraces();
  return out;
}
