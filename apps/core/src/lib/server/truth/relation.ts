// Who someone is to the user, in one place (docs/decisions/2026-12-09_who-someone-is-lives-in-one-place.md).
// Every source writes the person's one `person.relation` slot: what the user told Uuli (the note
// tool's `relation` field), the People page, and what the reveal's AI read from their words. Every
// reader asks the same function (`openRoles`, `roleOf`), so People, a chat, a draft, the reveal and
// the MCP server name a person the same way.
//
// The order of trust is `RELATION_TRUST`. What the user told Uuli and the People page rank
// together: the newest of each counts, and when the two disagree no role is named (`unsure`). The
// reveal's reading counts only when the user has said nothing about the person. Nothing here reads
// a sentence: a told relation comes from the note tool's fields.
import {
  RELATION_GROUPS,
  RELATION_KINDS,
  type Claim,
  type ClaimId,
  type JsonValue,
  type PersonRole,
  type RelationFrom,
  type RelationGroup,
  type RelationKind,
  type SubjectId
} from '@uuli/contract';
import { memory, type Memory } from '@uuli/memory';
import type { Bearing, TurnContext } from '../live/bearing.ts';
import { nameKey, nameMatcher } from '../life/match-names.ts';
import { personId } from '../processors/people.ts';
import { apply, type NewClaim, type TruthOp } from './apply.ts';
import { replacedByProse } from './base.ts';
import { IN_PLAY, sameValue } from './settle.ts';
import type { SetRelationArgs } from './slots.ts';

const SLOT = 'person.relation';

/** The longest a relationship may be said in: a few words, never a sentence. */
export const RELATION_MOST = 40;

/** A relation as it is kept: trimmed, single spaces, at most a few words. Null when it is none. */
export function cleanRelation(relation: string): string | null {
  const r = relation.normalize('NFKC').trim().replace(/\s+/g, ' ');
  return r && r.length <= RELATION_MOST && !r.includes('?') ? r : null;
}

/** Where each source's claim says it came from (`Claim.origin`). */
const ORIGIN: Record<RelationFrom, string> = {
  told: 'told',
  'people-page': 'people-page',
  reveal: 'messages'
};

/** Which source a relation claim is: the user's own word is told unless the People page set it. */
export function fromOf(c: Pick<Claim, 'source' | 'origin'>): RelationFrom | null {
  if (c.source === 'you') return c.origin === 'people-page' ? 'people-page' : 'told';
  if (c.source === 'uuli.reveal') return 'reveal';
  return null;
}

const relationOf = (c: Claim): string =>
  String((c.value as { relation?: unknown } | null)?.relation ?? '');

/** The group a relation claim keeps (family, work, clients, friends or none), or null. */
const groupOf = (c: Claim): RelationGroup | null => {
  const g = (c?.value as { group?: unknown } | null)?.group;
  return RELATION_GROUPS.includes(g as RelationGroup) ? (g as RelationGroup) : null;
};

/**
 * The People page's kind a relation claim is: the kind the note tool kept, else its word when the
 * word is a kind itself (the People page keeps its kinds as words). Null for a word kept with no
 * kind ("cousin" told before kinds): it is shown as written and never read for one.
 */
const kindOf = (c: Claim): RelationKind | null => {
  const k = (c?.value as { kind?: unknown } | null)?.kind ?? relationOf(c);
  return RELATION_KINDS.includes(k as RelationKind) ? (k as RelationKind) : null;
};

/**
 * Whether a telling and the People page say one thing: the same kind, else the same words. A
 * telling kept with no kind ("brother") and a page kind ("sibling") differ, so Uuli asks.
 */
const agree = (told: Claim, page: Claim): boolean => {
  const a = kindOf(told);
  const b = kindOf(page);
  return a && b ? a === b : nameKey(relationOf(told)) === nameKey(relationOf(page));
};

const newer = (a: Claim, b: Claim) => a.saidAt.localeCompare(b.saidAt) || a.seq - b.seq;
const newest = (cs: Claim[]): Claim | undefined => cs.slice().sort(newer).at(-1);

/** One person's role as every reader names it, with the claim it rests on. */
export interface RoleHeld extends PersonRole {
  /** The claim the role rests on; none when no role is named. */
  claim?: Claim;
  /** When unsure: what the user told Uuli and what their People page says, for Uuli to ask. */
  sides?: { told: string; page: string };
}

/**
 * The one rule, pure. `claims`: the person's relation claims in play, the user's rules already
 * applied. `spoke`: the user said something about the person in their own words that is not a
 * relation (a "Not right" on a reading), so the reveal's reading no longer counts.
 */
export function roleFrom(subject: SubjectId, claims: readonly Claim[], spoke = false): RoleHeld {
  const none: RoleHeld = { subject: subject as `e:${string}`, is: null, unsure: false, from: null };
  /** The group and the kind the claim keeps, only those it keeps. */
  const grouped = (c: Claim) => {
    const group = groupOf(c);
    const kind = kindOf(c);
    return { ...(group ? { group } : {}), ...(kind ? { kind } : {}) };
  };
  const on = (from: RelationFrom) =>
    newest(claims.filter((c) => fromOf(c) === from && relationOf(c)));
  const told = on('told');
  const page = on('people-page');
  if (told && page && !agree(told, page))
    return { ...none, unsure: true, sides: { told: relationOf(told), page: relationOf(page) } };
  // The told word when both agree: it is the user's own and says more ("cousin", not "family").
  const mine = told ?? page;
  if (mine)
    return { ...none, is: relationOf(mine), from: fromOf(mine), claim: mine, ...grouped(mine) };
  if (spoke) return none;
  const read = on('reveal');
  return read
    ? { ...none, is: relationOf(read), from: 'reveal', claim: read, ...grouped(read) }
    : none;
}

/** One person as the directory knows them: their name key and every subject id they go by. */
export interface Known {
  key: string;
  /** Their thing ids: their Memory nodes, and the id a name with no node gives. */
  subjects: SubjectId[];
  /** Their Memory node ids alone, first the one a new relation is kept on. */
  nodes: SubjectId[];
}

/** The id a person known only by name goes by: the same as a message sender with no handle. */
const nameSubject = (key: string) => personId(key) as SubjectId;

/** The name key a relation claim was kept under (`name:<key>` in its keys). */
const keyOfClaim = (c: Claim): string | undefined =>
  c.keys?.find((k) => k.startsWith('name:'))?.slice('name:'.length) || undefined;

/**
 * Everyone Uuli knows by name: their Memory nodes, the People page, the people in their chats and
 * the people a relation was told about. A name is tied to one of them only by the one matcher
 * (`nameMatcher`): the whole name, or a one-word name whose first name only one of them has.
 */
async function directory(
  mem: Memory,
  claims: readonly Claim[]
): Promise<{
  byName: (name: string) => Known | undefined;
  bySubject: (subject: string) => Known | undefined;
  ambiguous: (name: string) => boolean;
}> {
  // Lazy: the People page's reader imports this file.
  const { readPeople } = await import('../people.ts');
  const [nodes, photos, chats] = await Promise.all([
    mem.db
      .query<{ id: string; label: string }>(
        `select id, label from nodes
         where type = 'entity' and facts->>'kind' = 'person' and not hidden and id like 'e:%'`
      )
      .then((r) => r.rows),
    readPeople().catch(() => []),
    mem.db
      .query<{ who: string }>(
        `select distinct who from passages where source = 'messages' and who is not null`
      )
      .then((r) => r.rows.map((x) => x.who))
      .catch(() => [] as string[])
  ]);
  const byKey = new Map<string, { subjects: Set<SubjectId>; nodes: Set<SubjectId> }>();
  const add = (name: string, subject?: SubjectId, node = false) => {
    const key = nameKey(name);
    if (!key) return;
    const k = byKey.get(key) ?? { subjects: new Set([nameSubject(key)]), nodes: new Set() };
    if (subject) k.subjects.add(subject);
    if (subject && node) k.nodes.add(subject);
    byKey.set(key, k);
  };
  for (const n of nodes) add(n.label, n.id as SubjectId, true);
  for (const p of photos) add(p.name);
  const onPage = new Set(photos.map((p) => nameKey(p.name)).filter((k) => k.includes(' ')));
  for (const who of chats) add(who);
  for (const c of claims) {
    const key = keyOfClaim(c);
    if (key) add(key, c.subject);
  }
  // A one-word name (a contact saved as "Sam", a telling about "Sam") is the People-page person
  // whose first name it is, when only one person on the page has it.
  const ambiguous = new Set([...byKey].filter(([, k]) => k.nodes.size > 1).map(([key]) => key));
  const alias = new Map<string, string>();
  for (const key of byKey.keys()) {
    if (key.includes(' ') || ambiguous.has(key)) continue;
    const page = [...onPage].filter((k) => k.split(' ')[0] === key);
    if (page.length === 1 && !ambiguous.has(page[0])) {
      const nodes = new Set([...byKey.get(key)!.nodes, ...byKey.get(page[0])!.nodes]);
      if (nodes.size <= 1) alias.set(key, page[0]);
    }
  }
  for (const [one, page] of alias) {
    const [from, to] = [byKey.get(one)!, byKey.get(page)!];
    for (const s of from.subjects) to.subjects.add(s);
    for (const s of from.nodes) to.nodes.add(s);
  }
  const known = new Map<string, Known>();
  const bySubject = new Map<string, Known>();
  for (const [key, k] of byKey) {
    if (alias.has(key)) continue;
    if (ambiguous.has(key)) {
      for (const id of k.nodes) bySubject.set(id, { key, subjects: [id], nodes: [id] });
      continue;
    }
    const person: Known = { key, subjects: [...k.subjects], nodes: [...k.nodes].sort() };
    known.set(key, person);
    for (const s of person.subjects) if (!bySubject.has(s)) bySubject.set(s, person);
  }
  const entries = [...known.values()].map((p) => ({ name: p.key, value: p }));
  for (const [one, page] of alias) entries.push({ name: one, value: known.get(page)! });
  // Include each same-named person so a first-name lookup cannot pick somebody else.
  for (const key of ambiguous)
    for (const id of byKey.get(key)!.nodes) entries.push({ name: key, value: bySubject.get(id)! });
  const match = nameMatcher(entries);
  return {
    byName: match,
    bySubject: (s) => bySubject.get(s),
    ambiguous: (n) => ambiguous.has(nameKey(n))
  };
}

/** The relation claims in play, a "Not right" on one taking it out of play. */
async function relationClaims(mem: Memory): Promise<Claim[]> {
  const found = await mem.claims({ slots: [SLOT], statuses: [...IN_PLAY] });
  const out = await replacedByProse(
    mem,
    found.filter((c) => c.status === 'superseded').map((c) => c.id)
  );
  return found.filter((c) => !out.has(c.id));
}

/** The subjects the user spoke about in their own prose, standing. */
async function spokeAbout(mem: Memory, subjects: readonly string[]): Promise<Set<string>> {
  if (!subjects.length) return new Set();
  const own = await mem.claims({
    subjects: [...subjects],
    sources: ['you'],
    slots: [null],
    statuses: ['standing']
  });
  return new Set(own.map((c) => c.subject));
}

/**
 * The claims the user's rules hold now are not read: who someone is to the user is a guarded
 * category, so a never-say rule that names the word keeps the role from every reader.
 */
async function guarded(claims: Claim[]): Promise<Claim[]> {
  if (!claims.length) return claims;
  // Lazy: the gate's matcher reads the rules as they are now.
  const { openMatcher } = await import('../gate/match.ts');
  const verdicts = await (
    await openMatcher()
  ).judge(claims.map((c) => ({ text: [c.text, c.words].filter(Boolean).join('\n') })));
  return claims.filter((_, i) => verdicts[i] === null);
}

/** Every reader's one read: who each person is, by subject or by name. */
export interface Roles {
  ambiguous?(name: string): boolean;
  /** The role of the person this subject id is. */
  of(subject: SubjectId): RoleHeld;
  /** The role of the person this name is, by the one matcher; undefined when no one known is. */
  byName(name: string): (RoleHeld & { person: Known }) | undefined;
  /**
   * The person a subject id (`e:...`) or a name is, with every id they go by; undefined when no one
   * known is. What bearing (`live/bearing.ts`) looks from.
   */
  person?(whoOrId: string): Known | undefined;
}

/** Opens one read of who everyone is. Cheap enough per request; read again after a change. */
export async function openRoles(): Promise<Roles> {
  const mem = await memory();
  const all = await relationClaims(mem);
  const dir = await directory(mem, all);
  const kept = new Set(await guarded(all));
  const spoke = await spokeAbout(mem, [...new Set(all.map((c) => c.subject))]);
  const roleOver = (subject: SubjectId, subjects: readonly string[]): RoleHeld => {
    const ids = new Set(subjects);
    return roleFrom(
      subject,
      all.filter((c) => ids.has(c.subject) && kept.has(c)),
      subjects.some((s) => spoke.has(s))
    );
  };
  const of = (subject: SubjectId): RoleHeld =>
    roleOver(subject, dir.bySubject(subject)?.subjects ?? [subject]);
  return {
    of,
    ambiguous: dir.ambiguous,
    byName(name) {
      const person = dir.byName(name);
      if (!person) return undefined;
      return { ...roleOver(person.nodes[0] ?? person.subjects[0], person.subjects), person };
    },
    person(whoOrId) {
      return isId(whoOrId) ? dir.bySubject(whoOrId) : dir.byName(whoOrId);
    }
  };
}

/** The role every reader names one person by. */
export async function roleOf(subject: `e:${string}`): Promise<PersonRole> {
  const { subject: s, is, unsure, from, group, kind } = (await openRoles()).of(subject);
  return { subject: s, is, unsure, from, ...(group ? { group } : {}), ...(kind ? { kind } : {}) };
}

// Writes are one at a time, so two saves of the People page never add the same claim twice.
const g = globalThis as unknown as { uuliRelationTurn?: Promise<unknown> };
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = (g.uuliRelationTurn ?? Promise.resolve()).then(job, job);
  g.uuliRelationTurn = next.catch(() => {});
  return next;
}

const isId = (who: string) => /^e:.+/.test(who);

/** One relation to write. `relation: null` takes the People page's away (only for that source). */
export interface RelationWrite extends Omit<SetRelationArgs, 'relation'> {
  relation: string | null;
}

/**
 * Writes relations from one source in one action, with Undo (`truth/apply.ts`). For each: the
 * person is found by id, else by name through the one matcher, else kept under their name. The
 * same word again from the same source changes nothing. The reveal's reading is kept tentative,
 * and never once the user has said who the person is or that a reading is not right. Gives the
 * change, or null when nothing changed.
 */
export function writeRelations(
  writes: readonly RelationWrite[],
  now = new Date()
): Promise<number | null> {
  return inTurn(async () => {
    if (!writes.length) return null;
    const mem = await memory();
    const all = await relationClaims(mem);
    const dir = await directory(mem, all);
    const spoke = await spokeAbout(mem, [
      ...new Set([...all.map((c) => c.subject), ...writes.map((w) => w.who).filter(isId)])
    ]);
    const ops: TruthOp[] = [];
    const done = new Set<string>();
    for (const w of writes) {
      const byId = isId(w.who);
      if (!byId && dir.ambiguous(w.who)) continue;
      const person = byId ? dir.bySubject(w.who) : dir.byName(w.who);
      const key = person?.key ?? (byId ? undefined : nameKey(w.who));
      if (!byId && !key) continue;
      const subject: SubjectId = byId
        ? (w.who as SubjectId)
        : (person?.nodes[0] ?? nameSubject(key as string));
      const subjects = new Set(person?.subjects ?? [subject]);
      subjects.add(subject);
      const once = `${w.from}:${[...subjects].sort().join(',')}`;
      if (done.has(once)) continue;
      done.add(once);
      const on = all.filter((c) => subjects.has(c.subject));
      const mine = on.filter((c) => fromOf(c) === w.from);
      const relation = w.relation === null ? null : cleanRelation(w.relation);
      if (relation === null) {
        // Only the People page takes its word back; a telling is replaced by the next one.
        if (w.from === 'people-page')
          for (const c of mine) ops.push({ op: 'retire', target: c.id as ClaimId });
        continue;
      }
      // The group and the kind go with the relation, in the one slot (round 2, Shape B), only as
      // the contract names them.
      const group = w.group && RELATION_GROUPS.includes(w.group) ? w.group : undefined;
      const kind = w.kind && RELATION_KINDS.includes(w.kind) ? w.kind : undefined;
      const value: { relation: string; group?: RelationGroup; kind?: RelationKind } = {
        relation,
        ...(group ? { group } : {}),
        ...(kind ? { kind } : {})
      };
      if (w.from === 'reveal') {
        const userSaid =
          on.some((c) => c.source === 'you') || [...subjects].some((s) => spoke.has(s));
        if (userSaid || mine.some((c) => sameValue(c.value, value as JsonValue))) continue;
        for (const c of mine) ops.push({ op: 'retire', target: c.id as ClaimId });
      } else {
        const last = newest(mine);
        if (
          last &&
          sameValue(last.value, value as JsonValue) &&
          (last.words ?? null) === (w.words ?? null)
        )
          continue;
      }
      ops.push({
        op: 'add',
        claim: claimOf(w.from, subject, value, w.words, key, now)
      });
    }
    if (!ops.length) return null;
    return (await apply(`relation-${writes[0].from}`, ops, { now })).change;
  });
}

/** The claim one source keeps for a relation. */
function claimOf(
  from: RelationFrom,
  subject: SubjectId,
  value: { relation: string; group?: RelationGroup; kind?: RelationKind },
  words: string | undefined,
  key: string | undefined,
  now: Date
): NewClaim {
  const { relation } = value;
  const base = {
    subject,
    slot: SLOT,
    value,
    origin: ORIGIN[from],
    saidAt: now.toISOString(),
    ...(key ? { keys: [`name:${key}`] } : {})
  } as const;
  if (from === 'reveal')
    return {
      ...base,
      text: `Their words say they are your ${relation}.`,
      source: 'uuli.reveal',
      force: 'tentative',
      bound: 'sure',
      confidence: 'medium',
      receipts: words ? [{ source: 'messages', detail: words }] : [],
      handle: `relation:${subject}`
    };
  const told = from === 'told';
  return {
    ...base,
    text: told
      ? `You told Uuli they are your ${relation}.`
      : `Your People page says they are your ${relation}.`,
    ...(told && words ? { words, wordsBy: 'you' as const } : {}),
    source: 'you',
    force: 'settles',
    bound: told ? 'sure' : 'exact',
    handle: `relation:${from}:${subject}`
  };
}

/** One relation from one source. */
export async function setRelation(args: SetRelationArgs, now = new Date()): Promise<void> {
  await writeRelations([args], now);
}

/**
 * What a telling of who someone is bears on (round 2, Shape B): every line, belief, open item and
 * rule Uuli holds about that person, by their ids, each with its state and how near the telling it
 * is (`live/bearing.ts`). Read after the relation is kept, so a belief that says otherwise ("rents
 * bench space from you" after "my cousin, he pays nothing") is found though no line was numbered.
 * The note tool gives these to the AI to settle; what it leaves is asked or logged.
 */
export async function relationBearing(
  args: Pick<SetRelationArgs, 'who' | 'relation' | 'words'>,
  turn: TurnContext = {}
): Promise<Bearing[]> {
  const { bearingOf } = await import('../live/bearing.ts');
  return bearingOf({ words: [args.words?.trim() || args.relation], people: [args.who] }, turn);
}
