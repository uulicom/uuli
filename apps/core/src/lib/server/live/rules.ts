// A chat's rule tools on `/mcp/local`, beside the list tools: the AI reads the user's privacy rules
// with ids and makes, changes or removes one by its id. A rule is a topic, who must not learn it and
// who may still know (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md), and the rule
// stored is the rule the AI passed: no word of the message is read here. Whether a change acts is the
// consent gate's answer (`consent.ts`): the user's own words this turn hold the call's `because`.
// Otherwise it is offered. A change that shares more (a rule removed, a reader dropped, someone
// more who may know) in a turn where a tool read someone else's words is always offered. Each change made is
// one action: the rule saved and applied, a card under the answer with Undo, and a line back to
// the AI saying exactly what changed.
// docs/decisions/2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md
import type { BecauseSaid, ConsentVerdict, RuleArgs } from '@uuli/contract';
import type { OwnWords } from '../chat/own-words.ts';
import {
  changeRuleTo,
  listRuleAnswers,
  makeRuleFrom,
  offerCardOf,
  ruleLineForAi,
  takeRuleFor,
  toolLineFor,
  type RuleMade
} from '../gate/rule-answers.ts';
import { items } from '../truth/now.ts';
import {
  consent,
  othersReadIn,
  typedOf,
  whyWaiting,
  type ReadLine,
  type ToolCall
} from './consent.ts';
import type { LiveRead } from './lines.ts';
import { tainted } from './taint.ts';

/** The rule tools, each its own way out with its own line in What left this Mac. */
export const RULE_TOOL_NAMES = ['list_rules', 'make_rule', 'change_rule', 'remove_rule'] as const;
export type RuleToolName = (typeof RULE_TOOL_NAMES)[number];

/** What a turn's rule tools did: each rule's card, kept under the answer with Undo. */
export interface RuleTurn {
  own: OwnWords;
  /** The cards, in order: made, changed, removed, or offered. */
  rules?: RuleMade[];
}

/** A tool's answer that changed nothing: Uuli's own words, so the step is not counted as done. */
const nothing = (note: string): LiveRead => ({ heading: '', lines: [], notes: [note] });

/** What the user typed this turn, their quoted words marked as not their own (`typedOf`). */
const typedIn = (t: RuleTurn) => typedOf(t.own.text);

/** A rule as the AI hears it named. */
const named = (a: Pick<RuleArgs, 'what'>) => `"${a.what}"`;

/**
 * An offered change: its card under the answer (Do it, Not now), and what the AI is told: why it
 * waits, and not to say it is done.
 */
function offer(t: RuleTurn, v: ConsentVerdict, card: RuleMade | null, what: string): LiveRead {
  if (card) (t.rules ??= []).push(card);
  return {
    ...nothing(
      `Not changed yet: ${what}. ${whyWaiting(v)}${card ? ' Uuli shows it under your answer for their Yes.' : ''} Never say it is done.`
    ),
    ...(card ? { waiting: true as const } : {})
  };
}

/**
 * The card and the line back for one rule a tool made or changed. A second change to the same rule
 * this turn updates its card, which keeps the rule as it was before the first, for Undo.
 */
function done(t: RuleTurn, card: RuleMade, line: string): LiveRead {
  const cards = (t.rules ??= []);
  const at = cards.findIndex((c) => c.id === card.id && !c.offer);
  if (at < 0) cards.push(card);
  else
    cards[at] = {
      ...card,
      act: cards[at].act === 'made' ? 'made' : card.act,
      ...(cards[at].before ? { before: cards[at].before } : {})
    };
  // The change is a line, so the server counts it as made: a change that worked never answers the
  // AI as an error, which would have it try again or say it failed.
  return {
    heading: 'What changed in their rules',
    lines: [{ cite: `rule:${card.id}`, text: line, mine: true as const, label: 'Your rules' }],
    notes: []
  };
}

/** A rule's card as it stands now, for an offer's Undo. */
function cardNow(id: string, args: RuleArgs): RuleMade {
  const { offer: _o, act: _a, ...card } = offerCardOf(args);
  return { ...card, id };
}

/** Names as a set, case and spaces aside. */
const setOf = (xs: readonly string[] | undefined) =>
  new Set((xs ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean));
const fewer = (was: readonly string[] | undefined, now: readonly string[] | undefined) =>
  now !== undefined && [...setOf(was)].some((x) => !setOf(now).has(x));
const more = (was: readonly string[] | undefined, now: readonly string[] | undefined) =>
  now !== undefined && [...setOf(now)].some((x) => !setOf(was).has(x));

/**
 * Whether a change shares more than the rule did: a person or group no longer kept from, someone
 * more who may know, or something more that may be said.
 */
export function loosens(was: RuleArgs, next: Partial<RuleArgs>): boolean {
  return (
    fewer(was.keptFrom, next.keptFrom) ||
    fewer(was.groups, next.groups) ||
    more(was.mayKnow, next.mayKnow) ||
    more(was.maySay, next.maySay)
  );
}

/** The answers the AI passed, tidied, without the gate's two fields. */
function answersOf(a: Partial<RuleArgs>): Partial<RuleArgs> {
  const out: Partial<RuleArgs> = {};
  if (a.what !== undefined) out.what = a.what.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (a.keptFrom !== undefined) out.keptFrom = a.keptFrom.map((p) => p.trim().slice(0, 60));
  if (a.groups !== undefined) out.groups = a.groups;
  if (a.mayKnow !== undefined) out.mayKnow = a.mayKnow.map((p) => p.trim().slice(0, 60));
  if (a.standIn !== undefined) out.standIn = a.standIn.trim().slice(0, 80);
  if (a.maySay !== undefined)
    out.maySay = a.maySay.map((w) => w.trim().slice(0, 40)).filter(Boolean);
  return out;
}

/**
 * The lines read this turn that hold someone else's words, for a rule change's gate. A rule line is
 * the user's own: their rules, as Uuli keeps them. A list line is theirs only when the item came
 * from them (`title_by` 'you': typed in the Add box, added in a chat, or made from a message they
 * sent), read from the words the line fences, or by the item's id when it fences none. An item
 * made from someone else's message stays their words, so any rule change beside it waits for a yes
 * (docs/decisions/2026-12-10_after-someone-elses-words-every-change-waits.md).
 */
export async function othersReadForRules(lines: readonly ReadLine[]): Promise<boolean> {
  const listed = (cite: string) => /^(?:list|item|keeper):(.+)$/.exec(cite)?.[1] ?? null;
  const unfenced = lines.flatMap((l) => {
    const id = listed(l.cite);
    return id && !l.theirs?.length && !l.passage ? [id] : [];
  });
  const typed = new Set(
    unfenced.length
      ? (await items({ ids: unfenced })).flatMap((i) => (i.titleBy === 'you' ? [i.id] : []))
      : []
  );
  return lines.some((l) => {
    if (/^rule:/.test(l.cite)) return false;
    const id = listed(l.cite);
    if (id && !l.theirs?.length && !l.passage) return !typed.has(id);
    return othersReadIn([l]);
  });
}

/** The gate's verdict for one rule change, on the call's own two fields. Every rule change can be undone. */
async function verdictFor(
  t: RuleTurn,
  tool: RuleToolName,
  a: BecauseSaid,
  call: ToolCall,
  loose: boolean
): Promise<ConsentVerdict> {
  // Tainted before this turn's lines (the prompt, the chat, the user's own AI tools), or by a line
  // read now: a list line counts by who its item came from.
  const othersRead =
    (!!call.turn && tainted({ ...call.turn, lines: [] })) ||
    (await othersReadForRules(call.turn?.lines ?? []));
  return consent(
    {
      caller: 'chat',
      kind: 'rule',
      tool,
      typed: typedIn(t),
      undoable: true,
      loosens: loose,
      othersRead,
      ...(a.because !== undefined ? { because: a.because } : {}),
      ...(a.said ? { said: a.said } : {})
    },
    call.turn
  );
}

/** list_rules: the user's own rules, with ids, each said by its effect. */
export async function listRules(): Promise<LiveRead> {
  const own = await listRuleAnswers();
  if (!own.length) return nothing('They have no rules of their own yet.');
  return {
    heading: 'Their own rules, with ids',
    lines: own.map((r) => ({
      cite: `rule:${r.id}`,
      text: ruleLineForAi(r),
      mine: true as const,
      label: 'Your rules'
    })),
    notes: []
  };
}

/**
 * make_rule: keeps `what` as the answers the AI passed. A rule about the same thing is
 * replaced, with Undo. Offered on a card (Keep it private) when the gate does not let it act.
 */
export async function makeRule(
  t: RuleTurn,
  args: RuleArgs,
  call: ToolCall = {}
): Promise<LiveRead> {
  const answers = { ...answersOf(args), what: answersOf(args).what ?? '' };
  if (!answers.what) return nothing('Nothing changed: say in a few words what to keep out.');
  const same = (await listRuleAnswers()).find(
    (r) => r.args.what.trim().toLowerCase() === answers.what.toLowerCase()
  );
  const v = await verdictFor(t, 'make_rule', args, call, !!same && loosens(same.args, answers));
  if (v.act !== 'act') {
    // A new rule waits on its card ("Keep it private"); a rule about the same thing, as a change.
    const card = same
      ? {
          ...offerCardOf({ ...same.args, ...answers }),
          id: same.id,
          act: 'changed' as const,
          before: cardNow(same.id, same.args)
        }
      : offerCardOf(answers);
    return offer(t, v, card, `keeping ${named(answers)} private`);
  }
  const made = await makeRuleFrom(answers);
  const card = { ...made.card, ...(made.before ? { before: made.before } : {}) };
  return done(t, card, toolLineFor(card));
}

/** change_rule: sets the answers the AI passed on one rule, by its id; the rest stay as they are. */
export async function changeRuleBy(
  t: RuleTurn,
  args: Partial<RuleArgs> & { id: string },
  call: ToolCall = {}
): Promise<LiveRead> {
  const id = args.id.trim();
  const was = (await listRuleAnswers()).find((r) => r.id === id);
  if (!was) return nothing(`No rule of theirs has the id ${id}. Call list_rules for the ids.`);
  const answers = answersOf(args);
  const v = await verdictFor(t, 'change_rule', args, call, loosens(was.args, answers));
  if (v.act !== 'act')
    return offer(
      t,
      v,
      {
        ...offerCardOf({ ...was.args, ...answers }),
        id,
        act: 'changed',
        before: cardNow(id, was.args)
      },
      `the change to ${named(was.args)}`
    );
  const changed = await changeRuleTo(id, answers);
  if (!changed) return nothing(`No rule of theirs has the id ${id}.`);
  const card: RuleMade = { ...changed.card, act: 'changed', before: changed.before };
  return done(t, card, toolLineFor(card));
}

/** remove_rule: the rule goes, by its id. Removing shares more, so it loosens. */
export async function removeRuleBy(
  t: RuleTurn,
  args: BecauseSaid & { id: string },
  call: ToolCall = {}
): Promise<LiveRead> {
  const id = args.id.trim();
  const was = (await listRuleAnswers()).find((r) => r.id === id);
  if (!was) return nothing(`No rule of theirs has the id ${id}. Call list_rules for the ids.`);
  const v = await verdictFor(t, 'remove_rule', args, call, true);
  if (v.act !== 'act')
    return offer(
      t,
      v,
      { ...offerCardOf(was.args), id, act: 'removed', before: cardNow(id, was.args) },
      `removing ${named(was.args)}`
    );
  const gone = await takeRuleFor(id);
  if (!gone) return nothing(`No rule of theirs has the id ${id}. Call list_rules for the ids.`);
  return done(t, gone, toolLineFor(gone));
}
