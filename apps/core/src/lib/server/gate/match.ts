// The one judge of a line on its way out: the secrets check. A secret or a code to get in somewhere
// is never sent. The user's own rules are topics their AI applies to what it writes for someone,
// never words held here (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
import type { GuardInput, Guardrail, Withheld } from '@uuli/contract';
import { decideText, looksLikeAccessCode, rulesFor } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import type { OutboundLine } from './types.ts';

/** What the matcher judges: the words, the handles and tokens they hold, and a stored vector. */
export interface Judged extends GuardInput {
  vector?: number[] | null;
  mine?: boolean;
}

/** The category a held line counts under, or null when the rules let it out. */
export type Verdict = string | null;

/** A held line's category and the rule that held it: null for a code. */
export interface Hold {
  category: string;
  rule: string | null;
}

/** A data line as the matcher reads it: its uncut words, never the bullet a renderer added. */
export function judgedOf(line: string | OutboundLine): Judged {
  if (typeof line === 'string') return { text: line.replace(/^- /, '') };
  const { handles, tokens, vector, mine } = line;
  return { text: line.whole ?? line.text, handles, tokens, vector, ...(mine ? { mine } : {}) };
}

/** Several guards' counts as one list: a category's counts added, in the order first met. */
export function joinWithheld(...lists: Withheld[][]): Withheld[] {
  const counts = new Map<string, number>();
  for (const w of lists.flat()) counts.set(w.category, (counts.get(w.category) ?? 0) + w.count);
  return [...counts].map(([category, count]) => ({ category, count }));
}

/** What a gate held between two of its counts, by category. */
export function heldSince(before: Withheld[], now: Withheld[]): Withheld[] {
  const was = new Map(before.map((w) => [w.category, w.count]));
  return now
    .map((w) => ({ category: w.category, count: w.count - (was.get(w.category) ?? 0) }))
    .filter((w) => w.count > 0);
}

/**
 * The secrets check, or null: a secret by its words, and while the check is on, a code to get in
 * somewhere or a hidden key's spot (`looksLikeAccessCode`): kept on the Mac, never sent.
 */
function byKeywords(input: GuardInput, say: Guardrail[]): Hold | null {
  const d = decideText(input, say);
  if (d.action !== 'keep') return { category: d.category ?? 'custom', rule: d.guardrailId ?? null };
  const secrets = say.some((r) => r.builtin && r.category === 'credentials' && r.enabled);
  return secrets && looksLikeAccessCode(input.text)
    ? { category: 'credentials', rule: null }
    : null;
}

export interface Matcher {
  /** One verdict per input, in order. */
  judge(inputs: Judged[]): Promise<Verdict[]>;
  /** As `judge`, with the rule that held each line. */
  holds(inputs: Judged[]): Promise<(Hold | null)[]>;
  /** The rules as they were read, by id. */
  rules: ReadonlyMap<string, Guardrail>;
}

/**
 * Reads the secrets check as it is now. It holds a line that holds a secret, a password or a code
 * to get in somewhere, the user's own words included. Nothing else is held by a rule here.
 */
export async function openMatcher(): Promise<Matcher> {
  const stored = await (await memory()).guardrails();
  const say = rulesFor('say', stored);
  async function holdsOf(inputs: Judged[]): Promise<(Hold | null)[]> {
    return inputs.map((input) => byKeywords(input, say));
  }
  return {
    holds: holdsOf,
    judge: async (inputs) => (await holdsOf(inputs)).map((h) => h?.category ?? null),
    rules: new Map(stored.map((g) => [g.id, g]))
  };
}
