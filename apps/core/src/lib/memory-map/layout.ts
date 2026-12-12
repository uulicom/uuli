import { BUCKETS, type MemoryNode } from '@uuli/contract';
import {
  KIND_BUCKET,
  KIND_ENTITY,
  KIND_ITEM,
  KIND_OBSERVATION,
  KIND_TOPIC,
  type MemoryGraph
} from './types.ts';

/**
 * Where everything sits. A designed layout, not a simulation: the same memory
 * always draws the same map, so a person learns where their things are.
 *
 *   - Each bucket is a disc of fine points, sized by how much is in it. Its
 *     items wind out from the middle like a sunflower, the most used first, so
 *     the heart of a bucket is what the person does most.
 *   - The buckets stand in a ring around an open middle. Buckets that share
 *     the most links stand next to each other.
 *   - The entities (things two sources agree on) live in the middle, each
 *     pulled toward the buckets it ties together: one that joins opposite
 *     sides of a life sits at the centre of the map.
 *   - Topics (many pages and searches about one thing) stand just inside the
 *     ring, at the door of their bucket, leaning toward the entities they
 *     share words with.
 *   - Observations are marks on the rim of their bucket.
 *
 * Everything is computed once, in world units that are about a pixel at the
 * zoom that fits a 64rem-wide section. Nothing here touches the DOM.
 */

export interface Region {
  slug: string;
  name: string;
  /** The bucket's own node, or -1 when the graph did not send one. */
  node: number;
  x: number;
  y: number;
  radius: number;
  /** 0 to 1 around the ring: where the bucket's colour falls on the sweep of the four bands. */
  hue: number;
  /** How many things are in it over the whole memory (`perBucket`); `members` is only what was drawn. */
  count: number;
  /** Everything in it, strongest first. The keyboard walks this list. */
  members: number[];
  /** The name sits under the disc in the lower half of the map, over it in the upper half. */
  labelBelow: boolean;
}

export interface Link {
  entity: number;
  item: number;
  /** The middle of the curve, pulled toward the bucket's gate so links travel as a bundle. */
  cx: number;
  cy: number;
  region: number;
}

export interface Scene {
  nodes: MemoryNode[];
  index: Map<string, number>;
  x: Float32Array;
  y: Float32Array;
  /** Half the size the node's light is drawn at, in pixels at zoom 1. */
  r: Float32Array;
  kind: Uint8Array;
  region: Int16Array;
  /** 0 to 1 within its own kind: how strongly it shows up. */
  strength: Float32Array;
  /** Who gets a label first. */
  rank: Float32Array;
  /** For an entity: how many buckets it reaches into. Two or more is a bridge between them. */
  span: Uint8Array;
  /** Where the node opens from, and when, for the entrance. */
  ox: Float32Array;
  oy: Float32Array;
  delay: Float32Array;
  regions: Region[];
  links: Link[];
  /** Every node a node touches, by any edge. */
  adj: number[][];
  /** The drawn links that touch a node. */
  linksOf: number[][];
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  /** How long the entrance runs, in milliseconds. */
  introMs: number;
}

const TAU = Math.PI * 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** The spacing of the sunflower: neighbours end up about 1.8 of these apart. */
const SEED_GAP = 5;
const REGION_GAP = 26;
const ENTITY_CELL = 36;

/** A small seeded generator, so the layout never depends on `Math.random`. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function kindOf(node: MemoryNode): number {
  if (node.type === 'entity') return KIND_ENTITY;
  if (node.type === 'bucket') return KIND_BUCKET;
  if (node.type === 'observation') return KIND_OBSERVATION;
  if (node.type === 'topic') return KIND_TOPIC;
  return KIND_ITEM;
}

/** The order around the ring that keeps buckets with shared links close together. */
function ringOrder(count: number, shared: number[][]): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  if (count < 4) return order;
  const cost = () => {
    let sum = 0;
    for (let a = 0; a < count; a++) {
      for (let b = a + 1; b < count; b++) {
        const w = shared[order[a]][order[b]];
        if (!w) continue;
        const d = Math.abs(a - b);
        sum += w * Math.min(d, count - d);
      }
    }
    return sum;
  };
  // Twelve buckets: trying every swap until none helps takes a few hundred steps.
  let best = cost();
  for (let pass = 0; pass < 8; pass++) {
    let improved = false;
    for (let a = 0; a < count; a++) {
      for (let b = a + 1; b < count; b++) {
        [order[a], order[b]] = [order[b], order[a]];
        const c = cost();
        if (c < best) {
          best = c;
          improved = true;
        } else [order[a], order[b]] = [order[b], order[a]];
      }
    }
    if (!improved) break;
  }
  return order;
}

/** Lengths along an ellipse, so discs can be spaced by distance and not by angle. */
function ellipseWalk(a: number, b: number) {
  const steps = 720;
  const cumulative = new Float32Array(steps + 1);
  let px = a;
  let py = 0;
  for (let i = 1; i <= steps; i++) {
    const t = (i / steps) * TAU;
    const x = Math.cos(t) * a;
    const y = Math.sin(t) * b;
    cumulative[i] = cumulative[i - 1] + Math.hypot(x - px, y - py);
    px = x;
    py = y;
  }
  const total = cumulative[steps];
  return {
    total,
    /** The angle that lies `distance` along the curve. */
    angleAt(distance: number): number {
      const d = ((distance % total) + total) % total;
      let lo = 0;
      let hi = steps;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cumulative[mid] <= d) lo = mid;
        else hi = mid;
      }
      const span = cumulative[hi] - cumulative[lo] || 1;
      return ((lo + (d - cumulative[lo]) / span) / steps) * TAU;
    }
  };
}

/**
 * `aspect` is the section's width over its height: the ring is stretched to
 * suit it, so a wide section gets a wide map and not a small round one.
 */
export function buildScene(graph: MemoryGraph, aspect = 1.8): Scene {
  // A memory with nothing in it yet may arrive without its lists.
  const nodes = (graph.nodes ?? []).filter((n) => !n.hidden);
  const index = new Map<string, number>();
  nodes.forEach((n, i) => index.set(n.id, i));
  const total = nodes.length;

  const x = new Float32Array(total);
  const y = new Float32Array(total);
  const r = new Float32Array(total);
  const kind = new Uint8Array(total);
  const region = new Int16Array(total).fill(-1);
  const strength = new Float32Array(total);
  const rank = new Float32Array(total);
  const span = new Uint8Array(total);
  const ox = new Float32Array(total);
  const oy = new Float32Array(total);
  const delay = new Float32Array(total);
  const adj: number[][] = nodes.map(() => []);
  const linksOf: number[][] = nodes.map(() => []);

  // Which bucket a node is in: its own field, or failing that its in-bucket edge.
  const slugOf = new Array<string | undefined>(total);
  nodes.forEach((n, i) => {
    kind[i] = kindOf(n);
    slugOf[i] = n.type === 'bucket' ? n.id.replace(/^b:/, '') : n.bucket;
  });
  const seen = new Set<string>();
  const mentions: [number, number][] = [];
  const edges = graph.edges ?? [];
  for (const edge of edges) {
    const a = index.get(edge.from);
    const b = index.get(edge.to);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    adj[a].push(b);
    adj[b].push(a);
    if (edge.kind === 'in-bucket') {
      const [member, bucket] = kind[b] === KIND_BUCKET ? [a, b] : [b, a];
      if (kind[bucket] === KIND_BUCKET && !slugOf[member]) slugOf[member] = slugOf[bucket];
    } else if (kind[a] !== KIND_BUCKET && kind[b] !== KIND_BUCKET) {
      // Any other edge is a drawn link. The entity end leads, since links are drawn out from it.
      mentions.push(kind[b] === KIND_ENTITY ? [b, a] : [a, b]);
    }
  }

  // The regions: the contract's buckets in their order, then any slug the contract does not know.
  const slugs: string[] = [];
  const known = new Set<string>();
  const add = (slug: string | undefined) => {
    if (slug && !known.has(slug)) {
      known.add(slug);
      slugs.push(slug);
    }
  };
  const inUse = new Set(slugOf.filter((s, i) => s && kind[i] !== KIND_BUCKET));
  BUCKETS.forEach((b) => inUse.has(b.slug) && add(b.slug));
  slugOf.forEach((s, i) => kind[i] !== KIND_BUCKET && add(s));
  const regionAt = new Map(slugs.map((s, i) => [s, i]));

  const regions: Region[] = slugs.map((slug) => {
    const own = index.get(`b:${slug}`) ?? -1;
    const fallback = BUCKETS.find((b) => b.slug === slug)?.name ?? slug;
    return {
      slug,
      name: own >= 0 ? nodes[own].label : fallback,
      node: own,
      x: 0,
      y: 0,
      radius: 0,
      hue: 0,
      count: 0,
      members: [],
      labelBelow: false
    };
  });
  for (let i = 0; i < total; i++) {
    const at = slugOf[i] ? regionAt.get(slugOf[i] as string) : undefined;
    if (at === undefined) continue;
    region[i] = at;
    if (kind[i] !== KIND_BUCKET) regions[at].members.push(i);
  }

  // Strength: use counts run from 1 to tens of thousands, so items are read on a log scale.
  let maxItem = 1;
  let maxEntity = 1;
  let maxTopic = 1;
  for (let i = 0; i < total; i++) {
    const w = Math.max(0, nodes[i].weight);
    if (kind[i] === KIND_ITEM) maxItem = Math.max(maxItem, w);
    if (kind[i] === KIND_ENTITY) maxEntity = Math.max(maxEntity, w);
    if (kind[i] === KIND_TOPIC) maxTopic = Math.max(maxTopic, w);
  }
  for (let i = 0; i < total; i++) {
    const w = Math.max(0, nodes[i].weight);
    if (kind[i] === KIND_ITEM) strength[i] = Math.log1p(w) / Math.log1p(maxItem);
    else if (kind[i] === KIND_ENTITY) strength[i] = Math.sqrt(w / maxEntity);
    else if (kind[i] === KIND_TOPIC) strength[i] = Math.sqrt(w / maxTopic);
    else strength[i] = 1;
  }

  const order = {
    [KIND_ENTITY]: 0,
    [KIND_TOPIC]: 1,
    [KIND_OBSERVATION]: 2,
    [KIND_ITEM]: 3
  } as Record<number, number>;
  for (const reg of regions) {
    // The whole memory's count, not the members drawn, which stop at the strongest items.
    reg.count = graph.perBucket[reg.slug] ?? 0;
    // Strongest first; the keyboard reads entities, then topics, observations and items.
    reg.members.sort(
      (a, b) =>
        order[kind[a]] - order[kind[b]] ||
        strength[b] - strength[a] ||
        nodes[a].label.localeCompare(nodes[b].label)
    );
    const items = reg.members.filter((i) => kind[i] === KIND_ITEM).length;
    reg.radius = Math.max(18, SEED_GAP * Math.sqrt(items) + 7);
  }

  // How many links each pair of buckets shares, through the entities that reach into both.
  const shared = regions.map(() => regions.map(() => 0));
  const reach = new Map<number, Map<number, number>>();
  for (const [entity, item] of mentions) {
    const at = region[item];
    if (at < 0) continue;
    const m = reach.get(entity) ?? new Map<number, number>();
    m.set(at, (m.get(at) ?? 0) + 1);
    reach.set(entity, m);
  }
  for (const [entity, m] of reach) {
    const own = region[entity];
    const touched = [...new Set([...m.keys(), ...(own >= 0 ? [own] : [])])];
    span[entity] = Math.min(255, touched.length);
    for (let a = 0; a < touched.length; a++) {
      for (let b = a + 1; b < touched.length; b++) {
        shared[touched[a]][touched[b]]++;
        shared[touched[b]][touched[a]]++;
      }
    }
  }

  // The open middle: big enough for every entity to have room, and shaped so the whole map
  // (middle, ring of discs and their names) comes out the shape of the section it is drawn in.
  const target = Math.min(2.4, Math.max(1.1, aspect));
  // A topic is a larger mark with a longer name: it takes the room of two entities.
  const entityCount = Math.max(
    6,
    kind.reduce((n, k) => n + (k === KIND_ENTITY ? 1 : k === KIND_TOPIC ? 2 : 0), 0)
  );
  const meanR = regions.reduce((s, g) => s + g.radius, 0) / Math.max(1, regions.length);
  const need = regions.reduce((s, g) => s + g.radius * 2 + REGION_GAP, 0);
  const wantArea = entityCount * ENTITY_CELL * ENTITY_CELL * 1.3;
  const ringW = meanR * 2 + REGION_GAP;
  const ringH = ringW + 26;
  let midB = 56;
  let midA = midB;
  // Grow until the middle holds the entities and the ring around it holds every disc side by side.
  for (let guard = 0; guard < 80; guard++) {
    midA = Math.max(midB * 1.05, target * (midB + ringH) - ringW);
    const fits = ellipseWalk(midA + meanR, midB + meanR).total >= need;
    if (fits && Math.PI * midA * midB >= wantArea) break;
    midB *= 1.04;
  }

  const ring = ringOrder(regions.length, shared);
  const walk = ellipseWalk(midA + meanR, midB + meanR);
  const slack = (walk.total - need) / Math.max(1, regions.length);
  // Start a quarter turn back so the first bucket sits at the top of the map.
  let cursor = walk.total * 0.75 - (regions[ring[0]]?.radius ?? 0) - REGION_GAP / 2;
  const angle = new Float32Array(regions.length);
  ring.forEach((at, place) => {
    const reg = regions[at];
    const span = reg.radius * 2 + REGION_GAP + slack;
    angle[at] = walk.angleAt(cursor + span / 2);
    cursor += span;
    reg.hue = place / regions.length;
  });
  const seat = (at: number) => {
    const reg = regions[at];
    const pad = reg.radius + REGION_GAP * 0.5;
    reg.x = Math.cos(angle[at]) * (midA + pad);
    reg.y = Math.sin(angle[at]) * (midB + pad);
  };
  regions.forEach((_, at) => seat(at));
  // Discs of different sizes on one curve can still touch: ease neighbours apart along the ring.
  for (let pass = 0; pass < 80; pass++) {
    let moved = false;
    for (let p = 0; p < ring.length; p++) {
      const a = ring[p];
      const b = ring[(p + 1) % ring.length];
      if (a === b) continue;
      const gap =
        Math.hypot(regions[a].x - regions[b].x, regions[a].y - regions[b].y) -
        regions[a].radius -
        regions[b].radius;
      if (gap < REGION_GAP * 0.7) {
        angle[a] -= 0.006;
        angle[b] += 0.006;
        seat(a);
        seat(b);
        moved = true;
      }
    }
    if (!moved) break;
  }
  regions.forEach((reg) => (reg.labelBelow = reg.y > 1));

  // Items: a sunflower in each disc, the most used at its heart.
  const random = seeded(total * 2654435761 + edges.length);
  regions.forEach((reg, at) => {
    const turn = random() * TAU;
    const items = reg.members.filter((i) => kind[i] === KIND_ITEM);
    items.forEach((i, n) => {
      const d = SEED_GAP * Math.sqrt(n + 0.5);
      const a = n * GOLDEN + turn;
      x[i] = reg.x + Math.cos(a) * d;
      y[i] = reg.y + Math.sin(a) * d;
      r[i] = 2.3 + 7 * Math.pow(strength[i], 1.6);
      rank[i] = 1 + strength[i] + (n === 0 ? 0.6 : 0);
      ox[i] = reg.x;
      oy[i] = reg.y;
      delay[i] = at * 55 + Math.sqrt(n) * 42;
    });
    // Observations: marks on the rim. They keep clear of the bucket's name (over or under the
    // disc) and of the gate that faces the middle, where the links leave in a bundle.
    const name = reg.labelBelow ? Math.PI / 2 : -Math.PI / 2;
    const gate = Math.atan2(-reg.y, -reg.x);
    const apart = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
    const first = apart(name + 1.12, gate) >= apart(name - 1.12, gate) ? 1 : -1;
    const marks = reg.members.filter((i) => kind[i] === KIND_OBSERVATION);
    marks.forEach((i, n) => {
      const side = n % 2 === 0 ? first : -first;
      const a = name + side * (1.12 + Math.floor(n / 2) * 0.46);
      x[i] = reg.x + Math.cos(a) * (reg.radius + 9);
      y[i] = reg.y + Math.sin(a) * (reg.radius + 9);
      r[i] = 6.5;
      rank[i] = 0;
      ox[i] = reg.x + Math.cos(a) * reg.radius * 0.4;
      oy[i] = reg.y + Math.sin(a) * reg.radius * 0.4;
      delay[i] = at * 55 + 520 + n * 80;
    });
    if (reg.node >= 0) {
      x[reg.node] = reg.x;
      y[reg.node] = reg.y;
      r[reg.node] = reg.radius;
      rank[reg.node] = 3;
    }
  });

  // Entities: each starts where its buckets pull it, then they make room for one another.
  const entities: number[] = [];
  for (let i = 0; i < total; i++) if (kind[i] === KIND_ENTITY && region[i] >= 0) entities.push(i);
  const tx = new Float32Array(total);
  const ty = new Float32Array(total);
  const edgeOf = (at: number): [number, number] => {
    // The point on the middle's edge that faces a bucket.
    const reg = regions[at];
    const s = 1 / Math.hypot(reg.x / midA, reg.y / midB);
    return [reg.x * s, reg.y * s];
  };
  for (const i of entities) {
    const m = new Map(reach.get(i) ?? []);
    if (m.size === 0) m.set(region[i], 1);
    let sx = 0;
    let sy = 0;
    let sw = 0;
    for (const [at, n] of m) {
      const [ex, ey] = edgeOf(at);
      sx += ex * n;
      sy += ey * n;
      sw += n;
    }
    tx[i] = (sx / sw) * 0.76;
    ty[i] = (sy / sw) * 0.76;
    x[i] = tx[i] + (random() - 0.5) * 24;
    y[i] = ty[i] + (random() - 0.5) * 24;
    // A bridge between buckets is the point of the map: it is drawn larger, and named first.
    const bridge = Math.min(3, Math.max(0, span[i] - 1));
    r[i] = 5 + 6.5 * strength[i] + 1.6 * bridge;
    rank[i] = 2 + strength[i] + 0.35 * bridge;
  }
  // Topics: at the door of their own bucket, leaning toward the entities they share words with.
  const topics: number[] = [];
  const wide = new Float32Array(total).fill(1);
  for (let i = 0; i < total; i++) if (kind[i] === KIND_TOPIC && region[i] >= 0) topics.push(i);
  for (const i of topics) {
    const [ex, ey] = edgeOf(region[i]);
    let sx = ex * 0.9 * 3;
    let sy = ey * 0.9 * 3;
    let sw = 3;
    for (const o of adj[i]) {
      if (kind[o] !== KIND_ENTITY || region[o] < 0) continue;
      sx += tx[o];
      sy += ty[o];
      sw++;
    }
    tx[i] = sx / sw;
    ty[i] = sy / sw;
    x[i] = tx[i] + (random() - 0.5) * 24;
    y[i] = ty[i] + (random() - 0.5) * 24;
    r[i] = 12.5 + 8 * strength[i];
    // Few, and the richest things on the map: a topic is named before any entity.
    rank[i] = 4 + strength[i];
    wide[i] = 1.7;
  }
  const floating = [...entities, ...topics];

  // Names read sideways, so entities keep more room beside each other than above and below:
  // distance is measured in a space squeezed across and stretched down.
  const room = ENTITY_CELL * 0.95;
  const ACROSS = 1.5;
  const DOWN = 0.78;
  const PASSES = 260;
  for (let pass = 0; pass < PASSES; pass++) {
    for (let p = 0; p < floating.length; p++) {
      const a = floating[p];
      for (let q = p + 1; q < floating.length; q++) {
        const b = floating[q];
        let dx = (x[b] - x[a]) / ACROSS;
        let dy = (y[b] - y[a]) / DOWN;
        let d = Math.hypot(dx, dy);
        const want = (room * (wide[a] + wide[b])) / 2;
        if (d >= want) continue;
        if (d < 0.01) {
          dx = random() - 0.5;
          dy = random() - 0.5;
          d = Math.hypot(dx, dy);
        }
        const push = (want - d) / d / 2;
        x[a] -= dx * push * ACROSS;
        y[a] -= dy * push * DOWN;
        x[b] += dx * push * ACROSS;
        y[b] += dy * push * DOWN;
      }
    }
    // The pull home eases off, so the last passes only make room and nothing is left touching.
    const pull = 0.05 * (1 - pass / PASSES) ** 2;
    for (const i of floating) {
      x[i] += (tx[i] - x[i]) * pull;
      y[i] += (ty[i] - y[i]) * pull;
      const out = Math.hypot(x[i] / (midA - 16), y[i] / (midB - 14));
      if (out > 1) {
        x[i] /= out;
        y[i] /= out;
      }
    }
  }
  entities.forEach((i, n) => {
    ox[i] = x[i] * 0.2;
    oy[i] = y[i] * 0.2;
    delay[i] = 380 + n * 9;
  });
  // A topic comes in from its bucket, after the bucket has opened.
  topics.forEach((i, n) => {
    const reg = regions[region[i]];
    ox[i] = x[i] + (reg.x - x[i]) * 0.55;
    oy[i] = y[i] + (reg.y - y[i]) * 0.55;
    delay[i] = 620 + n * 26;
  });

  // The drawn links: an entity to each thing that mentions it.
  const links: Link[] = [];
  for (const [entity, item] of mentions) {
    const at = region[item];
    if (at < 0 || region[entity] < 0) continue;
    const reg = regions[at];
    const mx = (x[entity] + x[item]) / 2;
    const my = (y[entity] + y[item]) / 2;
    let cx = mx;
    let cy = my;
    if (kind[item] === KIND_ITEM) {
      // The gate: the point on the disc's rim that faces the middle. Links bend toward it.
      const d = Math.hypot(reg.x, reg.y) || 1;
      const gx = reg.x - (reg.x / d) * reg.radius * 0.92;
      const gy = reg.y - (reg.y / d) * reg.radius * 0.92;
      cx = mx + (gx - mx) * 0.72;
      cy = my + (gy - my) * 0.72;
    }
    linksOf[entity].push(links.length);
    linksOf[item].push(links.length);
    links.push({ entity, item, cx, cy, region: at });
  }

  const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const reg of regions) {
    bounds.minX = Math.min(bounds.minX, reg.x - reg.radius - 14);
    bounds.maxX = Math.max(bounds.maxX, reg.x + reg.radius + 14);
    // Room for the name over or under the disc.
    bounds.minY = Math.min(bounds.minY, reg.y - reg.radius - (reg.labelBelow ? 14 : 34));
    bounds.maxY = Math.max(bounds.maxY, reg.y + reg.radius + (reg.labelBelow ? 34 : 14));
  }
  if (regions.length === 0) Object.assign(bounds, { minX: -200, maxX: 200, minY: -120, maxY: 120 });

  let introMs = 0;
  for (let i = 0; i < total; i++) introMs = Math.max(introMs, delay[i]);

  return {
    nodes,
    index,
    x,
    y,
    r,
    kind,
    region,
    strength,
    rank,
    span,
    ox,
    oy,
    delay,
    regions,
    links,
    adj,
    linksOf,
    bounds,
    introMs: introMs + 1700
  };
}
