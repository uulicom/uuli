// A second, gentler merge that uses words as well as meaning. Short everyday
// titles split by phrasing ("Best hotels in Lisbon", "Cheap flights to Kyoto")
// even when they are one interest; those halves share their distinctive words.
// Two clusters join when their members are fairly similar on average AND their
// keywords overlap. Technical themes that are merely near each other share no
// keywords, so they stay apart.
import type { Cluster } from './cluster.ts';
import { topicKeywords } from './keywords.ts';

export interface KeywordMergeOptions {
  /** Average member similarity two clusters need before their words are compared. */
  softSim: number;
  /** Share of keywords (Jaccard) two clusters must have in common. */
  overlap: number;
}

interface Group {
  members: number[];
  sum: Float64Array;
  mass: number;
  words: Set<string>;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

export function mergeByKeywords(
  clusters: Cluster[],
  vecs: Float32Array,
  d: number,
  counts: ArrayLike<number>,
  tokens: readonly string[][],
  df: Map<string, number>,
  total: number,
  opts: KeywordMergeOptions
): Cluster[] {
  const groups: Group[] = clusters.map((c) => {
    const sum = new Float64Array(d);
    let mass = 0;
    for (const i of c.members) {
      mass += counts[i];
      for (let j = 0; j < d; j++) sum[j] += vecs[i * d + j] * counts[i];
    }
    const words = new Set(topicKeywords(c.members, tokens, counts, df, total));
    return { members: c.members.slice(), sum, mass, words };
  });
  const k = groups.length;
  const alive = new Array<boolean>(k).fill(true);
  const link = (a: Group, b: Group) => {
    let s = 0;
    for (let j = 0; j < d; j++) s += a.sum[j] * b.sum[j];
    return s / (a.mass * b.mass);
  };
  // A pair's score is its average similarity when it qualifies, otherwise -Infinity.
  const score = (a: number, b: number) => {
    const s = link(groups[a], groups[b]);
    return s >= opts.softSim && jaccard(groups[a].words, groups[b].words) >= opts.overlap
      ? s
      : -Infinity;
  };
  const pair = new Float64Array(k * k).fill(-Infinity);
  for (let a = 0; a < k; a++) for (let b = a + 1; b < k; b++) pair[a * k + b] = score(a, b);

  for (;;) {
    let best = -Infinity;
    let ba = -1;
    let bb = -1;
    for (let a = 0; a < k; a++) {
      if (!alive[a]) continue;
      for (let b = a + 1; b < k; b++) {
        if (alive[b] && pair[a * k + b] > best) {
          best = pair[a * k + b];
          ba = a;
          bb = b;
        }
      }
    }
    if (ba < 0) break;
    const g = groups[ba];
    const h = groups[bb];
    g.members.push(...h.members);
    for (let j = 0; j < d; j++) g.sum[j] += h.sum[j];
    g.mass += h.mass;
    g.words = new Set(topicKeywords(g.members, tokens, counts, df, total));
    alive[bb] = false;
    for (let c = 0; c < k; c++) {
      if (!alive[c] || c === ba) continue;
      const v = score(ba, c);
      if (c < ba) pair[c * k + ba] = v;
      else pair[ba * k + c] = v;
    }
  }

  const out: Cluster[] = [];
  for (let a = 0; a < k; a++) {
    if (!alive[a]) continue;
    const g = groups[a];
    let norm = 0;
    for (let j = 0; j < d; j++) norm += g.sum[j] * g.sum[j];
    norm = Math.sqrt(norm) || 1;
    const centroid = Float32Array.from(g.sum, (x) => x / norm);
    g.members.sort((x, y) => x - y);
    const sims = g.members.map((i) => {
      let s = 0;
      for (let j = 0; j < d; j++) s += vecs[i * d + j] * centroid[j];
      return s;
    });
    out.push({ members: g.members, sims, centroid });
  }
  return out;
}
