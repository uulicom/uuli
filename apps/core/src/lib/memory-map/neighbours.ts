import {
  BUCKETS,
  isDay,
  REPO_FACTS,
  shortDayWords,
  type MemoryNode,
  type SourceKind
} from '@uuli/contract';
import { sourceLabel } from '#lib/reveal/sources.ts';
import type { Words } from '#lib/platform.ts';
import type { Scene } from './layout.ts';
import { KIND_BUCKET, KIND_ENTITY, type DetailNode, type Neighbourhood } from './types.ts';

/** What a focus lights: the nodes and the drawn links around one node. */
export interface Lit {
  nodes: Uint8Array;
  links: Uint8Array;
}

/**
 * The neighbourhood the map lights. One step for most things; for an item or
 * an observation, one step further through its entities, because "the same
 * thing, seen somewhere else" is what a person wants to see from there.
 */
export function litAround(scene: Scene, at: number, detail: Neighbourhood | null): Lit {
  const nodes = new Uint8Array(scene.nodes.length);
  const links = new Uint8Array(scene.links.length);
  nodes[at] = 1;
  if (scene.kind[at] === KIND_BUCKET) {
    // A bucket lights everything in it, and every bridge that leaves it.
    for (let i = 0; i < scene.nodes.length; i++) {
      if (scene.region[i] !== scene.region[at]) continue;
      nodes[i] = 1;
      for (const l of scene.linksOf[i]) {
        links[l] = 1;
        nodes[scene.links[l].entity] = 1;
        // Where a bridge out of this bucket lands is lit too, so no lit line ends in the dark.
        if (scene.kind[i] === KIND_ENTITY) nodes[scene.links[l].item] = 1;
      }
    }
    return { nodes, links };
  }
  for (const other of scene.adj[at]) nodes[other] = 1;
  for (const l of scene.linksOf[at]) links[l] = 1;
  if (scene.kind[at] !== KIND_ENTITY) {
    for (const other of scene.adj[at]) {
      if (scene.kind[other] !== KIND_ENTITY) continue;
      for (const l of scene.linksOf[other]) {
        links[l] = 1;
        nodes[scene.links[l].item] = 1;
      }
    }
  }
  // The endpoint may know of a neighbour the capped whole-graph call left an edge out for.
  const id = scene.nodes[at].id;
  for (const edge of detail?.edges ?? []) {
    const other = edge.from === id ? edge.to : edge.to === id ? edge.from : null;
    const i = other === null ? undefined : scene.index.get(other);
    if (i !== undefined) nodes[i] = 1;
  }
  return { nodes, links };
}

/** One connection in the detail panel. */
export interface Row {
  id: string;
  label: string;
  /** A few words under the label: where it is from, or what it is. */
  sub: string;
  type: MemoryNode['type'];
  source?: SourceKind;
  /** Reached through this entity, when it is a second step. */
  via?: string;
  /** The name of the bucket it sits in. */
  where: string;
}

const BUCKET_NAMES: Record<string, string> = Object.fromEntries(
  BUCKETS.map((b) => [b.slug, b.name])
);

export function bucketName(scene: Scene | null, slug: string | undefined): string {
  if (!slug) return '';
  return scene?.regions.find((r) => r.slug === slug)?.name ?? BUCKET_NAMES[slug] ?? slug;
}

const TYPE_ORDER = { bucket: 0, entity: 1, topic: 2, observation: 3, item: 4 } as const;

/**
 * The connections of one node as rows a person can click, nearest first. Read
 * from the endpoint's answer when it has arrived (it can name things the map
 * was not sent), and from the map itself until then.
 */
export function rowsFor(
  scene: Scene,
  id: string,
  detail: Neighbourhood | null,
  words?: Words
): Row[] {
  const known = new Map<string, MemoryNode | DetailNode>();
  for (const n of scene.nodes) known.set(n.id, n);
  for (const n of detail?.nodes ?? []) if (!n.hidden) known.set(n.id, n);
  const next = new Map<string, Set<string>>();
  const join = (a: string, b: string) => {
    if (!next.has(a)) next.set(a, new Set());
    (next.get(a) as Set<string>).add(b);
  };
  const at = scene.index.get(id);
  if (at !== undefined) for (const o of scene.adj[at]) join(id, scene.nodes[o].id);
  for (const e of detail?.edges ?? []) {
    join(e.from, e.to);
    join(e.to, e.from);
  }
  // The map's own edges give the second step even before the endpoint answers.
  for (const first of next.get(id) ?? []) {
    const i = scene.index.get(first);
    if (i === undefined || scene.kind[i] !== KIND_ENTITY) continue;
    for (const o of scene.adj[i]) join(first, scene.nodes[o].id);
  }

  const self = known.get(id);
  const rows: Row[] = [];
  const taken = new Set([id]);
  const push = (other: string, via?: string) => {
    const n = known.get(other);
    if (!n || taken.has(other)) return;
    taken.add(other);
    const where = bucketName(scene, n.bucket);
    let sub = where;
    if (n.type === 'bucket') sub = 'Area';
    else if (n.type === 'entity') sub = `Seen across sources · ${where}`;
    else if (n.type === 'topic') sub = `A topic you return to · ${where}`;
    else if (n.type === 'observation') sub = `What Uuli concluded · ${where}`;
    else if (n.source) sub = `${sourceLabel(n.source, words)} · ${where}`;
    rows.push({ id: other, label: n.label, sub, type: n.type, source: n.source, via, where });
  };
  const direct = [...(next.get(id) ?? [])]
    .map((o) => known.get(o))
    .filter((n): n is MemoryNode => n !== undefined)
    .sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || b.weight - a.weight);
  for (const n of direct) push(n.id);
  if (self && self.type !== 'entity' && self.type !== 'bucket') {
    for (const n of direct) {
      if (n.type !== 'entity') continue;
      const through = [...(next.get(n.id) ?? [])]
        .map((o) => known.get(o))
        .filter((m): m is MemoryNode => m !== undefined && m.type !== 'bucket')
        .sort((a, b) => b.weight - a.weight);
      for (const m of through) push(m.id, n.label);
    }
  }
  return rows;
}

/** The distinct sources an entity was seen by, most used first. */
export function sourcesOf(rows: Row[]): SourceKind[] {
  const seen: SourceKind[] = [];
  for (const row of rows) {
    if (row.type === 'item' && row.source && !row.via && !seen.includes(row.source)) {
      seen.push(row.source);
    }
  }
  return seen;
}

/** The buckets an entity's own sightings sit in: what it ties together. */
export function bucketsOf(rows: Row[]): string[] {
  const seen: string[] = [];
  for (const row of rows) {
    if (row.type === 'item' && !row.via && row.where && !seen.includes(row.where)) {
      seen.push(row.where);
    }
  }
  return seen;
}

/** `REPO_FACTS` as plain strings, so any node's key can be looked up in it. */
const FACT_ORDER: readonly string[] = REPO_FACTS;

/** A node's facts in reading order: `REPO_FACTS`' keys, then the rest in the order they came. */
export function orderedFacts<T>(facts: Record<string, T>): [string, T][] {
  const rank = (key: string) => {
    const i = FACT_ORDER.indexOf(key);
    return i < 0 ? FACT_ORDER.length : i;
  };
  // Sort keeps equal ranks in the order they came, so the keys REPO_FACTS does not name stay put.
  return Object.entries(facts).sort(([a], [b]) => rank(a) - rank(b));
}

/**
 * Labels a key alone would get wrong: a repo's top folders count a file at its root as its own
 * place, so "CONTRIBUTING.md" can lead them.
 */
const FACT_NAMES: Record<string, string> = { topFolders: 'Most changed in' };

/** "visits30d" as a person would write it: "Visits 30d". */
export function factName(key: string): string {
  if (FACT_NAMES[key]) return FACT_NAMES[key];
  const words = key
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .toLowerCase()
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function factValue(value: unknown): string {
  // The endpoint may one day send a list (a topic's keywords): read it as a person would write it.
  if (Array.isArray(value)) return value.map((v) => String(v)).join(', ');
  if (typeof value === 'object' && value !== null) return '';
  if (typeof value === 'number') return value.toLocaleString();
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return sayDate(value);
  return value === null || value === undefined ? '' : String(value);
}

/**
 * A day memory keeps as "2026-09-01", as a person reads it: "Sep 1, 2026". Any other text, an
 * impossible date included, is returned as it is. The day is read as the date it names, never as
 * UTC midnight.
 */
export function sayDate(text: string): string {
  return isDay(text) ? shortDayWords(text) : text;
}
