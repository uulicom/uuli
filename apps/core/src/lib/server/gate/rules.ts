// Saving the user's own rules, in one place for Settings (`/api/guardrails`), the card under an
// answer and a chat's rule tools (`rule-answers.ts`). A rule is a topic and who it is kept from:
// saving one changes nothing stored, since the user's AI applies it to what it writes for someone
// (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
import { randomUUID } from 'node:crypto';
import type { Guardrail } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { embedOne } from '@uuli/models';
import { sameName } from './audience.ts';

/** The most readers a rule names, so a long list stays a list. */
const MOST_READERS = 12;

/** Names once each, as said, trimmed to 60 characters, at most `MOST_READERS`. */
export const readersOnce = (names: readonly string[] = []): string[] => {
  const out: string[] = [];
  for (const n of names) {
    const t = n.trim().slice(0, 60);
    if (t && !out.some((o) => sameName(o, t))) out.push(t);
  }
  return out.slice(0, MOST_READERS);
};

/**
 * The user's rule with exactly these words as its phrase, case aside, if there is one. Any other
 * rule about the same thing is changed by its id (`change_rule`, from `list_rules`), never found
 * by its words.
 */
export async function sameThing(words: string): Promise<Guardrail | null> {
  const lower = words.toLowerCase();
  const own = (await (await memory()).guardrails()).filter((g) => !g.builtin);
  return own.find((g) => g.phrase.toLowerCase() === lower) ?? null;
}

/** A rule's answers as a save gives them: each one absent stays as it is. */
export type RuleFields = Pick<
  Partial<Guardrail>,
  'people' | 'except' | 'standIn' | 'groups' | 'maySay'
>;

/** The most details a rule may let be said, each a few words. */
const MOST_MAY_SAY = 6;

/** Details once each, trimmed to 40 characters, at most `MOST_MAY_SAY`. */
export const maySayOnce = (words: readonly string[] = []): string[] => {
  const out: string[] = [];
  for (const w of words) {
    const t = w.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, MOST_MAY_SAY);
};

/** The fields of a save with names once each and the stand-in trimmed. */
function cleaned(f: RuleFields): RuleFields {
  return {
    ...f,
    ...(f.people ? { people: readersOnce(f.people) } : {}),
    ...(f.except ? { except: readersOnce(f.except) } : {}),
    ...(f.standIn !== undefined ? { standIn: f.standIn.trim().slice(0, 80) } : {}),
    ...(f.maySay ? { maySay: maySayOnce(f.maySay) } : {})
  };
}

/** The user's own rules as stored, each with the details it lets be said (`maySay`). */
export async function rulesNow(): Promise<Guardrail[]> {
  return (await memory()).guardrails();
}

/**
 * Saves a rule about `phrase` with exactly these answers. A rule already saved about the same
 * thing (`sameThing`) takes them in place of its own, keeps its id and is switched on: so the user
 * never has two rules about one thing, and the rule stored is the rule asked for. Naming no one
 * and no group, it is kept from anyone the user writes to. `before` is the rule as it was, for Undo.
 */
export async function addNeverSay(
  phrase: string,
  opts: RuleFields = {}
): Promise<{ rule: Guardrail; fresh: boolean; before: Guardrail | null }> {
  const words = phrase.replace(/\s+/g, ' ').trim();
  const mem = await memory();
  const found = await sameThing(words);
  const f = cleaned(opts);
  const rule: Guardrail = {
    ...(found ?? {
      id: `user:${randomUUID()}`,
      phrase: words,
      builtin: false
    }),
    kind: 'never_say',
    enabled: true,
    people: f.people ?? [],
    except: f.except ?? [],
    groups: f.groups ?? (f.people?.length ? [] : ['anyone I write to']),
    ...(f.standIn !== undefined ? { standIn: f.standIn } : {}),
    ...(f.maySay !== undefined ? { maySay: f.maySay } : {})
  };
  await mem.saveGuardrail(rule, found ? null : await embedOne(words));
  const saved = (await rulesNow()).find((g) => g.id === rule.id) ?? rule;
  return { rule: saved, fresh: !found || !found.enabled, before: found };
}

/**
 * Sets the answers given on a rule, as Settings, a card or a chat's rule tool says them; every
 * answer left out stays as stored. Gives the rule as it was and as it is, or null when it is not
 * the user's.
 */
export async function changeRule(
  id: string,
  next: RuleFields
): Promise<{ before: Guardrail; after: Guardrail } | null> {
  const mem = await memory();
  const before = (await rulesNow()).find((g) => g.id === id && !g.builtin);
  if (!before) return null;
  const f = cleaned(next);
  const after: Guardrail = {
    ...before,
    ...(f.groups ? { groups: f.groups } : {}),
    ...(f.people ? { people: f.people } : {}),
    ...(f.except ? { except: f.except } : {}),
    ...(f.standIn !== undefined ? { standIn: f.standIn } : {}),
    ...(f.maySay !== undefined ? { maySay: f.maySay } : {})
  };
  await mem.saveGuardrail(after, null);
  return { before, after: (await rulesNow()).find((g) => g.id === id) ?? after };
}

/** Takes a rule of the user's own away. False when it was not there. */
export async function removeRule(id: string): Promise<boolean> {
  return (await takeRule(id)) !== null;
}

/** As `removeRule`, giving the rule as it was, for Undo. */
export async function takeRule(id: string): Promise<Guardrail | null> {
  const mem = await memory();
  const there = (await rulesNow()).find((g) => g.id === id && !g.builtin);
  if (!there) return null;
  await mem.deleteGuardrail(id);
  return there;
}
