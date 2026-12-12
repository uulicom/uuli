// What Memory shows: the things Uuli knows by name, gathered under the parts of a
// person's life. Pure functions over what `/api/graph` and `/api/buckets` answer, so the screen
// only draws. Nothing here is shown unless it reads as a name a person would use. A node a
// covering rule names is drawn as "Private item" until it is clicked: its detail, opened by id,
// shows the real words (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
import type { MemoryNode, SourceKind } from '@uuli/contract';
import type { Bucket, Member } from '#lib/buckets/types.ts';
import { PRIVATE_ITEM } from '#lib/keepers/types.ts';
import type { MemoryGraph } from '#lib/memory-map/types.ts';

/** A member of a bucket as `/api/buckets` gives it, with the graph node it names when it has one. */
export type KnownMember = Member & { id?: string };

/** A topic or a project, by the name a person would call it. `id` opens how Uuli knows it. */
export interface Thing {
  id?: string;
  name: string;
  kind: 'topic' | 'thing';
  weight: number;
  /** Seen this many times under this name (a weekly meeting), when more than once. */
  times?: number;
  /** A file's folder now, as "Documents/Mum": the one place every reader gives for it. */
  where?: string;
  /** A covering rule names it: `name` is "Private item", and opening it by `id` shows it. */
  covered?: true;
  /** What Uuli worked out rests only on open asks and promises: Memory lists it under Still open. */
  open?: true;
}
export interface Person {
  name: string;
  role?: string;
}
/** One part of a life (a life bucket) and what Uuli knows in it. */
export interface Part {
  id: string;
  name: string;
  kind: string;
  about: string;
  suggested: boolean;
  topics: Thing[];
  things: Thing[];
  people: Person[];
  /** The parts that sit inside this one. */
  inside: Part[];
}
export interface Known {
  parts: Part[];
  /** Named things that belong to no part of their life yet. */
  loose: { topics: Thing[]; things: Thing[] };
  counts: { parts: number; topics: number; things: number; people: number };
}

/**
 * Words that are not a name on their own. The server leaves these out already; the screen holds
 * its own short list so a stray one never shows.
 */
const PLAIN = new Set(
  `lol back full head want today time thing things stuff good great nice new old way day week
  year make made need like just really also here there this that what when where which who why how
  yes no ok okay yeah hey hi thanks thank please more most some any all one two first last next
  right left top bottom home page file files note notes test final copy draft misc other`.split(
    /\s+/
  )
);

const words = (label: string) => label.trim().split(/\s+/).filter(Boolean);

/** A topic's name is a shelf label: a few words, never a list of keywords. */
export function topicName(label: string): boolean {
  const w = words(label);
  return w.length > 0 && w.length <= 4 && !/,\s/.test(label) && /\p{L}/u.test(label);
}

/** A thing's name is a name: not one plain word, not a list. */
export function thingName(label: string): boolean {
  const w = words(label);
  if (!w.length || w.length > 5 || /,\s/.test(label) || !/\p{L}/u.test(label)) return false;
  return !(w.length === 1 && (label.trim().length < 2 || PLAIN.has(w[0].toLowerCase())));
}

/** Whether a node may be shown at all, on the lists or the map. */
export function presentable(n: MemoryNode): boolean {
  if (n.hidden) return false;
  // A correction shows as the user's words, a sentence, whatever it corrected.
  if (n.corrected) return n.label.trim() !== '';
  if (n.type === 'topic') return topicName(n.label);
  if (n.type === 'entity') return thingName(n.label);
  return n.label.trim() !== '';
}

/** A node's name as a list draws it: its label, or "Private item" when a rule covers it. */
export const nameOf = (
  n: Pick<MemoryNode, 'label' | 'covered'>
): Pick<Thing, 'name' | 'covered'> =>
  n.covered ? { name: PRIVATE_ITEM, covered: true } : { name: n.label.trim() };

/** The graph the map draws: only what may be shown, and the links between those. */
export function shownGraph(graph: MemoryGraph): MemoryGraph {
  const nodes = graph.nodes
    .filter(presentable)
    .map((n) => (n.covered ? { ...n, label: PRIVATE_ITEM } : n));
  const kept = new Set(nodes.map((n) => n.id));
  return { ...graph, nodes, edges: graph.edges.filter((e) => kept.has(e.from) && kept.has(e.to)) };
}

const key = (label: string) => label.trim().toLowerCase();

/** "3 topics", "1 project". */
export const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** "a, b and c". */
export const list = (names: string[]) =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** Everything Memory shows, from the graph and the life buckets. */
export function know(graph: MemoryGraph, buckets: Bucket[]): Known {
  const nodes = graph.nodes.filter(presentable);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const byName = new Map<string, MemoryNode>();
  for (const n of nodes) {
    if ((n.type !== 'topic' && n.type !== 'entity') || n.corrected) continue;
    const k = `${n.type}:${key(n.label)}`;
    const had = byName.get(k);
    if (!had || n.weight > had.weight) byName.set(k, n);
  }
  const placed = new Set<string>();
  const placedNames = new Set<string>();

  const thing = (m: KnownMember, kind: Thing['kind']): Thing => {
    const type = kind === 'topic' ? 'topic' : 'entity';
    const node = (m.id ? byId.get(m.id) : undefined) ?? byName.get(`${type}:${key(m.label)}`);
    if (node) placed.add(node.id);
    placedNames.add(key(m.label));
    return {
      id: node?.id,
      ...(node?.covered ? nameOf(node) : { name: m.label }),
      kind,
      weight: m.weight
    };
  };
  // Once by name; covered things all read "Private item", so each is once by its id.
  const onceKey = (t: Thing) => (t.covered ? `#${t.id}` : key(t.name));
  const once = (all: Thing[]) =>
    all
      .filter((t, i) => all.findIndex((x) => onceKey(x) === onceKey(t)) === i)
      .sort((a, b) => b.weight - a.weight);

  const live = buckets.filter((b) => b.status !== 'dropped');
  const part = (b: Bucket): Part => {
    const members = b.members as KnownMember[];
    return {
      id: b.id,
      name: b.name,
      kind: b.kind,
      about: b.about,
      suggested: b.status === 'suggested',
      topics: once(
        members
          .filter((m) => m.kind === 'topic' && topicName(m.label))
          .map((m) => thing(m, 'topic'))
      ),
      things: once(
        members
          .filter((m) => ['project', 'repo', 'thing'].includes(m.kind) && thingName(m.label))
          .map((m) => thing(m, 'thing'))
      ),
      people: members
        .filter((m) => m.kind === 'person' && m.label.trim())
        .map((m) => ({ name: m.label, role: m.detail })),
      inside: []
    };
  };
  const made = new Map(live.map((b) => [b.id, part(b)]));
  // A part inside another is drawn in that one's card: one level, under its outermost part.
  const top = (b: Bucket): string => {
    let at = b;
    for (let hop = 0; hop < 8 && at.parent && made.has(at.parent); hop++)
      at = live.find((x) => x.id === at.parent) ?? at;
    return at.id;
  };
  const parts: Part[] = [];
  for (const b of live) {
    const mine = made.get(b.id) as Part;
    const up = top(b);
    if (up === b.id) parts.push(mine);
    else (made.get(up) as Part).inside.push(mine);
  }

  const free = (n: MemoryNode) => !placed.has(n.id) && !placedNames.has(key(n.label));
  const loose = (type: 'topic' | 'entity', kind: Thing['kind']) =>
    once(
      [...byName.values()]
        .filter((n) => n.type === type && free(n))
        .map((n) => ({ id: n.id, ...nameOf(n), kind, weight: n.weight }))
    );
  const looseTopics = loose('topic', 'topic');
  const looseThings = loose('entity', 'thing');

  const every = [...made.values()];
  const sum = (f: (p: Part) => number) => every.reduce((s, p) => s + f(p), 0);
  return {
    parts,
    loose: { topics: looseTopics, things: looseThings },
    counts: {
      parts: every.length,
      topics: sum((p) => p.topics.length) + looseTopics.length,
      things: sum((p) => p.things.length) + looseThings.length,
      people: new Set(every.flatMap((p) => p.people.map((x) => key(x.name)))).size
    }
  };
}

/** What Uuli has seen on this computer from one source: people, events, sites, files. */
export interface SeenFrom {
  source: SourceKind | null;
  things: Thing[];
}

/** An item's name is worth listing: it has a letter and reads as a name, not a sentence. */
const seenName = (label: string) => /\p{L}/u.test(label) && words(label).length <= 8;

/**
 * Everything Uuli has seen, one entry a name, by where it saw it: the source with most first, the
 * strongest first inside it. `/api/graph` has already made a repeat one entry with `times`.
 */
export function seenOn(graph: MemoryGraph | null): SeenFrom[] {
  const by = new Map<SourceKind | null, Thing[]>();
  for (const n of graph?.nodes ?? []) {
    // A folder, a file type or a month of files is a count, never a thing seen: among the files,
    // "Downloads" read as the heading of the file after it.
    if (n.type !== 'item' || n.summary || !presentable(n) || !seenName(n.label)) continue;
    const src = n.source ?? null;
    const t: Thing = { id: n.id, ...nameOf(n), kind: 'thing', weight: n.weight };
    if (n.times && n.times > 1) t.times = n.times;
    if (n.where) t.where = n.where;
    by.set(src, [...(by.get(src) ?? []), t]);
  }
  return [...by]
    .map(([source, things]) => ({
      source,
      things: things.sort((a, b) => b.weight - a.weight || (b.times ?? 1) - (a.times ?? 1))
    }))
    .sort((a, b) => b.things.length - a.things.length);
}

/** What Uuli worked out about the person, strongest first. A claim the user corrected is not. */
export function concluded(graph: MemoryGraph | null): Thing[] {
  return (graph?.nodes ?? [])
    .filter((n) => n.type === 'observation' && !n.corrected && presentable(n))
    .sort((a, b) => b.weight - a.weight)
    .map((n) => ({
      id: n.id,
      ...nameOf(n),
      kind: 'thing' as const,
      weight: n.weight,
      ...(n.open ? { open: true as const } : {})
    }));
}

/**
 * What the user told Uuli in place of a claim it had wrong: each correction once, in plain words
 * (`/api/graph` says them to the user), strongest first. One whose words are all rows of What you
 * told Uuli already (`listed`, by claim id) is not said twice (eval 12: "says 9, shows 5, 4 twice").
 */
export function toldUuli(
  graph: MemoryGraph | null,
  listed: ReadonlySet<string> = new Set()
): Thing[] {
  return (graph?.nodes ?? [])
    .filter((n) => n.corrected && presentable(n))
    .filter((n) => !n.toldBy?.length || !n.toldBy.every((c) => listed.has(c)))
    .sort((a, b) => b.weight - a.weight)
    .map((n) => ({ id: n.id, ...nameOf(n), kind: 'thing' as const, weight: n.weight }));
}

const MONTHS =
  'January February March April May June July August September October November December'.split(
    ' '
  );
const monthWord = (ym: string, year = false) => {
  const [y, m] = ym.split('-').map(Number);
  const name = MONTHS[(m || 1) - 1] ?? '';
  return year ? `${name} ${y}` : name;
};

/** A topic's months as the screen draws them: the last twelve with a count, oldest first. */
export function monthBars(months: unknown): { ym: string; n: number; label: string }[] {
  let read: unknown = months;
  if (typeof months === 'string') {
    try {
      read = JSON.parse(months);
    } catch {
      return [];
    }
  }
  if (!read || typeof read !== 'object') return [];
  const seen = Object.entries(read as Record<string, unknown>)
    .filter(([ym, n]) => /^\d{4}-\d{2}$/.test(ym) && typeof n === 'number' && n > 0)
    .sort((a, b) => a[0].localeCompare(b[0])) as [string, number][];
  if (!seen.length) return [];
  // Every month from the first seen to the last, so a quiet month shows as a gap.
  const out: { ym: string; n: number; label: string }[] = [];
  const have = new Map(seen);
  let [y, m] = seen[0][0].split('-').map(Number);
  const end = seen[seen.length - 1][0];
  for (let i = 0; i < 240; i++) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    out.push({ ym, n: have.get(ym) ?? 0, label: monthWord(ym, true) });
    if (ym === end) break;
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return out.slice(-12);
}

/** "Since March 2026, most in October." from a topic's first day and its months. */
export function whenLine(first: unknown, months: unknown): string {
  const bars = monthBars(months);
  const start = typeof first === 'string' && /^\d{4}-\d{2}/.test(first) ? first.slice(0, 7) : null;
  const from = start ?? bars[0]?.ym;
  if (!from) return '';
  const peak = bars.reduce<(typeof bars)[number] | null>((p, b) => (!p || b.n > p.n ? b : p), null);
  const since = `Since ${monthWord(from, true)}`;
  return peak && bars.length > 2 && peak.ym !== from
    ? `${since}, most in ${monthWord(peak.ym)}.`
    : `${since}.`;
}

/** "37 times, from Nov 2 to Dec 16." for an item seen more than once under its name. */
export function timesLine(times: unknown, first?: unknown, last?: unknown): string {
  if (typeof times !== 'number' || times < 2) return '';
  const day = (v: unknown) => {
    const d = typeof v === 'string' ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime())
      ? `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`
      : '';
  };
  const [a, b] = [day(first), day(last)];
  return a && b && a !== b ? `${times} times, from ${a} to ${b}.` : `${times} times.`;
}
