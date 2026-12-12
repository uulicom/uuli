// What a telling bears on (round 2, Shape B; docs/decisions/2026-12-09_a-telling-reaches-everything-it-is-about.md).
// When the user tells Uuli something (a chat's note, "Not right" on a card, who someone is), the
// Mac finds what it already holds that the telling is about, so nothing is left saying the old
// thing because the AI's one tool call pointed elsewhere. Found only by ids, in this order:
//   1. by person: the people the telling names (the relation slot's directory), then every open
//      item, rule, told line, event and belief of Uuli's about them;
//   2. by message: every open list item made from a message the telling's lines were formed from
//      (`keepers.evidence`), by that message's id;
//   3. by the same text: two claims with one text are one belief.
// Each thing found is then settled (the turn answered it), asked about, or left with a reason,
// never skipped (`settleBearing`). Nothing here reads a sentence: no words, no meaning, no floor.
// In a chat the AI gets every line found and settles each with its own tool; on a card with no AI
// the person is asked about each.
import type { Claim, Guardrail } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { Gate } from '../gate/index.ts';
import {
  claimsStanding,
  heldAbout,
  isTold,
  rejectedTexts,
  sameText,
  sameTextKey
} from '../truth/held-about.ts';
import { openItemsFromEvents } from '../truth/list.ts';
import { items } from '../truth/now.ts';
import { openRoles } from '../truth/relation.ts';

/** What a telling is: the ids it names. */
export interface Telling {
  /** The telling in words, for the caller. Bearing reads none of them. */
  words?: readonly string[];
  /**
   * What it is about: a person's thing id (`e:...`) or a name the one matcher ties to someone, or
   * any other subject id (a project, an activity, a series), looked from as it is.
   */
  people?: readonly string[];
  /** What it names itself, by ref (`claim:<id>`, `item:<id>`, `event:<id>`): a line it fixes. */
  refs?: readonly string[];
  /**
   * The messages its lines were formed from, by event id, as a list item's `evidence` names them:
   * every open item made from one of them is found.
   */
  events?: readonly string[];
}

/** The turn a telling came in. */
export interface TurnContext {
  now?: Date;
  /**
   * The gate of the exit the result goes out by. With one, what the rules hold is left out, and a
   * rule the user's AI may not read is never named.
   */
  gate?: Gate;
}

export type BearingKind = 'item' | 'rule' | 'told' | 'event' | 'belief';

/** One thing Uuli holds that a telling bears on, read fresh. */
export interface Bearing {
  /** `item:<id>`, `rule:<id>`, `claim:<id>` (a told line or a belief) or `event:<id>`. */
  ref: string;
  kind: BearingKind;
  /** What it shows as on the user's own screen. */
  text: string;
  /** How it stands now: an item's answer and status, a claim's status, a rule's people. */
  state: string;
  /** How it was found: by a shared id (a person or a message), or by the same text. */
  by: 'id' | 'same-text';
  /** The person it was found through, when by a person's id. */
  person?: string;
  /** How many of the ids looked from found it: the more, the closer. */
  links: number;
}

/** What bearing looks from: a person by every id they go by, or one other subject id. */
interface Looked {
  key: string;
  subjects: readonly string[];
  person: boolean;
}

/** A rule's people, by name, as the card says them. */
const ruleNames = (g: Guardrail): string[] => [...(g.people ?? []), ...(g.except ?? [])];

/** How a rule stands, in a few words. */
const ruleState = (g: Guardrail): string =>
  [
    g.people?.length ? `kept from ${g.people.join(', ')}` : '',
    g.groups?.length ? `kept from ${g.groups.join(', ')}` : '',
    g.except?.length ? `may know: ${g.except.join(', ')}` : ''
  ]
    .filter(Boolean)
    .join('; ') || 'kept';

/**
 * What Uuli holds that a telling is about, each with its state read now. By id first (the people
 * it names, then everything about them), then the open items made from the messages it names,
 * then every claim with the same text as one found or one it fixes. Each ref once; what the
 * telling fixes itself is not among them.
 */
export async function bearingOf(telling: Telling, turn: TurnContext = {}): Promise<Bearing[]> {
  const now = turn.now ?? new Date();
  const roles = await openRoles();
  const out = new Map<string, Bearing>();
  const add = (b: Omit<Bearing, 'links'>) => {
    const had = out.get(b.ref);
    if (had) had.links += b.by === 'id' ? 1 : 0;
    else out.set(b.ref, { ...b, links: b.by === 'id' ? 1 : 0 });
  };

  // 1. By id: each person the telling names, and everything held about them. A person by every id
  // they go by; any other subject id as itself, named by no rule.
  const looked = new Map<string, Looked>();
  for (const who of telling.people ?? []) {
    const id = /^[a-z]+:./.test(who);
    const p = !id || who.startsWith('e:') ? roles.person?.(who) : undefined;
    if (p) looked.set(p.key, { key: p.key, subjects: p.subjects, person: true });
    else if (id) looked.set(who, { key: who, subjects: [who], person: false });
  }
  const people = [...looked.values()];
  const rules = people.length ? await (await memory()).guardrails() : [];
  const claimsFound: Claim[] = [];
  for (const p of people) {
    const same = (who: string) => p.person && roles.person?.(who)?.key === p.key;
    const held = await heldAbout(p.subjects, {
      now,
      ...(p.person ? { names: same } : {}),
      ...(turn.gate ? { gate: turn.gate } : {})
    });
    for (const i of held.items)
      add({
        ref: i.ref,
        kind: 'item',
        text: i.title,
        state: `holder: ${i.holder}, answer: ${i.answer}, status: ${i.status}`,
        by: 'id',
        person: p.key
      });
    for (const c of held.claims) {
      claimsFound.push(c);
      add({
        ref: `claim:${c.id}`,
        kind: isTold(c) ? 'told' : 'belief',
        text: c.text,
        state: c.status,
        by: 'id',
        person: p.key
      });
    }
    for (const e of held.events)
      add({
        ref: e.ref,
        kind: 'event',
        text: e.title ?? '',
        state: e.on ? `on ${e.day ?? e.at}` : 'off',
        by: 'id',
        person: p.key
      });
    for (const g of rules) {
      if (!p.person || !g.enabled || g.kind !== 'never_say' || !ruleNames(g).some(same)) continue;
      add({
        ref: `rule:${g.id}`,
        kind: 'rule',
        text: g.phrase,
        state: ruleState(g),
        by: 'id',
        person: p.key
      });
    }
  }

  // 2. By message: the open items made from a message the telling's lines were formed from.
  for (const b of await itemsFromEvents(telling.events ?? [], turn.gate)) add(b);

  // What the telling names itself is not something it bears on: it is what it changes.
  const own = new Set(telling.refs ?? []);
  const ownClaims = await claimsStanding(
    [...own].flatMap((r) => (r.startsWith('claim:') ? [r.slice('claim:'.length)] : []))
  );

  // 3. The same text: a copy of a found claim, or of what the telling fixes, is the same belief.
  for (const c of await sameText([...claimsFound, ...ownClaims])) {
    if (own.has(`claim:${c.id}`) || out.has(`claim:${c.id}`)) continue;
    if (turn.gate && !(await turn.gate.keep([{ text: c.text }])).length) continue;
    add({
      ref: `claim:${c.id}`,
      kind: isTold(c) ? 'told' : 'belief',
      text: c.text,
      state: c.status,
      by: 'same-text'
    });
  }
  for (const r of own) out.delete(r);
  return [...out.values()];
}

/**
 * Open list items made from these messages (`keepers.evidence`), by the messages' ids: never one
 * whose status the user set themselves. Through `gate` when given, so what the rules hold is not
 * found.
 */
async function itemsFromEvents(events: readonly string[], gate?: Gate): Promise<Bearing[]> {
  const ids = await openItemsFromEvents(events);
  if (!ids.length) return [];
  const open = (await items({ ids }, gate ? { gate } : {})).filter(
    (i) => i.title && i.status === 'open' && i.slots['item.status']?.by?.source !== 'you'
  );
  return open.map((i): Bearing => ({
    ref: i.ref,
    kind: 'item',
    text: i.title,
    state: `holder: ${i.holder}, answer: ${i.answer}, status: ${i.status}`,
    by: 'id',
    links: 1
  }));
}

/** What became of one thing a telling bears on. */
export type Settled =
  | { bearing: Bearing; how: 'settled' }
  | { bearing: Bearing; how: 'ask' }
  | { bearing: Bearing; how: 'left'; why: string };

/** Why a thing found is left as it stands. Plain words, for the log; never the user's words. */
export const LEFT = {
  rejected: 'the user already said this is not right',
  ownTool: 'changes only through its own tool, with a card',
  aiLeft: 'the AI was given it and left it as it stands'
} as const;

/**
 * Each thing found, settled, asked about or left with a reason; never skipped. `answered`: the
 * refs the turn already settled (a `change_item`, a `change_rule`, a note that fixes the line).
 * A rule or an event is left: each changes only through its own tool. A text the user said is not
 * right is never asked again. A card asks about the remaining lines. In chat, the model can
 * settle any numbered line it received in the prompt or from a tool during this turn.
 * Every thing comes back exactly once.
 */
export function settleBearing(
  found: readonly Bearing[],
  answered: ReadonlySet<string>,
  rejected: ReadonlySet<string>,
  opts: { ask?: boolean; given?: ReadonlySet<string> } = {}
): Settled[] {
  return found.map((b): Settled => {
    if (answered.has(b.ref)) return { bearing: b, how: 'settled' };
    if ((b.kind === 'told' || b.kind === 'belief') && rejected.has(sameTextKey(b.text)))
      return { bearing: b, how: 'left', why: LEFT.rejected };
    if (b.kind === 'rule' || b.kind === 'event')
      return { bearing: b, how: 'left', why: LEFT.ownTool };
    if (opts.ask || (opts.given && !opts.given.has(b.ref))) return { bearing: b, how: 'ask' };
    return { bearing: b, how: 'left', why: LEFT.aiLeft };
  });
}

/** Writes what was left and why to the log, by ref and kind only, never words. */
export function logLeft(settled: readonly Settled[]): void {
  for (const s of settled)
    if (s.how === 'left')
      console.info(`uuli: bearing left ${s.bearing.kind} ${s.bearing.ref}: ${s.why}`);
}

/**
 * Bearing found and settled in one call: what a telling bears on, with the rejected texts read
 * now. What is left is logged.
 */
export async function bearingSettled(
  telling: Telling,
  answered: ReadonlySet<string>,
  turn: TurnContext = {},
  opts: { ask?: boolean } = {}
): Promise<Settled[]> {
  const [found, rejected] = await Promise.all([bearingOf(telling, turn), rejectedTexts()]);
  const settled = settleBearing(found, answered, rejected, opts);
  logLeft(settled);
  return settled;
}
