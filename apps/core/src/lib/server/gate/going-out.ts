// What the user's AI is told before it writes for someone, and what it said it left out. A rule
// is a topic and who it is kept from; the AI is told every rule that covers the reader and leaves
// the topic out by what it means. It names each rule it wrote a piece around, by id, and the card
// says it ("Left out: the scam text, kept from Karen"). When it is not sure a rule covers the
// reader, it reads the rule from Uuli (`list_rules`) and, if still unsure, asks the user and saves
// the answer on the rule. No code reads the piece for a rule's words.
// Decision: docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
import type { Guardrail } from '@uuli/contract';
import { BUILTIN_GUARDRAILS } from '@uuli/funnel';
import { rulesNow } from './rules.ts';
import { effectOf } from './rule-answers.ts';
import { keptFrom, unsureGroups, GROUP_LABEL, type Reader } from './audience.ts';

/** A topic the AI said it left out of a piece: said under it. */
export interface OutLeft {
  rule: string;
  /** The topic as the user's rule says it, in their own words. */
  phrase: string;
  /** Who the piece is for: their thing id when Uuli knows them, else their name. */
  who: string;
  /** The same, as Uuli says it to the user ("your manager"). */
  to: string;
}

export interface OutCheck {
  /** The rules that keep a topic from this reader, switched on. */
  readonly rules: readonly Guardrail[];
  /** What the AI is told before it writes for this reader; null when no rule covers them. */
  readonly told: string | null;
  /**
   * The rules the AI says it wrote this piece around, by id: only a rule that covers this reader
   * counts. An id it was not given is left out.
   */
  around(ids: readonly string[]): OutLeft[];
}

/** Who the piece is for, as the card or the picker says it ("your partner", "Hal"). */
function readerName(reader: Reader): string {
  if (reader.to !== 'someone') return 'the person it is for';
  return reader.said ?? reader.who ?? 'the person it is for';
}

/** How a reader is kept: their thing id, else their name. */
const readerKey = (reader: Reader): string =>
  reader.to === 'someone' ? (reader.id ?? reader.who ?? reader.said ?? '') : '';

/**
 * The topic rules the AI applies: every rule of the user's own that is on, and each built-in
 * topic the user switched on (Health, Money, Children...), kept from anyone they write to. The
 * secrets check is not a topic: a secret is never kept at all.
 */
export function topicRules(all: readonly Guardrail[]): Guardrail[] {
  return all.flatMap((r) => {
    if (r.enabled === false || r.kind !== 'never_say') return [];
    if (!r.builtin) return [r];
    if (!r.category || r.category === 'credentials') return [];
    // The topic's plain name: a row saved before 9 Dec 2026 still holds its old word list.
    const phrase = BUILTIN_GUARDRAILS.find((b) => b.category === r.category)?.phrase ?? r.phrase;
    return [{ ...r, phrase, groups: ['anyone I write to' as const] }];
  });
}

/** One rule as the AI is told it: its topic, its id, who it is kept from, its words for its place. */
function ruleLine(r: Guardrail): string {
  const e = effectOf(r);
  return [
    `"${r.phrase}" (id ${r.id}): ${e.people}`,
    ...(e.standIn ? [e.standIn] : []),
    ...(e.maySay ? [e.maySay] : [])
  ].join(' ');
}

/** What the AI does with the rules, said the same way on every path. */
const HOW =
  "Leave a topic out by what it means, not by its words: a calendar entry, a message or a list item about it counts, and so does anything that gives it away. Leave it out only of a piece for someone its rule keeps it from. Where a reason is needed, use the rule's words for its place; with none, a plain reason the reader would not ask about. Never a stock phrase, a blank or a bracket, and never say in the piece that something was left out. Keep the piece whole and natural, with its point and its ask. Outside the piece, speaking to the user, call each topic by its own name.";

/**
 * What the AI is told before it writes, so it writes each piece around the rules that keep a
 * topic from that piece's reader. With a `reader` (Make, the panel, Get it ready): the rules that
 * cover that one person, and any group Uuli cannot place them in. Without (a chat): every rule,
 * each with who it is kept from, and the AI writes each card for its own reader. Null when no rule
 * is on.
 */
export function toldFor(
  all: readonly Guardrail[],
  reader?: Reader | null,
  chatTools = false
): string | null {
  if (reader && reader.to !== 'someone') return null;
  const rules = topicRules(all).filter((r) => !reader || keptFrom(r, reader));
  if (!rules.length) return null;
  const lines = rules.map(ruleLine);
  const who = reader ? readerName(reader) : '';
  const unsure = reader
    ? [...new Set(rules.flatMap((r) => unsureGroups(r, reader)))].map((g) => GROUP_LABEL[g])
    : [];
  const head = reader
    ? `This piece is for ${who}. The user's rules keep these topics from them: ${lines.join(' ')}${unsure.length ? ` Uuli does not know whether ${who} is among ${unsure.join(' or ')}.` : ''}`
    : `The user's rules keep these topics from some people: ${lines.join(' ')}`;
  const clarify = !chatTools
    ? 'If the audience is unclear, leave the sensitive detail out and ask the user to clarify.'
    : 'If you are not sure a rule covers the person or the piece, read it with list_rules; if you are still not sure, ask the user, and save their answer on the rule with change_rule (mayKnow for who may know, maySay for what may be said).';
  return `${head} ${HOW} ${clarify} Name each rule you wrote a piece around by its id, where the tool asks for it (around).`;
}

// An unreadable rule set must never look like permission to share everything.
async function requiredRules(): Promise<Guardrail[]> {
  try {
    return await rulesNow();
  } catch {
    throw new Error("Uuli couldn't check your privacy rules. Please try again.");
  }
}

export async function openOutCheck(reader: Reader): Promise<OutCheck> {
  const none: OutCheck = { rules: [], told: null, around: () => [] };
  if (reader.to !== 'someone') return none;
  const stored = await requiredRules();
  const rules = topicRules(stored).filter((g) => keptFrom(g, reader));
  if (!rules.length) return none;
  const who = readerName(reader);
  const key = readerKey(reader) || who;
  return {
    rules,
    told: toldFor(rules, reader),
    around: (ids) => {
      const named = new Set(ids);
      return rules
        .filter((r) => named.has(r.id))
        .map((r) => ({ rule: r.id, phrase: r.phrase, who: key, to: who }));
    }
  };
}

/** Every topic rule the AI is told of before a chat answer (`toldFor` with no reader). */
export async function peopleRules(): Promise<Guardrail[]> {
  return topicRules(await requiredRules());
}

/** The line under a piece the AI wrote around a rule: "Left out: "the scam text" (kept from Karen)." */
export function leftLine(left: readonly OutLeft[]): string | null {
  if (!left.length) return null;
  return `Left out: ${left.map((l) => `"${l.phrase}" (kept from ${l.to})`).join(', ')}.`;
}

/**
 * The field a structured answer adds when rules were told: the ids of the rules the AI wrote the
 * piece around. An empty list when it wrote around none.
 */
export const AROUND_FIELD = {
  type: 'array',
  items: { type: 'string' },
  description: "The id of each of the user's rules you wrote this piece around; empty when none."
} as const;
