// The buckets as the person sees them: the latest suggestion, with their own choices
// laid over it. Their choices (keep, rename, not a bucket, the calendar, account, address and
// money each uses) are kept apart in `life-bucket-choices` by the bucket's id, which comes from
// the names on the Mac, so a new suggestion never undoes them (auto-ontology: certified edits
// survive a rebuild).
//
// Where a bucket came from is kept, so it can be attributed properly. A bucket is made of sources: the candidates Uuli found, each with the
// facts it rests on. A rename changes only the name; the sources, and everything they hold, stay
// tied to the bucket by its id, and earlier names stay as `aka`. The person can move one source,
// or a whole bucket, into another (one project into another), split a source out on its own (a client's work),
// and put one bucket inside another (Uuli inside New Altitude). Those moves are kept by source in
// `life-placements`, so they hold through every new suggestion and can each be undone.
import { memory } from '@uuli/memory';
import type { Candidate, Found, Member, PlaceFact, Signal } from './candidates.ts';
import { countryName, type WhereNow } from './place.ts';

export const BUCKET_KINDS = [
  'home',
  'work',
  'business',
  'side-project',
  'community',
  'school',
  'other'
] as const;
export type BucketKind = (typeof BUCKET_KINDS)[number];

/** One bucket as suggested: by the user's AI from the candidates, or by Uuli's own rules. */
export interface Suggested {
  /** Its first candidate's id. */
  id: string;
  name: string;
  kind: BucketKind;
  about: string;
  /** The candidates it joins, ids only. */
  from: string[];
  /** One of their own addresses, by its id in `Found.places`. */
  place?: string;
  /** ISO 4217. */
  money?: string;
}

export interface Suggestion {
  at: string;
  by: 'ai' | 'uuli';
  buckets: Suggested[];
  found: Found;
}

/** What the person chose for one bucket. */
export interface Choice {
  status?: 'kept' | 'dropped';
  name?: string;
  /** The bucket it sits inside, by that bucket's id (a source's id). */
  under?: string;
  /** Names it had before the person renamed it, newest last. */
  was?: string[];
  /** The kind and the line about it, as the person put them. */
  kind?: string;
  about?: string;
  calendar?: string;
  account?: string;
  address?: string;
  money?: string;
  at: string;
}

export interface LifeBucket {
  id: string;
  name: string;
  kind: BucketKind;
  about: string;
  status: 'suggested' | 'kept' | 'dropped';
  signals: Signal[];
  members: Member[];
  /** What it uses: the person's choice when they made one, else what the Mac shows. */
  uses: {
    calendar?: string;
    account?: string;
    address?: { label: string; line: string };
    money?: string;
  };
  /** Which of `uses` the person set themselves. */
  set: Use[];
  /** Which of `uses` come from the bucket it sits inside, having none of its own. */
  inherited: Use[];
  /** The bucket it sits inside. */
  parent?: string;
  /** Where it came from: each source, what it rests on, and whether the person moved it here. */
  sources: { id: string; name: string; signals: Signal[]; moved?: 'with' | 'alone' }[];
  /** Earlier names: the suggested one, and those before a rename. */
  aka: string[];
  /** The person made it. */
  custom: boolean;
}

export type Use = 'calendar' | 'account' | 'address' | 'money';

/** A bucket the person made themselves: "Friends". */
export interface MadeBucket {
  id: string;
  name: string;
  kind: BucketKind;
  about: string;
  at: string;
}

/** What the person put in a bucket by hand, and what they took out, by member key. */
export interface MemberEdits {
  added: Member[];
  removed: string[];
}

/** One member's key: its kind and its name. */
export const memberKey = (m: Pick<Member, 'kind' | 'label'>): string =>
  `${m.kind}:${m.label.trim().toLowerCase()}`;

/** Where the person put one source: with another source's bucket, or on its own. */
export interface Placement {
  with?: string;
  alone?: true;
  at: string;
}

const SUGGESTION = 'life-buckets';
const CHOICES = 'life-bucket-choices';
const PLACEMENTS = 'life-placements';
const MADE = 'life-made-buckets';
const EDITS = 'life-member-edits';

export async function madeBuckets(): Promise<MadeBucket[]> {
  return (await (await memory()).getSetting<MadeBucket[]>(MADE)) ?? [];
}

/** A new bucket of the person's own. Its id starts with "mine:", never a source's. */
export async function makeBucket(
  name: string,
  kind: BucketKind = 'other',
  about = '',
  now = new Date()
): Promise<MadeBucket> {
  const mem = await memory();
  const all = (await mem.getSetting<MadeBucket[]>(MADE)) ?? [];
  const slug =
    name
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 30) || 'bucket';
  let id = `mine:${slug}`;
  for (let n = 2; all.some((b) => b.id === id); n++) id = `mine:${slug}-${n}`;
  const made: MadeBucket = {
    id,
    name: name.trim().slice(0, 60),
    kind,
    about: about.trim().slice(0, 300),
    at: now.toISOString()
  };
  await mem.setSetting(MADE, [...all, made]);
  return made;
}

/** Deletes a bucket the person made, with what they put in it and their choices for it. */
export async function unmakeBucket(id: string): Promise<boolean> {
  const mem = await memory();
  const all = (await mem.getSetting<MadeBucket[]>(MADE)) ?? [];
  if (!all.some((b) => b.id === id)) return false;
  await mem.setSetting(
    MADE,
    all.filter((b) => b.id !== id)
  );
  const edits = (await mem.getSetting<Record<string, MemberEdits>>(EDITS)) ?? {};
  delete edits[id];
  await mem.setSetting(EDITS, edits);
  const chosen = (await mem.getSetting<Record<string, Choice>>(CHOICES)) ?? {};
  delete chosen[id];
  for (const c of Object.values(chosen)) if (c.under === id) delete c.under;
  await mem.setSetting(CHOICES, chosen);
  return true;
}

export async function memberEdits(): Promise<Record<string, MemberEdits>> {
  return (await (await memory()).getSetting<Record<string, MemberEdits>>(EDITS)) ?? {};
}

/**
 * Moves something from one bucket to another by hand (drag and drop): out of the one,
 * into the other, as one change. Undo is the same move back.
 */
export async function moveMember(from: string, into: string, member: Member): Promise<void> {
  const mem = await memory();
  const all = (await mem.getSetting<Record<string, MemberEdits>>(EDITS)) ?? {};
  const key = memberKey(member);
  const src = (all[from] ??= { added: [], removed: [] });
  const was = src.added.find((m) => memberKey(m) === key);
  src.added = src.added.filter((m) => memberKey(m) !== key);
  if (!src.removed.includes(key)) src.removed.push(key);
  const dst = (all[into] ??= { added: [], removed: [] });
  dst.removed = dst.removed.filter((k) => k !== key);
  dst.added = dst.added.filter((m) => memberKey(m) !== key);
  dst.added.push({
    ...(was ?? member),
    kind: member.kind,
    label: member.label.trim().slice(0, 120),
    weight: 0,
    by: 'you'
  });
  await mem.setSetting(EDITS, all);
}

/**
 * Puts something in a bucket by hand, or takes it out. Put in by hand, it leaves the buckets Uuli
 * had put it in; taken out, Uuli no longer puts it there.
 */
export async function editMember(id: string, member: Member, how: 'add' | 'remove'): Promise<void> {
  const mem = await memory();
  const all = (await mem.getSetting<Record<string, MemberEdits>>(EDITS)) ?? {};
  const e = (all[id] ??= { added: [], removed: [] });
  const key = memberKey(member);
  e.added = e.added.filter((m) => memberKey(m) !== key);
  e.removed = e.removed.filter((k) => k !== key);
  if (how === 'add')
    e.added.push({
      kind: member.kind,
      label: member.label.trim().slice(0, 120),
      weight: 0,
      by: 'you',
      ...(member.detail ? { detail: member.detail.slice(0, 120) } : {}),
      ...(member.id ? { id: member.id } : {})
    });
  else e.removed.push(key);
  await mem.setSetting(EDITS, all);
}

export async function saveSuggestion(s: Suggestion): Promise<void> {
  await (await memory()).setSetting(SUGGESTION, s);
}

export async function suggestion(): Promise<Suggestion | null> {
  return (await memory()).getSetting<Suggestion>(SUGGESTION);
}

export async function choices(): Promise<Record<string, Choice>> {
  return (await (await memory()).getSetting<Record<string, Choice>>(CHOICES)) ?? {};
}

/** Saves part of one bucket's choice; an empty string clears that part. */
export async function choose(
  id: string,
  change: { [K in Exclude<keyof Choice, 'at' | 'was'>]?: string },
  now = new Date()
): Promise<void> {
  const mem = await memory();
  const all = (await mem.getSetting<Record<string, Choice>>(CHOICES)) ?? {};
  const next: Choice = { ...all[id], at: now.toISOString() };
  // A rename keeps the name it had, so what was said under it still finds this bucket.
  if (change.name !== undefined && next.name && change.name.trim() !== next.name)
    next.was = [...(next.was ?? []).filter((n) => n !== next.name), next.name].slice(-10);
  for (const [k, v] of Object.entries(change) as [
    Exclude<keyof Choice, 'at' | 'was'>,
    string | undefined
  ][]) {
    if (v === undefined) continue;
    if (v === '') delete next[k];
    else (next as unknown as Record<string, string>)[k] = v.trim().slice(0, 300);
  }
  all[id] = next;
  await mem.setSetting(CHOICES, all);
}

export async function placements(): Promise<Record<string, Placement>> {
  return (await (await memory()).getSetting<Record<string, Placement>>(PLACEMENTS)) ?? {};
}

/** Puts one source with another source's bucket, on its own, or back where it was suggested. */
export async function place(
  source: string,
  to: { with: string } | { alone: true } | null,
  now = new Date()
): Promise<void> {
  const mem = await memory();
  const all = (await mem.getSetting<Record<string, Placement>>(PLACEMENTS)) ?? {};
  if (to === null) delete all[source];
  else all[source] = { ...to, at: now.toISOString() };
  await mem.setSetting(PLACEMENTS, all);
}

/**
 * The suggestion with the person's moves laid over it, in the order they made them: a source
 * moved with another leaves its bucket for the one holding that source; a source put on its own
 * becomes its own bucket. A bucket left with no source is gone; its own choices stay, for if a
 * source comes back. Pure, so a test can read it.
 */
export function arrange(
  s: Pick<Suggestion, 'buckets' | 'found'>,
  moves: Record<string, Placement>,
  /** The buckets the person made: they stay with no source, and a source may move into one. */
  made: readonly MadeBucket[] = []
): (Suggested & { moved: Record<string, 'with' | 'alone'> })[] {
  const cands = new Map(s.found.candidates.map((c) => [c.id, c]));
  const mine = new Set(made.map((b) => b.id));
  const out = [
    ...s.buckets.map((b) => ({
      ...b,
      from: [...b.from],
      moved: {} as Record<string, 'with' | 'alone'>
    })),
    ...made.map((b) => ({
      ...b,
      from: [] as string[],
      moved: {} as Record<string, 'with' | 'alone'>
    }))
  ];
  const holding = (id: string) =>
    mine.has(id) ? out.find((b) => b.id === id) : out.find((b) => b.from.includes(id));
  const lift = (id: string) => {
    for (const b of out) b.from = b.from.filter((x) => x !== id);
  };
  const fresh = (id: string) => {
    const c = cands.get(id)!;
    const b = {
      id,
      name: c.name,
      kind: (c.home ? 'home' : c.own ? 'business' : 'other') as BucketKind,
      about: 'You made this a bucket of its own.',
      from: [] as string[],
      moved: {} as Record<string, 'with' | 'alone'>
    };
    out.push(b);
    return b;
  };
  for (const [id, p] of Object.entries(moves).sort((a, b) => a[1].at.localeCompare(b[1].at))) {
    if (!cands.has(id)) continue;
    if (p.alone) {
      lift(id);
      const b = out.find((x) => x.id === id) ?? fresh(id);
      b.from = [id, ...b.from.filter((x) => x !== id)];
      b.moved[id] = 'alone';
    } else if (p.with && p.with !== id && (cands.has(p.with) || mine.has(p.with))) {
      lift(id);
      const b = holding(p.with) ?? fresh(p.with);
      if (!mine.has(p.with) && !b.from.includes(p.with)) b.from.unshift(p.with);
      b.from.push(id);
      b.moved[id] = 'with';
    }
  }
  return out.filter((b) => b.from.length || mine.has(b.id));
}

/** Every member of the candidates a bucket joins, and of the projects within them. */
function membersOf(
  s: Pick<Suggested, 'from'>,
  cands: Map<string, Candidate>,
  taken: Set<string>
): Member[] {
  const ids = new Set(s.from);
  for (const c of cands.values())
    if (c.within && ids.has(c.within) && !taken.has(c.id)) ids.add(c.id);
  // One entry per name: a repo, its project folder and the thing named for it are
  // one name to a person ("uuli · uuli · uuli" was three). The project or repo stands for them,
  // keeping the thing's node id so the map can still find it.
  const CODE = new Set(['repo', 'project', 'thing']);
  const RANK: Record<string, number> = { project: 0, repo: 1, thing: 2 };
  const out = new Map<string, Member>();
  for (const id of ids)
    for (const m of cands.get(id)?.members ?? []) {
      const key = `${CODE.has(m.kind) ? 'code' : m.kind}:${m.label.toLowerCase()}`;
      const same = out.get(key);
      if (!same) {
        out.set(key, { ...m, from: id });
        continue;
      }
      same.weight += m.weight;
      if ((RANK[m.kind] ?? 9) < (RANK[same.kind] ?? 9)) {
        same.kind = m.kind;
        same.label = m.label;
      }
      same.id ??= m.id;
    }
  return [...out.values()].sort((a, b) => b.weight - a.weight);
}

/** The buckets now: kept first, then suggested, then those marked not a bucket. */
export async function lifeBuckets(): Promise<LifeBucket[]> {
  const s = (await suggestion()) ?? {
    at: '',
    by: 'uuli' as const,
    buckets: [],
    found: { candidates: [], places: [], unplaced: [] }
  };
  const chosen = await choices();
  const made = await madeBuckets();
  const mine = new Set(made.map((b) => b.id));
  const edits = await memberEdits();
  // Put in a bucket by hand: the buckets that hold it by hand, and only those.
  const byHand = new Map<string, Set<string>>();
  for (const [id, e] of Object.entries(edits))
    for (const m of e.added)
      byHand.set(memberKey(m), new Set([...(byHand.get(memberKey(m)) ?? []), id]));
  const arranged = arrange(s, await placements(), made);
  const cands = new Map(s.found.candidates.map((c) => [c.id, c]));
  const places = new Map(s.found.places.map((p) => [p.id, p]));
  const taken = new Set(arranged.flatMap((b) => b.from));
  const order = { kept: 0, suggested: 1, dropped: 2 } as const;
  const built = arranged.map((b): LifeBucket => {
    const c = chosen[b.id] ?? ({ at: '' } as Choice);
    const e = edits[b.id];
    const removed = new Set(e?.removed ?? []);
    // What the person put here by hand first, then what Uuli found, less what they took out and
    // what they put in another bucket by hand.
    const members = [
      ...(e?.added ?? []).map((m) => ({ ...m, weight: Math.max(m.weight, 1e6) })),
      ...membersOf(b, cands, taken).filter((m) => {
        const k = memberKey(m);
        return !removed.has(k) && !byHand.has(k);
      })
    ];
    const signals = b.from.flatMap((id) => cands.get(id)?.signals ?? []);
    const calendar = members.find((m) => m.kind === 'calendar');
    const profile = members.find((m) => m.kind === 'profile' && m.detail);
    const place: PlaceFact | undefined = b.place ? places.get(b.place) : undefined;
    const set: Use[] = [];
    if (c.calendar) set.push('calendar');
    if (c.account) set.push('account');
    if (c.address) set.push('address');
    if (c.money) set.push('money');
    const name = c.name || b.name;
    const aka = [...new Set([...(c.was ?? []), b.name])].filter((n) => n !== name);
    return {
      id: b.id,
      name,
      kind: (BUCKET_KINDS as readonly string[]).includes(c.kind ?? '')
        ? (c.kind as BucketKind)
        : b.kind,
      about: c.about ?? b.about,
      status: mine.has(b.id) ? 'kept' : (c.status ?? 'suggested'),
      custom: mine.has(b.id),
      signals,
      members,
      uses: {
        ...((c.calendar ?? calendar?.label) ? { calendar: c.calendar ?? calendar!.label } : {}),
        ...((c.account ?? calendar?.detail ?? profile?.detail)
          ? { account: c.account ?? calendar?.detail ?? profile!.detail }
          : {}),
        ...(c.address
          ? { address: { label: 'Yours', line: c.address } }
          : place
            ? { address: { label: place.label, line: place.line } }
            : {}),
        ...((c.money ?? b.money) ? { money: c.money ?? b.money } : {})
      },
      set,
      inherited: [],
      sources: b.from.map((id) => ({
        id,
        name: cands.get(id)?.name ?? id,
        signals: cands.get(id)?.signals ?? [],
        ...(b.moved[id] ? { moved: b.moved[id] } : {})
      })),
      aka
    };
  });
  // Inside another: the bucket holding the source it was put under, never itself or its own child.
  const byId = new Map(built.map((b) => [b.id, b]));
  const holder = (source: string) => built.find((b) => b.sources.some((x) => x.id === source));
  for (const b of built) {
    const under = chosen[b.id]?.under;
    const p = under
      ? byId.get(under) && mine.has(under)
        ? byId.get(under)
        : holder(under)
      : undefined;
    if (!p || p.id === b.id) continue;
    let up: LifeBucket | undefined = p;
    let loop = false;
    for (let i = 0; up && i < 10; i++) {
      if (up.parent === b.id) loop = true;
      up = up.parent ? byId.get(up.parent) : undefined;
    }
    if (!loop) b.parent = p.id;
  }
  // What a bucket inside another has none of, it uses from the one it sits in.
  const uses = (b: LifeBucket, depth = 0): LifeBucket['uses'] => {
    const p = b.parent ? byId.get(b.parent) : undefined;
    return p && depth < 10 ? { ...uses(p, depth + 1), ...b.uses } : b.uses;
  };
  for (const b of built) {
    if (!b.parent) continue;
    const all = uses(b);
    b.inherited = (['calendar', 'account', 'address', 'money'] as Use[]).filter(
      (u) => b.uses[u] === undefined && all[u] !== undefined
    );
    b.uses = all;
  }
  return built.sort((a, b) => order[a.status] - order[b.status]);
}

/** A bucket by the name the person or the AI says ("New Altitude", "home"). */
export async function bucketNamed(name: string): Promise<LifeBucket | null> {
  const n = name.trim().toLowerCase();
  const all = (await lifeBuckets()).filter((b) => b.status !== 'dropped');
  return (
    all.find((b) => b.name.toLowerCase() === n) ??
    all.find((b) => b.aka.some((x) => x.toLowerCase() === n)) ??
    all.find((b) => b.name.toLowerCase().startsWith(n) || n.startsWith(b.name.toLowerCase())) ??
    null
  );
}

/**
 * A bucket's address as a line of its own, so a rule that keeps addresses out holds back only it,
 * never the bucket.
 */
export function addressLine(b: LifeBucket): string | null {
  return b.uses.address
    ? `${b.name} uses this address (${b.uses.address.label}): ${b.uses.address.line}.`
    : null;
}

/** Where they are, as one line for a prompt. */
export function whereLine(w: WhereNow): string {
  const here = `${w.city} time (${w.zone})${w.countryName ? `, ${w.countryName}` : ''}`;
  if (!w.away)
    return `Where they are now: ${here}, at home${w.money ? `; money there is ${w.money}` : ''}.`;
  const home = w.homeCountry
    ? ` Home is ${countryName(w.homeCountry)}${w.homeMoney ? ` (${w.homeMoney})` : ''}.`
    : '';
  return `Where they are now: away from home, on ${here}${w.money ? `; money there is ${w.money}` : ''}.${home} For a price, a payment or a meeting with someone there, use the local money and time unless they say otherwise.`;
}

/** One bucket as one line for a prompt: what it is, what it holds and what it uses. */
export function bucketLine(
  b: LifeBucket,
  say: (m: Member) => string | null = (m) => m.label,
  parentName?: string
): string {
  const holds = b.members
    .filter((m) => m.kind !== 'place' && m.kind !== 'calendar' && m.kind !== 'profile')
    .map(say)
    .filter((x): x is string => !!x)
    .slice(0, 10);
  const uses = [
    b.uses.calendar
      ? `calendar: ${b.uses.calendar}${b.uses.account && b.uses.account !== b.uses.calendar ? ` (${b.uses.account})` : ''}`
      : b.uses.account
        ? `account: ${b.uses.account}`
        : 'calendar: not known yet',
    b.uses.money ? `money: ${b.uses.money}` : null
  ].filter(Boolean);
  const inside = parentName ? `, part of ${parentName}` : '';
  const was = b.aka.length ? ` Also called ${b.aka.join(', ')}.` : '';
  return `${b.name} (${b.kind}${inside}${b.status === 'kept' ? ', they confirmed it' : ''}): ${b.about}${was}${holds.length ? ` Holds: ${holds.join(', ')}.` : ''} Uses ${uses.join('; ')}.`;
}
