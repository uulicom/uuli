// Who a draft is for: the person its card names ("To Hal:", "To your partner:"), by their thing id
// when Uuli knows them, with the group their relation slot puts them in. Nothing here reads the
// user's request: a card names its reader, and the name or role is looked up in the one relation
// slot (`truth/relation.ts`), as every other reader of who someone is does. A reader Uuli cannot
// tell apart, or place in a group, stays kept from by every rule that could mean them.
// Decision: docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md.
import type { Claim, PersonRole, RelationGroup } from '@uuli/contract';
import type { Relationship } from '../../people/types.ts';
import { standing } from '../truth/now.ts';
import { openRoles, type Roles } from '../truth/relation.ts';
import { ownName } from '../writing/name.ts';
import { ANYONE, OWN, type Reader } from './audience.ts';

/**
 * The group a People page relationship puts someone in. The page's own choices, a closed list, so
 * a partner set there is family without a word of anyone's being read. Used only when the relation
 * slot keeps no group of its own.
 */
const PAGE_GROUP: Record<Relationship, RelationGroup | null> = {
  me: null,
  partner: 'family',
  child: 'family',
  parent: 'family',
  sibling: 'family',
  family: 'family',
  friend: 'friends',
  colleague: 'work',
  pet: null,
  other: null
};

/**
 * The group a role puts someone in: the slot's own, else the kind a telling gave (a closed list the
 * AI picked from), else the People page's choice.
 */
function groupOf(role: PersonRole): RelationGroup | null {
  if (role.unsure) return null;
  if (role.group) return role.group;
  if (role.kind) return PAGE_GROUP[role.kind];
  if (role.from === 'people-page' && role.is && Object.hasOwn(PAGE_GROUP, role.is))
    return PAGE_GROUP[role.is as Relationship];
  return null;
}

/** The words in front of a role: "your partner", "my solicitor", "the library". */
const OWNED = /^(?:my|your|our|the)\s+/i;

/** Who `said` is: one reader, looked up in the relation slot. */
export type ReadersOf = (said: string | null | undefined) => Reader;

/**
 * Opens one read of who the user's people are, for every card of one answer. A card naming no
 * one is for someone Uuli knows nothing of (`ANYONE`): every rule that names people keeps from
 * them. The user's own name, exactly, is the user's own screen; a piece that is the user's own
 * names no one (the draft tool's `to` left out). Never throws: when the slot
 * cannot be read, a name stands as said and its group is unknown.
 */
export async function openReaders(): Promise<ReadersOf> {
  const [roles, relations, me] = await Promise.all([
    openRoles().catch((e: unknown): Roles | null => {
      console.error('uuli: who your people are could not be read for a draft', e);
      return null;
    }),
    relationClaims(),
    ownName().catch(() => null)
  ]);
  // Each role the people the slot speaks of go by now (`roles.of`, the one rule), with each person
  // who has it once: their name, and the id their role was read on.
  const byRole = new Map<string, Map<string, `e:${string}`>>();
  for (const subject of new Set(relations.map((c) => c.subject))) {
    if (!roles || !subject.startsWith('e:')) continue;
    const role = roles.of(subject as `e:${string}`);
    const is = role.is?.trim().toLowerCase();
    if (!is || role.unsure) continue;
    const person = roles.person?.(subject)?.key ?? subject;
    const people = byRole.get(is) ?? new Map<string, `e:${string}`>();
    if (!people.has(person)) people.set(person, role.subject);
    byRole.set(is, people);
  }
  const mine = me?.trim().toLowerCase() ?? '';
  return (said) => {
    const raw = (said ?? '').trim();
    if (!raw) return ANYONE;
    if (mine && raw.toLowerCase() === mine) return OWN;
    const bare = raw.replace(OWNED, '');
    const named = roles?.byName(raw) ?? (bare !== raw ? roles?.byName(bare) : undefined);
    if (named)
      return {
        to: 'someone',
        who: raw,
        said: raw,
        id: named.subject,
        name: named.person.key,
        group: groupOf(named)
      };
    // A role only one of their people has: that person.
    const having = byRole.get(bare.toLowerCase());
    if (roles && having?.size === 1) {
      const [person, subject] = [...having][0];
      return {
        to: 'someone',
        who: raw,
        said: raw,
        id: subject,
        name: person.startsWith('e:') ? null : person,
        group: groupOf(roles.of(subject))
      };
    }
    // A role Uuli cannot tie to one person ("your friend"): someone it cannot tell apart.
    if (bare !== raw || /^\p{Ll}/u.test(raw)) return { to: 'someone', who: null, said: raw };
    return { to: 'someone', who: raw, said: raw, id: null, group: null };
  };
}

/** The relation claims that stand, read through the truth layer, for a card that names a role. */
async function relationClaims(): Promise<Claim[]> {
  return standing({ slots: ['person.relation'] }).catch(() => []);
}

/**
 * The reader of a piece for a named person outside a chat (Get it ready, a reply in Make, the
 * panel): the same lookup as a chat's card.
 */
export async function readerNamed(who: string | null | undefined): Promise<Reader> {
  if (!who?.trim()) return ANYONE;
  return (await openReaders())(who);
}
