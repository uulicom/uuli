// @uuli/topics: finds topics in what this Mac holds (page titles, searches,
// documents, prompts). Embeds each body with the bundled embedding model,
// clusters by meaning, and describes each cluster by keywords, examples and
// counts. Everything runs on the Mac; nothing here touches the network.
import { createHash } from 'node:crypto';
import { monthOf, type RawItem, type SourceKind, type Topic } from '@uuli/contract';
import { offScale } from '@uuli/models/scale';
import { clusterVectors } from './cluster.ts';
import { documentFrequency, namePatterns, shownWord, tokenize, topicKeywords } from './keywords.ts';
import { mergeByKeywords } from './merge.ts';

export { tokenize, namePatterns, shownWord, STOP_WORDS } from './keywords.ts';
export { clusterVectors, seeded, type Cluster, type ClusterOptions } from './cluster.ts';

/** One thing to place in a topic: a page title, a search, a document, a prompt. */
export interface TopicInput {
  id: string;
  source: SourceKind;
  kind: string;
  /** Short and already guarded: what a topic may show as an example. */
  label: string;
  /** The text that carries the meaning. Embedded on the Mac, never stored. */
  body: string;
  /** ISO 8601, when known: feeds the first and last, and the months and hours without `visits`. */
  at?: string;
  /** Visits, times searched. Defaults to 1. */
  weight?: number;
  /**
   * A page's facts as the browser scanner gives them, whose `m<YYYY-MM>` and `h<HH>` entries count
   * its visits by the user's local month and hour. With them the months and hours count every
   * visit, so a page read in March and again in November is in both, not only its last visit's.
   */
  visits?: RawItem['facts'];
}

export type EmbedFn = (texts: string[]) => Promise<number[][]>;

export interface FindTopicsOptions {
  /** Most topics returned, strongest first. Default 60. */
  maxTopics?: number;
  /** Fewest members a topic needs. Default 4. */
  minSize?: number;
  /** Replaces the bundled model; tests pass hand-made vectors. */
  embed?: EmbedFn;
  /** Called as bodies are embedded, for a progress line. */
  onProgress?: (embedded: number, total: number) => void;
  /** Average member similarity two clusters need to merge. Tuned for bge-small, on its scale. */
  mergeSim?: number;
  /** Similarity to its centre a body needs to belong to a topic at all. */
  noiseSim?: number;
  /** The gentler merge for clusters that also share keywords. */
  softSim?: number;
  overlap?: number;
  /**
   * When the scan ran. A topic's `last` and each example's date are the newest input on or before
   * it: a calendar event ahead counts toward the topic but was not seen last. Default: the call's time.
   */
  now?: Date;
  /**
   * Names of two or more words to keep whole as keywords: the person's companies, workspaces and
   * projects, so "New Leaf" is never just "leaf".
   */
  names?: readonly string[];
}

/** Characters of each body that are embedded: plenty for a title or a query. */
export const BODY_CHARS = 512;
/** Measured on bge-small (see CLAUDE.md): same-topic clusters sit above, different topics below. */
export const MERGE_SIM = 0.66;
export const NOISE_SIM = 0.72;
export const SOFT_SIM = 0.56;
export const KEYWORD_OVERLAP = 0.2;
const EMBED_CHUNK = 512;

/** Cuts text to `max` characters on a word boundary, with an ellipsis. */
export function shorten(text: string, max = 80): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd() + '…';
}

async function bundledEmbed(texts: string[]): Promise<number[][]> {
  // Loaded only when needed, so tests and callers with their own vectors never load the model.
  const models = await import('@uuli/models');
  return models.embed(texts);
}

const pad = (n: number) => String(n).padStart(2, '0');
const VISIT_MONTH = /^m(\d{4}-\d{2})$/;
const VISIT_HOUR = /^h\d{2}$/;

/**
 * Finds topics among `inputs`. Identical bodies are embedded once and carry
 * their count. Topics smaller than `minSize` are dropped; at most `maxTopics`
 * come back, largest first, then heaviest.
 */
export async function findTopics(
  inputs: TopicInput[],
  opts: FindTopicsOptions = {}
): Promise<Topic[]> {
  const maxTopics = opts.maxTopics ?? 60;
  const minSize = opts.minSize ?? 4;
  const embedFn = opts.embed ?? bundledEmbed;
  const now = (opts.now ?? new Date()).getTime();

  // Group identical bodies. Sorting first makes the result independent of input order.
  const groups = new Map<string, TopicInput[]>();
  for (const input of inputs) {
    const body = input.body.replace(/\s+/g, ' ').trim().slice(0, BODY_CHARS);
    if (!body) continue;
    const g = groups.get(body);
    if (g) g.push(input);
    else groups.set(body, [input]);
  }
  const bodies = [...groups.keys()].sort();
  const n = bodies.length;
  if (n === 0) return [];
  const members = bodies.map((b) => groups.get(b)!);
  const counts = Float64Array.from(members, (g) => g.length);

  let d = 0;
  let vecs = new Float32Array(0);
  for (let start = 0; start < n; start += EMBED_CHUNK) {
    const chunk = bodies.slice(start, start + EMBED_CHUNK);
    const out = await embedFn(chunk);
    if (out.length !== chunk.length) throw new Error('embed returned the wrong number of vectors');
    if (d === 0) {
      d = out[0].length;
      vecs = new Float32Array(n * d);
    }
    out.forEach((v, r) => {
      const i = start + r;
      let norm = 0;
      for (let j = 0; j < d; j++) norm += v[j] * v[j];
      norm = Math.sqrt(norm) || 1;
      for (let j = 0; j < d; j++) vecs[i * d + j] = v[j] / norm;
    });
    opts.onProgress?.(Math.min(start + EMBED_CHUNK, n), n);
  }

  const names = namePatterns(opts.names ?? []);
  const tokens: string[][] = [];
  for (const b of bodies) {
    await giveBack();
    tokens.push(tokenize(b, names));
  }
  const df = documentFrequency(tokens, counts);
  const total = counts.reduce((s, c) => s + c, 0);

  const byMeaning = await clusterVectors(vecs, n, d, counts, {
    // The thresholds are on the English model's scale; the vectors are the model in use's.
    mergeSim: opts.mergeSim ?? offScale(MERGE_SIM),
    noiseSim: opts.noiseSim ?? offScale(NOISE_SIM)
  });
  await giveBack();
  const clusters = await mergeByKeywords(byMeaning, vecs, d, counts, tokens, df, total, {
    softSim: opts.softSim ?? offScale(SOFT_SIM),
    giveBack,
    overlap: opts.overlap ?? KEYWORD_OVERLAP
  });

  // Rank before describing, so keywords are worked out only for topics that are kept.
  const ranked = clusters
    .map((c) => {
      let size = 0;
      let weight = 0;
      for (const i of c.members) {
        size += counts[i];
        for (const m of members[i]) weight += m.weight ?? 1;
      }
      return { c, size, weight };
    })
    .filter((r) => r.size >= minSize)
    .sort((a, b) => b.size - a.size || b.weight - a.weight || a.c.members[0] - b.c.members[0])
    .slice(0, maxTopics);

  const seen = new Set<string>();
  // The label each group of identical bodies may show as an example, worked out once.
  const labels = members.map(exampleLabel);
  // How many different bodies carry each label in the whole set.
  const labelBodies = new Map<string, number>();
  for (const label of labels) {
    if (label) labelBodies.set(label, (labelBodies.get(label) ?? 0) + 1);
  }

  const topics: Topic[] = [];
  for (const r of ranked) {
    await giveBack();
    topics.push(describe(r));
  }
  return topics;

  function describe({ c, size, weight }: (typeof ranked)[number]): Topic {
    const keywords = topicKeywords(c.members, tokens, counts, df, total).map(shownWord);

    // Examples: member labels nearest the centre, each label once. A label that names one body
    // ("Sourdough hydration calculator") says what the topic is about, so it comes before a label
    // several bodies share (an AI session's name), which fills only what is left.
    const byCloseness = c.members
      .map((i, p) => [i, c.sims[p]] as const)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const namesOne = (i: number) => labelBodies.get(labels[i] ?? '') === 1;
    const examples: string[] = [];
    for (const [i] of [
      ...byCloseness.filter(([i]) => namesOne(i)),
      ...byCloseness.filter(([i]) => !namesOne(i))
    ]) {
      const label = shorten(labels[i] ?? '');
      if (label && !examples.includes(label)) examples.push(label);
      if (examples.length === 5) break;
    }

    const ids: string[] = [];
    const sources = new Set<SourceKind>();
    const kinds = new Set<string>();
    const months: Record<string, number> = {};
    const hours: Record<string, number> = {};
    let first: { t: number; at: string } | null = null;
    let last: { t: number; at: string } | null = null;
    // Each example's newest input: every body whose label is the example counts, so a label
    // several bodies share is dated by the latest of them.
    const newest = new Map<string, { t: number; at: string }>();
    for (const i of c.members) {
      const label = shorten(labels[i] ?? '');
      const shown = examples.includes(label);
      for (const m of members[i]) {
        ids.push(m.id);
        sources.add(m.source);
        kinds.add(m.kind);
        const counted = m.visits ? countVisits(m.visits, months, hours) : false;
        if (!m.at) continue;
        const date = new Date(m.at);
        const t = date.getTime();
        if (!Number.isFinite(t)) continue;
        if (!counted) {
          const month = monthOf(date);
          const hour = `h${pad(date.getHours())}`;
          months[month] = (months[month] ?? 0) + 1;
          hours[hour] = (hours[hour] ?? 0) + 1;
        }
        if (!first || t < first.t) first = { t, at: m.at };
        if (t > now) continue;
        if (!last || t > last.t) last = { t, at: m.at };
        const seen = newest.get(label);
        if (shown && (!seen || t > seen.t)) newest.set(label, { t, at: m.at });
      }
    }

    const topic: Topic = {
      id: topicId(keywords.length ? keywords : examples, seen),
      sources: [...sources].sort(),
      kinds: [...kinds].sort(),
      size,
      weight,
      keywords,
      examples,
      months: sortKeys(months),
      hours: sortKeys(hours),
      // Sorted, so the list does not depend on the order the inputs came in.
      members: ids.sort()
    };
    if (first) topic.first = first.at;
    if (last) topic.last = last.at;
    // In the order of `examples`, so the result does not depend on the order the inputs came in.
    const dated = examples.flatMap((e) => {
      const n = newest.get(e);
      return n ? [[e, n.at] as const] : [];
    });
    if (dated.length) topic.exampleLast = Object.fromEntries(dated);
    return topic;
  }
}

/**
 * Gives the caller's thread back once it has been held a few milliseconds, so the server that
 * runs this answers its requests while tens of thousands of bodies are read
 * (docs/decisions/2026-12-08_the-server-never-holds-its-thread.md).
 */
let heldSince = performance.now();
async function giveBack(): Promise<void> {
  if (performance.now() - heldSince < 15) return;
  await new Promise<void>((resolve) => setImmediate(resolve));
  heldSince = performance.now();
}

/**
 * Adds a page's visits to a topic's months and hours, from its `m<YYYY-MM>` and `h<HH>` facts.
 * False when it carries none, so its one `at` counts instead.
 */
function countVisits(
  visits: NonNullable<RawItem['facts']>,
  months: Record<string, number>,
  hours: Record<string, number>
): boolean {
  let counted = false;
  for (const [key, n] of Object.entries(visits)) {
    if (typeof n !== 'number' || n <= 0) continue;
    const month = VISIT_MONTH.exec(key)?.[1];
    if (month) months[month] = (months[month] ?? 0) + n;
    else if (VISIT_HOUR.test(key)) hours[key] = (hours[key] ?? 0) + n;
    else continue;
    counted = true;
  }
  return counted;
}

/**
 * The label a group of identical bodies may show as an example: its heaviest input's, never a
 * message's. A message's label only names its app ("Messages message"), since its words never
 * become an example, and the topic's kinds already say "messages". Null when only messages carry
 * the body.
 */
function exampleLabel(group: TopicInput[]): string | null {
  const shown = group.filter((m) => m.kind !== 'message');
  return shown.length ? representative(shown).label : null;
}

/** The input whose label stands for a group of identical bodies: the heaviest. */
function representative(group: TopicInput[]): TopicInput {
  return group.reduce((best, m) =>
    (m.weight ?? 1) > (best.weight ?? 1) ||
    ((m.weight ?? 1) === (best.weight ?? 1) && m.label < best.label)
      ? m
      : best
  );
}

/** A stable id from the top keywords, sorted, so small reorderings keep the id. */
function topicId(words: string[], seen: Set<string>): string {
  const base =
    'topic-' +
    createHash('sha256')
      .update([...words.slice(0, 5)].sort().join(' '))
      .digest('hex')
      .slice(0, 12);
  let id = base;
  for (let i = 2; seen.has(id); i++) id = `${base}-${i}`;
  seen.add(id);
  return id;
}

function sortKeys(r: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(r).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}
