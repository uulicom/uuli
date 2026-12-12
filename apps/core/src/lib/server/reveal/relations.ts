// Who each person is to the user, as the reveal's AI read it from their own words
// (docs/decisions/2026-12-08_who-someone-is-read-from-their-words.md). The AI sees each person's
// recent lines under their tag ([P1]) and names a relationship explicitly stated between the
// speakers, in any language, copying the words that say it. Code keeps a
// reading only when those words are in a line it was given under that person, and binds it to the
// person by id through the tag, never by name. Each is kept in the person's one relation slot as a
// tentative claim of the reveal's (`truth/relation.ts`): the user's own word (a Yes on it, Not
// right, a telling or the People page) outranks it, and once they have spoken, a later run never
// forms it again. Read back into the next reveal's people lines, so a relationship read once is
// never asked about.
import { identityKey } from '@uuli/funnel';
import { RELATION_KINDS, type RelationKind, type SubjectId } from '@uuli/contract';
import type { RevealDiagnostics } from './diagnostics.ts';
import { contactNames, withContactNames } from '../gate/names.ts';
import { openRoles, writeRelations } from '../truth/relation.ts';

/**
 * One reading as the AI gives it: the person's tag, what they are to the user, the People page's
 * kind it is when one fits, and the words.
 */
export interface RelationOut {
  person: string;
  is: string;
  kind?: string;
  said: string;
  speaker: 'user' | 'contact';
  basis: 'explicit' | 'address' | 'third_party';
}

/** A reading code checked: the person's ids, what they are to the user, and the words cited. */
export interface ReadRelation {
  persons: SubjectId[];
  is: string;
  kind?: RelationKind;
  said: string;
}

/** The longest a relationship may be said in: a few words, never a sentence. */
const IS_MOST = 40;

/** Letters and digits, lower case, single spaces: the form cited words are compared in. */
const fold = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Where the gate put a label for a person in what the AI read: those words are not theirs. */
const LABEL = /\b(?:contact\s+\d+|a contact|someone)\b/i;

/**
 * Whether the words the AI cited are in one of the lines it was given under that person. The
 * labels the gate gave people in place of their names split the quote; every other part must be
 * there, in one line.
 */
export function citedIn(said: string, heard: readonly string[]): boolean {
  const parts = said
    .split(LABEL)
    .map(fold)
    .filter((p) => p.length > 0);
  if (!parts.length || parts.join('').length < 2) return false;
  return heard.some((h) => {
    const line = ` ${fold(h)} `;
    return parts.every((p) => line.includes(` ${p} `));
  });
}

/** A numbered contact with several identities keeps its number on the reveal screen. */
export async function revealContactNames(): Promise<Record<string, string>> {
  const [names, roles] = await Promise.all([contactNames(), openRoles()]);
  return Object.fromEntries(
    Object.entries(names).filter(([, name]) => !identityKey(name) && !roles.ambiguous?.(name))
  );
}

/** Only the counters reach the local report. One occurrence is one replacement in a rendered field. */
export function renderRevealNames<T>(
  value: T,
  names: Record<string, string>,
  path: 'packs' | 'summary' | 'early-summary',
  diagnostics?: RevealDiagnostics
): T {
  if (!diagnostics) return withContactNames(value, names);
  let restored = 0;
  let unresolved = 0;
  const result = withContactNames(value, names, (found) => {
    if (found) restored++;
    else unresolved++;
  });
  diagnostics.record({ step: 'render-names', path, restored, unresolved });
  return result;
}

export interface HeardLine {
  words: string;
  speaker: RelationOut['speaker'];
}

/**
 * The readings the evidence allows: a person tag the packs gave (`cites`), a relationship in a few
 * words that asks nothing, and words cited from a line under that person (`heard`). One per person.
 */
export function checkRelations(
  out: readonly RelationOut[] | undefined,
  cites: Readonly<Record<string, readonly string[]>>,
  heard: Readonly<Record<string, readonly HeardLine[]>>,
  diagnostics?: RevealDiagnostics
): ReadRelation[] {
  const seen = new Set<string>();
  const kept: ReadRelation[] = [];
  for (const r of out ?? []) {
    if (typeof r?.person !== 'string' || typeof r.is !== 'string' || typeof r.said !== 'string')
      continue;
    const tag = r.person.replace(/[[\]\s]/g, '').toUpperCase();
    const is = r.is.trim().replace(/\s+/g, ' ');
    if (!/^P\d+$/.test(tag) || seen.has(tag)) continue;
    if (!is || is.length > IS_MOST || is.includes('?')) continue;
    const persons = (cites[tag] ?? []).filter((id): id is SubjectId => id.startsWith('e:'));
    if (r.basis !== 'explicit' || (r.speaker !== 'user' && r.speaker !== 'contact')) {
      diagnostics?.record({
        step: 'relation',
        subjects: diagnostics.subjects(persons),
        outcome:
          r.basis === 'address'
            ? 'address'
            : r.basis === 'third_party'
              ? 'third-party'
              : 'invalid-basis'
      });
      continue;
    }
    const words = (heard[tag] ?? [])
      .filter((line) => line.speaker === r.speaker)
      .map((line) => line.words);
    if (!persons.length || !citedIn(r.said, words)) {
      diagnostics?.record({
        step: 'relation',
        subjects: diagnostics.subjects(persons),
        outcome:
          citedIn(
            r.said,
            (heard[tag] ?? []).map((l) => l.words)
          ) && persons.length
            ? 'wrong-speaker'
            : 'uncited'
      });
      continue;
    }
    diagnostics?.record({
      step: 'relation',
      subjects: diagnostics.subjects(persons),
      outcome: 'accepted'
    });
    seen.add(tag);
    const kind = RELATION_KINDS.find((k) => k === r.kind);
    kept.push({ persons, is, ...(kind ? { kind } : {}), said: r.said.trim() });
  }
  return kept;
}

/** What one person is to the user as Uuli holds it now, and whether the user said so. */
export interface HeldRelation {
  relation: string;
  /** The user's own word: what they told Uuli, or their People page. */
  mine: boolean;
  /** The claim that holds it, so a press binds to it by id. */
  claim: string;
  /** The words the reveal cited for it; none on the user's own. */
  said?: string;
}

/**
 * Each person's relationship as every reader names it, by id (`truth/relation.ts`): the user's
 * own word first, else the one the reveal read. A person the user said it is not right about, or
 * whose People page and telling disagree, has none.
 */
export async function heldRelations(
  subjects: readonly string[]
): Promise<Map<string, HeldRelation>> {
  const out = new Map<string, HeldRelation>();
  if (!subjects.length) return out;
  const roles = await openRoles();
  for (const s of subjects) {
    const role = roles.of(s as SubjectId);
    if (!role.is || !role.claim) continue;
    const said = role.from === 'reveal' ? role.claim.receipts[0]?.detail : undefined;
    out.set(s, {
      relation: role.is,
      mine: role.from !== 'reveal',
      claim: role.claim.id,
      ...(said ? { said } : {})
    });
  }
  return out;
}

/**
 * Keeps the reveal's readings in the relation slot, tentative, one action (`writeRelations`). A
 * person the user already spoke about is left as they said; the same reading again changes
 * nothing; a different one retires the reveal's earlier reading. Gives the change, or null when
 * nothing changed.
 */
export async function keepRelations(
  read: readonly ReadRelation[],
  now = new Date()
): Promise<number | null> {
  return writeRelations(
    read.flatMap((r) =>
      r.persons.map((who) => ({
        who,
        relation: r.is,
        from: 'reveal' as const,
        words: r.said,
        ...(r.kind ? { kind: r.kind } : {})
      }))
    ),
    now
  );
}
