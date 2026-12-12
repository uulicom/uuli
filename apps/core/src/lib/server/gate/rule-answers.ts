// A privacy rule as the user's AI and the user see it: a topic, who it is kept from, who may still
// know, the words for its place and what may still be said (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). The rule tools, Settings and the
// card under an answer change a rule only through these functions, the rule stored is exactly the
// answers passed (an answer left out takes its default, never a reading of the user's words), and
// every label of a rule comes from `effectOf`, so what a rule says always matches what it does.
import type { Guardrail, ReaderGroup, RuleArgs, RuleEffect } from '@uuli/contract';
import { GROUP_LABEL, answersOf, listed, namedStandIn, type RuleShape } from './audience.ts';
import {
  addNeverSay,
  changeRule,
  maySayOnce,
  rulesNow,
  takeRule,
  type RuleFields
} from './rules.ts';

/** The longest a rule's words may be. */
const RULE_CHARS = 120;

/**
 * Words cut to at most `most` characters, ended at a word: a label is never cut mid-word ("the
 * kitchen quote for the Halden job", never "the kitchen quote for the Hal").
 */
export function clipped(words: string, most = RULE_CHARS): string {
  const t = words.replace(/\s+/g, ' ').trim();
  if (t.length <= most) return t;
  const cut = t.slice(0, most + 1);
  const at = cut.lastIndexOf(' ');
  return (at > 0 ? cut.slice(0, at) : t.slice(0, most)).replace(/[\s,;:.-]+$/, '');
}

/**
 * A rule's card under a chat answer: made, changed or removed, or offered for a tap (`offer`, with
 * no id until it is saved). It carries the rule's answers and their `effect`, so the card says
 * exactly what the rule does, and each line is a switch with Undo.
 */
export interface RuleMade {
  id: string;
  phrase: string;
  kind?: Guardrail['kind'];
  /** Who it is kept from by name. */
  people?: string[];
  /** Who may still know. */
  except?: string[];
  groups?: ReaderGroup[];
  standIn?: string;
  /** Details that may still be said to the readers it is kept from ("Sat 20 Feb"). */
  maySay?: string[];
  /** What the rule does, in plain lines (`effectOf`). */
  effect?: RuleEffect;
  offer?: true;
  /** What happened to the rule: made (the default), changed (with how it was), or removed. */
  act?: 'made' | 'changed' | 'removed';
  /** The rule as it was before a change or a removal, for Undo. */
  before?: Omit<RuleMade, 'before'>;
  /**
   * A draft the AI wrote around this rule: its topic was left out for this reader. `who` is the
   * reader's thing id when Uuli knows them, else their name; `to` is how Uuli says them.
   */
  left?: { who: string; to: string };
}

/**
 * What a rule does, in plain lines, from its stored answers alone: who it is kept from (and who
 * may still know), its words for its place and what may still be said. The card, Settings, Memory,
 * `list_rules` and the tools' lines back to the AI all say these lines and no others.
 */
export function effectOf(rule: Partial<RuleShape>): RuleEffect {
  const a = answersOf(rule);
  const who = [...a.people.keptFrom, ...a.people.groups.map((g) => GROUP_LABEL[g])];
  const may = a.people.mayKnow.length ? `, but ${listed(a.people.mayKnow)} may know` : '';
  const words =
    rule.phrase !== undefined
      ? namedStandIn({ standIn: a.standIn, phrase: rule.phrase })
      : (a.standIn ?? null);
  return {
    people: `Kept from: ${listed(who)}${may}.`,
    ...(words ? { standIn: `In its place: "${words}".` } : {}),
    ...(rule.maySay?.length ? { maySay: `Can still say: ${listed(rule.maySay)}.` } : {})
  };
}

/** The lines of an effect as one passage. */
export const effectText = (e: RuleEffect): string =>
  [e.people, ...(e.standIn ? [e.standIn] : []), ...(e.maySay ? [e.maySay] : [])].join(' ');

/**
 * The arguments with each answer left out at its default: a rule that names no one and no group
 * is kept from anyone the user writes to. Names once each.
 */
export function ruleArgsOf(
  args: RuleArgs
): Required<Omit<RuleArgs, 'because' | 'said' | 'standIn' | 'maySay'>> &
  Pick<RuleArgs, 'standIn' | 'maySay'> {
  const keptFrom = onceEach(args.keptFrom);
  const groups = args.groups?.length
    ? [...new Set(args.groups)]
    : keptFrom.length
      ? []
      : (['anyone I write to'] as ReaderGroup[]);
  const standIn = args.standIn?.trim().slice(0, 80);
  const maySay = maySayOnce(args.maySay);
  return {
    what: clipped(args.what),
    keptFrom,
    groups,
    mayKnow: onceEach(args.mayKnow),
    ...(standIn ? { standIn } : {}),
    ...(maySay.length ? { maySay } : {})
  };
}

const onceEach = (names: readonly string[] = []): string[] => {
  const out: string[] = [];
  for (const n of names) {
    const t = n.trim().slice(0, 60);
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
};

/** The stored fields a rule's arguments map to. */
function fieldsOf(args: Partial<RuleArgs>): RuleFields {
  return {
    ...(args.keptFrom ? { people: onceEach(args.keptFrom) } : {}),
    ...(args.mayKnow ? { except: onceEach(args.mayKnow) } : {}),
    ...(args.groups ? { groups: [...new Set(args.groups)] } : {}),
    ...(args.standIn !== undefined ? { standIn: args.standIn } : {}),
    ...(args.maySay !== undefined ? { maySay: args.maySay } : {})
  };
}

/** A rule's answers as the tools pass them. */
export function argsOf(rule: Partial<RuleShape>): RuleArgs {
  const a = answersOf(rule);
  return {
    what: rule.phrase ?? '',
    keptFrom: a.people.keptFrom,
    groups: a.people.groups,
    mayKnow: a.people.mayKnow,
    ...(a.standIn ? { standIn: a.standIn } : {}),
    ...(rule.maySay?.length ? { maySay: [...rule.maySay] } : {})
  };
}

/** A saved rule as its card keeps it, with its effect. */
export function cardOf(g: Guardrail | Omit<RuleMade, 'before'>): RuleMade {
  const a = answersOf(g);
  return {
    id: g.id,
    phrase: g.phrase,
    kind: g.kind ?? 'never_say',
    ...(a.people.keptFrom.length ? { people: a.people.keptFrom } : {}),
    ...(a.people.mayKnow.length ? { except: a.people.mayKnow } : {}),
    groups: a.people.groups,
    ...(g.standIn ? { standIn: g.standIn } : {}),
    ...(g.maySay?.length ? { maySay: [...g.maySay] } : {}),
    effect: effectOf(g)
  };
}

/** The card for a rule not made yet: "Keep it private" saves exactly these answers. */
export function offerCardOf(args: RuleArgs): RuleMade {
  const a = ruleArgsOf(args);
  const shape = {
    kind: 'never_say' as const,
    phrase: a.what,
    people: a.keptFrom,
    except: a.mayKnow,
    groups: a.groups,
    ...(a.standIn ? { standIn: a.standIn } : {}),
    ...(a.maySay ? { maySay: a.maySay } : {})
  };
  return { ...cardOf({ ...shape, id: '' }), offer: true, act: 'made' };
}

/**
 * Makes a rule from exactly the arguments passed, each answer left out at its default. A rule
 * already saved about the same thing takes these answers in its place (`act: 'changed'`, with
 * `before` for Undo), so there is never a second rule about one thing. Applied before it returns.
 */
export async function makeRuleFrom(args: RuleArgs): Promise<{
  id: string;
  effect: RuleEffect;
  card: RuleMade;
  before?: RuleMade;
}> {
  const a = ruleArgsOf(args);
  const { rule, before } = await addNeverSay(a.what, {
    people: a.keptFrom,
    except: a.mayKnow,
    groups: a.groups,
    standIn: a.standIn ?? '',
    ...(a.maySay ? { maySay: a.maySay } : {})
  });
  const card = cardOf(rule);
  const was = before ? cardOf(before) : undefined;
  return {
    id: rule.id,
    effect: card.effect!,
    card: { ...card, act: was ? 'changed' : 'made', ...(was ? { before: was } : {}) },
    ...(was ? { before: was } : {})
  };
}

/**
 * Sets the answers given on a rule of the user's own; every answer left out stays as stored. Null
 * when the rule is not theirs. Applied before it returns; `before` is the card for Undo.
 */
export async function changeRuleTo(
  id: string,
  args: Partial<RuleArgs>
): Promise<{ effect: RuleEffect; card: RuleMade; before: RuleMade } | null> {
  const changed = await changeRule(id.trim(), fieldsOf(args));
  if (!changed) return null;
  const before = cardOf(changed.before);
  const card = cardOf(changed.after);
  return {
    effect: card.effect!,
    card: { ...card, act: 'changed', before },
    before
  };
}

/** Takes a rule of the user's own away. False when it was not there. */
export async function removeRuleBy(id: string): Promise<boolean> {
  return (await takeRule(id.trim())) !== null;
}

/** As `removeRuleBy`, giving the removed rule's card for Undo, or null when it was not there. */
export async function takeRuleFor(id: string): Promise<RuleMade | null> {
  const gone = await takeRule(id.trim());
  if (!gone) return null;
  const card = cardOf(gone);
  return { ...card, act: 'removed', before: card };
}

/** Every rule of the user's own that is on, as its answers and its effect. */
export async function listRuleAnswers(): Promise<
  Array<{ id: string; args: RuleArgs; effect: RuleEffect }>
> {
  const own = (await rulesNow()).filter((g) => !g.builtin && g.enabled);
  return own.map((g) => ({ id: g.id, args: argsOf(g), effect: effectOf(g) }));
}

/** One rule as the AI reads it in `list_rules`: its id, its topic and what its card says. */
export function ruleLineForAi(entry: { id: string; args: RuleArgs; effect: RuleEffect }): string {
  return `id ${entry.id}: "${entry.args.what}". Their card says: ${effectText(entry.effect)}`;
}

/**
 * The tool's line back to the AI after a rule was made, changed or removed: what changed, and the
 * card's own lines, so the AI says nothing the card does not.
 */
export function toolLineFor(card: RuleMade): string {
  const named = `"${card.phrase}"`;
  const did =
    card.act === 'removed'
      ? `Removed their rule ${named}.`
      : card.act === 'changed'
        ? `Changed their rule ${named}.`
        : `Added ${named} to their rules.`;
  const lines =
    card.act === 'removed' || !card.effect ? '' : ` Their card says: ${effectText(card.effect)}`;
  return `${did}${lines} Uuli shows it under your answer, each line a switch with Undo; do not list the change yourself.`;
}
