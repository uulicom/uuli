// The topic stage: pages, searches, documents, commit subjects and (opt-in) AI prompts are guarded
// one by one, clustered by meaning on this Mac, and become topic nodes. For a topic the AI sees
// only its keywords, a few guarded examples and its counts, and gives it a name and a bucket.
import {
  dayOf,
  type BucketSlug,
  type Day,
  type GuardDecision,
  type MemoryEdge,
  type RawItem,
  type Topic
} from '@uuli/contract';
import { decide, itemId, rulesFor, TURN_SEP } from '@uuli/funnel';
import { breathe, memory, type NodeInput } from '@uuli/memory';
import { knownNames } from './life/names.ts';
import { embed, similarity } from '@uuli/models';
import { here } from './words.ts';
import { bucketPrototypes } from './understand.ts';

/** Kinds that carry a body for topic finding (see RawItem.body in the contract). */
export const BODY_KINDS = new Set([
  'doc',
  'page',
  'search',
  'prompt',
  'commit',
  'message',
  'event'
]);

export function isBodyItem(item: RawItem): boolean {
  return !!item.body && BODY_KINDS.has(item.kind);
}

export interface TopicInput {
  id: string;
  source: RawItem['source'];
  kind: string;
  label: string;
  body: string;
  at?: string;
  weight?: number;
  /** A page's facts, whose visit times feed the topic's months and hours (`@uuli/topics`). */
  visits?: RawItem['facts'];
}

export type FindTopics = (
  inputs: TopicInput[],
  opts?: { maxTopics?: number; minSize?: number; now?: Date; names?: readonly string[] }
) => Promise<Topic[]>;

/** The share of a site's scanned pages a topic needs to claim the whole site. */
const SITE_SHARE = 0.5;

export interface TopicStageResult {
  /** The topics the AI may hear about. */
  topics: Topic[];
  /** The topic nodes to write, one per topic. */
  nodes: NodeInput[];
}

const kindWord: Record<string, string> = {
  doc: 'documents',
  page: 'pages',
  search: 'searches',
  prompt: 'AI prompts',
  commit: 'commits',
  message: 'messages',
  event: 'calendar events'
};

/** The scan item a topic input came from: a typed turn's input is `<item id>#<n>`. */
export function inputItem(id: string): string {
  return id.replace(/#\d+$/, '');
}

/**
 * One sentence about a topic, for embeddings and the AI. A topic of messages alone has no
 * example (a message's label only names its app), so it ends at its kinds.
 */
export function topicText(t: Topic): string {
  const kinds = t.kinds.map((k) => kindWord[k] ?? k).join(', ');
  const head = `${t.keywords.slice(0, 6).join(', ')}. ${t.size} ${kinds}.`;
  return t.examples.length ? `${head} For example: ${t.examples.slice(0, 3).join('; ')}` : head;
}

/**
 * Guards each body item with the secrets check, then clusters the kept ones into topics. A rule of
 * the user's own hides no topic: it is a topic their AI applies to what it writes for someone
 * (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). No date passes `now`.
 */
export async function runTopicStage(
  items: RawItem[],
  ids: string[],
  decide: (item: RawItem) => GuardDecision,
  findTopics: FindTopics,
  protos: { slug: BucketSlug; v: number[] }[],
  withheld: Map<string, number>,
  now: Date,
  /** Names of two or more words to keep whole as keywords. */
  names: readonly string[] = []
): Promise<TopicStageResult> {
  const inputs: TopicInput[] = [];
  for (const [i, item] of items.entries()) {
    // Tens of thousands of bodies through the guard: the server's thread is given back as it goes.
    await breathe();
    // A session's typed turns are one item, and each turn is its own input, judged on its own:
    // a turn a rule catches is held back and the rest of the session stays.
    const pieces = item.body?.includes(TURN_SEP)
      ? item.body
          .split(TURN_SEP)
          .map((body, n) => ({ id: `${ids[i]}#${n}`, item: { ...item, body } }))
      : [{ id: ids[i], item }];
    for (const piece of pieces) {
      const d = decide(piece.item);
      if (d.action !== 'keep') {
        const cat = String(d.category ?? 'credentials');
        withheld.set(cat, (withheld.get(cat) ?? 0) + 1);
        continue;
      }
      inputs.push({
        id: piece.id,
        source: item.source,
        kind: item.kind,
        label: item.label,
        body: piece.item.body ?? item.label,
        at: item.at,
        weight: item.weight,
        // Every visit, so a page read in March and in November counts in both months.
        visits: item.kind === 'page' ? item.facts : undefined
      });
    }
  }
  if (inputs.length < 8) return { topics: [], nodes: [] };

  // Searches are clustered on their own: a thousand searches would otherwise drown in five
  // thousand page titles, and searches are the truest sign of what is on someone's mind.
  const searches = inputs.filter((i) => i.kind === 'search');
  const rest = inputs.filter((i) => i.kind !== 'search');
  // Each call names its topics by their top keywords, so a search topic and a page topic about
  // the same thing come back with one id; the later one gets the engine's own suffix, so neither
  // node is written over the other.
  const seen = new Set<string>();
  const found = [
    ...(searches.length >= 8
      ? await findTopics(searches, { maxTopics: 20, minSize: 3, now, names })
      : []),
    ...(rest.length >= 8 ? await findTopics(rest, { maxTopics: 60, minSize: 4, now, names }) : [])
  ].map((t) => ({
    ...t,
    id: unusedId(t.id, seen),
    members: [...new Set(t.members.map(inputItem))]
  }));
  const vectors = await embed(found.map(topicText));
  const byId = new Map(ids.map((id, i) => [id, items[i]]));
  const pagesBySite = new Map<string, number>();
  for (const item of items) {
    const site = siteOf(item);
    if (site) pagesBySite.set(site, (pagesBySite.get(site) ?? 0) + 1);
  }
  const nodes: NodeInput[] = [];
  found.forEach((t, i) => {
    const v = vectors[i];
    const sites = topicSites(t, byId, pagesBySite);
    let bucket: BucketSlug = 'learning';
    let best = -1;
    for (const p of protos) {
      if (p.slug === 'rhythm' || p.slug === 'machine') continue;
      const s = similarity(v, p.v);
      if (s > best) {
        best = s;
        bucket = p.slug;
      }
    }
    nodes.push({
      id: `t:${t.id}`,
      type: 'topic',
      label: t.keywords.slice(0, 3).join(', '),
      text: topicText(t),
      bucket,
      weight: t.size,
      at: t.last ?? null,
      facts: {
        size: t.size,
        sources: t.sources.join(', '),
        kinds: t.kinds.join(', '),
        first: t.first ?? null,
        last: t.last ?? null,
        months: JSON.stringify(t.months),
        peakHour: peak(t.hours),
        sites: JSON.stringify(sites)
      },
      tokens: t.keywords,
      embedding: v
    });
  });
  return { topics: found, nodes };
}

/** `id`, or the first of `id-2`, `id-3`... not in `seen`, as `@uuli/topics` numbers its own. */
function unusedId(id: string, seen: Set<string>): string {
  let out = id;
  for (let i = 2; seen.has(out); i++) out = `${id}-${i}`;
  seen.add(out);
  return out;
}

/** The site a page was read from; other kinds have none. */
function siteOf(item: RawItem | undefined): string | null {
  const site = item?.kind === 'page' ? item.facts?.site : undefined;
  return typeof site === 'string' && site ? site : null;
}

/** The sites of a topic's pages that are mostly the topic's (`SITE_SHARE`), sorted. */
function topicSites(
  t: Topic,
  byId: Map<string, RawItem>,
  pagesBySite: Map<string, number>
): string[] {
  const own = new Map<string, number>();
  for (const id of t.members) {
    const site = siteOf(byId.get(id));
    if (site) own.set(site, (own.get(site) ?? 0) + 1);
  }
  return [...own]
    .filter(([site, n]) => n >= SITE_SHARE * (pagesBySite.get(site) ?? 0))
    .map(([site]) => site)
    .sort();
}

/** The topic stage, run before the scan reaches the log. Counts what the secrets check held back. */
export async function topicsBeforeDoor(
  bodies: RawItem[],
  findTopics: FindTopics,
  now: Date
): Promise<{ stage: TopicStageResult; withheld: Map<string, number> }> {
  const mem = await memory();
  const rules = rulesFor('scan', await mem.guardrails());
  const withheld = new Map<string, number>();
  const ids: string[] = [];
  for (const body of bodies) {
    await breathe();
    ids.push(itemId(body));
  }
  const stage = await runTopicStage(
    bodies,
    ids,
    (item) => decide(item, rules),
    findTopics,
    await bucketPrototypes(),
    withheld,
    now,
    await knownNames().catch(() => [])
  );
  return { stage, withheld };
}

/** The local calendar day of a stored time, or null. */
function dayAt(at: string | undefined): Day | null {
  const t = at ? Date.parse(at) : NaN;
  return Number.isFinite(t) ? dayOf(t) : null;
}

function peak(hours: Record<string, number>): string | null {
  const top = Object.entries(hours).sort((a, b) => b[1] - a[1])[0];
  return top ? top[0] : null;
}

/** Topics link to the entities whose word they share. */
export function topicEntityEdges(nodes: NodeInput[], entityTokens: Set<string>): MemoryEdge[] {
  const edges: MemoryEdge[] = [];
  for (const n of nodes) {
    for (const k of n.tokens ?? []) {
      if (entityTokens.has(k))
        edges.push({ from: n.id, to: `e:${k}`, kind: 'mentions', weight: 1 });
    }
  }
  return edges;
}

/** Where a topic's keywords start in its summary line, and what ends them. */
const KEYWORDS_START = ' | keywords: ';
const KEYWORDS_END = ' | ';

/** The keywords a topic line of `topicsSummary` lists, or none for any other summary line. */
export function summaryKeywords(line: string): string[] {
  const at = line.indexOf(KEYWORDS_START);
  if (!line.startsWith('- id ') || at === -1) return [];
  const from = at + KEYWORDS_START.length;
  const end = line.indexOf(KEYWORDS_END, from);
  return line
    .slice(from, end === -1 ? undefined : end)
    .split(', ')
    .filter(Boolean);
}

/** Days with nothing new after which a topic, or an older part of one, reads as stopped. */
export const STOPPED_DAYS = 60;
const DAY = 86_400_000;

/**
 * When a topic, or an older part of a live one, has gone quiet by `now`: a note that says so, so the
 * AI writes "used to" and never a season as if it comes back. Empty when nothing has stopped.
 */
function quietNote(t: Topic, now: Date): string {
  const ago = (at: string | undefined) => {
    const ms = at ? Date.parse(at) : NaN;
    return Number.isFinite(ms) ? (now.getTime() - ms) / DAY : null;
  };
  const since = ago(t.last);
  if (since === null) return '';
  const month = (at: string | undefined) => dayAt(at)?.slice(0, 7) ?? 'n/a';
  if (since >= STOPPED_DAYS) {
    const months = Math.max(2, Math.round(since / 30));
    return ` | stopped: nothing since ${month(t.last)}, about ${months} months ago (they used to)`;
  }
  const older = t.examples.filter((e) => (ago(t.exampleLast?.[e]) ?? 0) >= STOPPED_DAYS + 15);
  if (!older.length || older.length === t.examples.length) return '';
  const last = older
    .map((e) => t.exampleLast![e])
    .sort()
    .at(-1);
  return ` | older part quiet since ${month(last)}: ${older
    .slice(0, 2)
    .map((e) => `"${e}"`)
    .join(', ')} (may have stopped: say "used to" or ask)`;
}

/** Pick strong topics across kinds of evidence before giving one kind another place. */
export function topicsAcrossKinds(topics: Topic[], limit: number): Topic[] {
  const ranked = [...topics].sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  const picked: Topic[] = [];
  const counts = new Map<string, number>();
  while (ranked.length && picked.length < limit) {
    const coverage = (t: Topic) =>
      t.kinds.length ? Math.min(...t.kinds.map((k) => counts.get(k) ?? 0)) : 0;
    let best = 0;
    for (let i = 1; i < ranked.length; i++)
      if (coverage(ranked[i]) < coverage(ranked[best])) best = i;
    const [next] = ranked.splice(best, 1);
    picked.push(next);
    for (const kind of next.kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return picked;
}

/**
 * The topics section of the summary the AI reads: keywords, examples and counts, never bodies.
 * With `now`, a topic gone quiet says so.
 */
export function topicsSummary(topics: Topic[], now?: Date, totalWeight?: number): string {
  if (!topics.length) return '';
  const total = (totalWeight ?? topics.reduce((s, x) => s + x.weight, 0)) || 1;
  const line = (t: Topic) => {
    const months = Object.entries(t.months)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([m, n]) => `${m}:${n}`)
      .join(' ');
    const share = Math.round((t.weight / total) * 1000) / 10;
    // Each example carries its own date: the topic's last date is only its newest member's.
    const examples = t.examples
      .slice(0, 4)
      .map((e) => `"${e}" (${dayAt(t.exampleLast?.[e]) ?? 'date unknown'})`)
      .join(', ');
    return `- id ${t.id} | ${share}% of all topics | ${t.size} ${t.kinds.map((k) => kindWord[k] ?? k).join('+')}${KEYWORDS_START}${t.keywords.slice(0, 8).join(', ')}${KEYWORDS_END}${examples ? `e.g. ${examples} | ` : ''}by month ${months} | last ${dayAt(t.last) ?? 'n/a'} | peak ${peak(t.hours) ?? 'n/a'}${now ? quietNote(t, now) : ''}`;
  };
  // Searches clustered on their own are what is on their mind; most recent first.
  const mind = topics
    .filter((x) => x.kinds.length === 1 && x.kinds[0] === 'search')
    .sort((a, b) => String(b.last ?? '').localeCompare(String(a.last ?? '')));
  const rest = topics.filter((x) => !mind.includes(x)).sort((a, b) => b.weight - a.weight);
  const lines: string[] = [];
  if (mind.length) {
    lines.push(
      '## On their mind: what they search for (clusters of their own searches, most recent first)'
    );
    lines.push(...mind.map(line));
  }
  lines.push(
    `## Topics found on this ${here.computer} (clusters of pages, documents, commits and prompts, by share)`
  );
  lines.push(...rest.map(line));
  return lines.join('\n');
}
