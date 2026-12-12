// Who a rule keeps its topic from, and who a piece of text is for (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). A rule is a topic, the
// people and groups who must not learn it, and who may still know. Nothing is kept from the user's
// own AI: it is told every rule and leaves the topic out of what it writes for those people.
// Nothing here reads what the user's words say: the rule tools pass the answers.
import type { Guardrail, ReaderGroup, RelationGroup, RuleAnswers } from '@uuli/contract';
import { answersFromAudience, groupsInOrder } from '@uuli/memory';

/** The groups a rule can name; Uuli guesses who is in each from where and how they talk. */
export const GROUPS = ['work', 'family', 'clients', 'friends'] as const;
export type RuleGroup = (typeof GROUPS)[number];
export const isGroup = (x: string): x is RuleGroup => (GROUPS as readonly string[]).includes(x);

/** The fields of a stored rule its answers are read from. */
export type RuleShape = Pick<
  Guardrail,
  'kind' | 'people' | 'except' | 'standIn' | 'groups' | 'phrase' | 'maySay'
> & { builtin?: boolean };

/**
 * A rule's answers as they stand. A rule with no groups and no people is kept from anyone the
 * user writes to.
 */
export function answersOf(rule: Partial<RuleShape> | null | undefined): RuleAnswers {
  const people = [...(rule?.people ?? [])];
  const groups = rule?.groups?.length
    ? groupsInOrder(rule.groups)
    : people.length
      ? []
      : answersFromAudience('never_say', undefined).groups;
  return {
    what: rule?.phrase ?? '',
    people: { keptFrom: people, groups, mayKnow: [...(rule?.except ?? [])] },
    ...(rule?.standIn ? { standIn: rule.standIn } : {}),
    ...(rule?.maySay?.length ? { maySay: [...rule.maySay] } : {})
  };
}

/**
 * Who a piece of text is for. `own`: the user's own screen. `someone`: a draft card or a send, for
 * a person (`gate/reader.ts` `openReaders`): `who` as the card names them, null when it names no one
 * Uuli can tell apart ("your friend" when two are); `said`, the card's own words for them; `id`
 * and `name`, the person Uuli knows them as; `group`, the group their relation slot puts them in,
 * null when not known. `tools`: the user's connected AI or another agent. Never read from the
 * request's words (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
 */
export type Reader =
  | { to: 'own' }
  | {
      to: 'someone';
      who: string | null;
      said?: string;
      id?: `e:${string}` | null;
      name?: string | null;
      group?: RelationGroup | null;
    }
  | { to: 'tools' };

export const OWN: Reader = { to: 'own' };
/** A piece for someone Uuli knows nothing of: every rule that names people keeps from them. */
export const ANYONE: Reader = { to: 'someone', who: null };

/**
 * Whether a reader is in a group: their relation slot's group says it (`none`: in no group), else
 * null, and a rule that names the group keeps its thing from them (unsure counts as kept).
 */
export function tieOf(
  reader: Extract<Reader, { to: 'someone' }>,
  group: RuleGroup
): boolean | null {
  if (!reader.group) return null;
  return reader.group === group;
}

/** Every name a reader goes by: as the card says it, and as Uuli knows them. */
const namesOf = (reader: Extract<Reader, { to: 'someone' }>): string[] =>
  [reader.who, reader.name].filter((n): n is string => !!n?.trim());

/** A name without "the", "my" or "our" in front, lowercased: "the Library" reads "library". */
const bareName = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/^(?:the|my|our|your)\s+/, '');

/**
 * Two names for one reader: the same, or one the first word of the other ("Gary" and "Gary
 * Pocock", "the library" and "the library team").
 */
export const sameName = (a: string, b: string): boolean => {
  const x = bareName(a);
  const y = bareName(b);
  return !!x && !!y && (x === y || x.split(/\s+/)[0] === y.split(/\s+/)[0]);
};

/**
 * One name for one reader, exactly: the same whole name, "the", "my" or "our" in front aside.
 * What releases a thing ("may know", "This message only") is matched this way, never by a first
 * word, so "may know Gary Smith" never lets another Gary know.
 */
export const wholeName = (a: string, b: string): boolean => {
  const x = bareName(a);
  return !!x && x === bareName(b);
};

/** Whether a rule's "may know" lets this reader know: by whole name, or a group they are surely in. */
export function excepted(rule: Partial<RuleShape> | null | undefined, reader: Reader): boolean {
  if (reader.to !== 'someone' || !rule?.except?.length) return false;
  const names = namesOf(reader);
  return rule.except.some((e) =>
    isGroup(e) ? tieOf(reader, e) === true : names.some((n) => wholeName(e, n))
  );
}

/**
 * Whether a rule keeps its thing from this reader, from its answers alone. The user's own screen:
 * only a rule kept from the AI and covered on their screens (what "kept from everyone" was). Their
 * AI: only a rule kept from it. Someone else: anything written for someone else, a group they may
 * be in (unsure counts as kept), or a person the rule names; a "may know" lets them know.
 */
export function keptFrom(rule: Partial<RuleShape> | null | undefined, reader: Reader): boolean {
  const a = answersOf(rule);
  // Nothing is kept from the user's own screens or their AI: it is told every rule.
  if (reader.to !== 'someone') return false;
  if (excepted(rule, reader)) return false;
  if (a.people.groups.includes('anyone I write to')) return true;
  for (const g of GROUPS)
    if (a.people.groups.includes(g) && tieOf(reader, g) !== false) return true;
  if (a.people.keptFrom.length) {
    const names = namesOf(reader);
    if (!names.length || !reader.who) return true;
    if (a.people.keptFrom.some((p) => names.some((n) => sameName(p, n)))) return true;
  }
  return false;
}

/** The groups a rule keeps its thing from that this reader may be in, though Uuli cannot tell. */
export function unsureGroups(
  rule: Partial<RuleShape> | null | undefined,
  reader: Reader
): RuleGroup[] {
  if (reader.to !== 'someone') return [];
  const a = answersOf(rule);
  if (a.people.groups.includes('anyone I write to') || excepted(rule, reader)) return [];
  const names = namesOf(reader);
  if (a.people.keptFrom.some((p) => names.some((n) => sameName(p, n)))) return [];
  return GROUPS.filter((g) => a.people.groups.includes(g) && tieOf(reader, g) === null);
}

/**
 * The words the user asked for in a rule's place ("a family thing"), or null when they named none:
 * then a piece leaves the thing out in plain words, with no stock phrase. The stock words older
 * rules were saved with were cleared once (memory's once step `rule-stand-in-defaults`).
 */
export function namedStandIn(rule: Pick<Guardrail, 'standIn' | 'phrase'>): string | null {
  return rule.standIn?.trim() || null;
}

/** The words a group of a rule goes by in its effect: "work people", "anything written for someone else". */
export const GROUP_LABEL: Record<ReaderGroup, string> = {
  work: 'work people',
  family: 'family',
  clients: 'clients',
  friends: 'friends',
  'anyone I write to': 'anything written for someone else'
};

/** "a", "a and b", "a, b and c". */
export function listed(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}
