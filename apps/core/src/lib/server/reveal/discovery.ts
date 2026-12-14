// Two local reads. Find topics in a spread of occasions, then look back through the
// whole eligible pool for independent examples, including ones outside that spread.
import { addDays, dayOf, weekdayOf, type SourceKind } from '@uuli/contract';
import { embed, similarity } from '@uuli/models';
import { breathe } from '@uuli/memory';
import { findTopics, tokenize } from '@uuli/topics';
import { cutWords } from '../passages/part.ts';
import {
  OWN_LINES,
  OWN_PROMPTS,
  PER_TOPIC,
  REVEAL_LINE_CHARS,
  REVEAL_TOPICS
} from '../passages/reveal.ts';
import { isPattern } from './packs.ts';

export interface Scene {
  id: string;
  item: string;
  source: SourceKind;
  kind: string;
  group: string;
  direct?: boolean;
  title: string;
  text: string;
  at: Date;
  from_me: boolean | null;
  who: null;
}

export interface Coverage {
  source: SourceKind;
  available: number;
  sampled: number;
  weeks: number;
  topics: number;
  selected: number;
}

export interface Trail {
  words: string[];
  origin: SourceKind;
  project?: boolean;
  matches: number;
  extra: number;
  weeks: number;
  result: string;
  examples: { source: SourceKind; day: string; title: string; text: string; extra: boolean }[];
  used: string[];
}

export interface Discovery {
  stage: string;
  coverage: Coverage[];
  trails: Trail[];
}

const limits = {
  git: 800,
  messages: 3000,
  files: 800,
  agents: 800,
  mail: 600,
  calendar: 300,
  browser: 800
};
const monday = (at: Date) => {
  const day = dayOf(at);
  return addDays(day, -((weekdayOf(day) + 6) % 7));
};

function roundRobin<T>(buckets: T[][], limit: number): T[] {
  const out: T[] = [];
  for (let i = 0; out.length < limit; i++) {
    const start = out.length;
    for (const b of buckets) {
      if (i < b.length) out.push(b[i]);
      if (out.length === limit) break;
    }
    if (out.length === start) break;
  }
  return out;
}

// One place per file or session first. Within a week, take a turn from each
// conversation, repository or site before returning to a busy one.
export function sampleScenes(rows: Scene[], limit: number): Scene[] {
  const sorted = rows.toSorted((a, b) => +b.at - +a.at || a.id.localeCompare(b.id));
  const items = new Map<string, Scene>();
  for (const r of sorted) if (!items.has(r.item)) items.set(r.item, r);
  const weeks = Map.groupBy(items.values(), (r) => monday(r.at));
  return roundRobin(
    [...weeks.values()].map((w) => roundRobin([...Map.groupBy(w, (r) => r.group).values()], limit)),
    limit
  );
}

// A match late in a document needs the words around that match in the writer's excerpt.
function excerpt(r: Scene, word: string): Scene {
  if (r.text.length <= REVEAL_LINE_CHARS) return r;
  const i = r.text.toLowerCase().indexOf(word);
  const start = Math.max(0, i - 150);
  return { ...r, text: cutWords((start ? '…' : '') + r.text.slice(start), REVEAL_LINE_CHARS) };
}

type Lead = { origin: SourceKind; words: string[]; seeds: Set<string>; project?: string };
export type Thread = { rows: Scene[]; trail: Trail };

export async function discover(
  pool: Scene[],
  report: Discovery,
  cluster = findTopics,
  vectors: (texts: string[]) => Promise<number[][]> = embed
): Promise<Thread[]> {
  const sampled = new Set<string>();
  const leads: Lead[][] = [];
  const index = new Map<string, Scene[]>();
  for (const r of pool) {
    await breathe();
    for (const token of new Set(tokenize(r.text))) {
      if (!index.has(token)) index.set(token, []);
      index.get(token)!.push(r);
    }
  }
  // Independent clustering keeps even a small set of files visible beside thousands of pages.
  for (const [source, limit] of Object.entries(limits)) {
    const rows = pool.filter((r) => r.source === source);
    if (!rows.length) continue;
    const origin = rows[0].source;
    const sample = sampleScenes(rows, limit);
    for (const r of sample) sampled.add(r.id);
    report.stage = 'Finding topics locally in ' + source;
    const coverage = {
      source: origin,
      available: rows.length,
      sampled: sample.length,
      weeks: new Set(sample.map((r) => monday(r.at))).size,
      topics: 0,
      selected: 0
    };
    report.coverage.push(coverage);
    const topics =
      sample.length < 2
        ? []
        : await cluster(
            sample.map((r) => ({
              id: r.id,
              source: origin,
              kind: r.kind,
              label: '',
              body: r.text,
              at: r.at.toISOString()
            })),
            { minSize: 2, maxTopics: 36 }
          );
    coverage.topics = topics.length;
    const byId = new Map(sample.map((r) => [r.id, r]));
    const ranked = topics
      .filter((t) => t.keywords.length)
      .map((t) => {
        const seeds = new Set(t.members);
        const weeks = new Set(t.members.map((id) => monday(byId.get(id)!.at)));
        // Prefer a specific word the cluster can account for over a common word
        // from the same topic. Discount chance pairs and repeated boilerplate.
        const words = t.keywords
          .filter((w) => !['gmail', 'yahoo', 'hotmail', 'outlook', 'icloud', 'www'].includes(w))
          .slice(0, 6)
          .map((word, i) => {
            const rows = index.get(word) ?? [];
            const n = rows.filter((r) => seeds.has(r.id)).length;
            return { word, score: Math.min(n, 6) / Math.sqrt(rows.length + 1) / (1 + i / 4) };
          })
          .sort((a, b) => b.score - a.score);
        return {
          origin,
          words: words.map((w) => w.word),
          seeds,
          score: Math.min(weeks.size, 4) + 3 * (words[0]?.score ?? 0)
        };
      })
      .filter((t) => t.words.length)
      .sort((a, b) => b.score - a.score);
    const shortlist: Lead[] = ranked.slice(0, REVEAL_TOPICS);
    // A long-running project can contain many short-lived features. Follow the
    // project across weeks even when no single feature has lasted that long.
    if (origin === 'git') {
      const projects = [
        ...Map.groupBy(
          sample.filter((r) => r.title && r.group),
          (r) => r.group
        )
      ]
        .filter(([, rows]) => new Set(rows.map((r) => monday(r.at))).size >= 3)
        .sort((a, b) => b[1].length - a[1].length)
        .slice(0, 3);
      for (const [project, rows] of projects) {
        shortlist.unshift({
          origin,
          words: [project],
          seeds: new Set(rows.map((r) => r.id)),
          project
        });
      }
    }
    leads.push(shortlist);
  }
  report.stage = 'Checking topics against the full local pool';
  const candidates = roundRobin(leads, 4 * REVEAL_TOPICS);
  const investigated = [];
  for (const c of candidates) {
    const matches = new Map<Scene, number>();
    for (const word of c.words)
      for (const r of index.get(word) ?? []) matches.set(r, (matches.get(r) ?? 0) + 1);

    const anchor = c.words[0];
    const anchored = c.project
      ? pool.filter((r) => r.source === 'git' && r.group === c.project)
      : (index.get(anchor) ?? []);
    if (c.project) for (const r of anchored) matches.set(r, 1);
    const seeds = anchored
      .filter((r) => c.seeds.has(r.id))
      .sort((a, b) => matches.get(b)! - matches.get(a)!);
    if (!seeds.length) continue;
    // Compare the best outside matches with actual passages from this topic.
    // A weak shared word or a busy source cannot establish a connection.
    const extra = c.project
      ? []
      : anchored.filter(
          (r) =>
            !c.seeds.has(r.id) &&
            (matches.get(r)! >= 2 ||
              (anchor.length >= 5 && anchored.length <= Math.max(6, pool.length / 200)))
        );
    const shortlist = roundRobin(
      [
        ...Map.groupBy(
          extra.sort((a, b) => matches.get(b)! - matches.get(a)!),
          (r) => r.source
        ).values()
      ],
      24
    );
    const sample = seeds.slice(0, 4);
    const v = shortlist.length
      ? await vectors([...sample, ...shortlist].map((r) => excerpt(r, anchor).text))
      : [];
    const rows = c.project
      ? anchored
      : [
          ...seeds,
          ...shortlist.filter((r, i) =>
            sample.some(
              (_, j) =>
                similarity(v[j], v[sample.length + i]) >= (matches.get(r)! >= 2 ? 0.62 : 0.72)
            )
          )
        ];
    const weeks = new Set(rows.map((r) => monday(r.at))).size;
    const trail: Trail = {
      words: c.words.slice(0, 4),
      origin: c.origin,
      project: !!c.project,
      matches: rows.length,
      extra: rows.filter((r) => !sampled.has(r.id)).length,
      weeks,
      result: 'Below the repeat threshold',
      examples: [],
      used: []
    };
    report.trails.push(trail);
    const active = rows.filter((r) => r.from_me || r.kind === 'commit');
    const mixed = new Set(rows.map((r) => r.source)).size > 1;
    const detail = Math.min(
      2,
      active.filter((r) => r.text.length >= 75 && matches.get(r)! > 1).length
    );
    const score =
      Math.min(3, new Set(active.map((r) => monday(r.at))).size) +
      Number(mixed) +
      Math.min(3, weeks) +
      detail +
      (c.project ? 3 : 0) +
      Math.min(1, seeds.length / anchored.length);
    investigated.push({ rows, matches, trail, seeds: c.seeds, score });
  }

  const used = new Set<string>();
  const anchors = new Set<string>();
  const threads: Thread[] = [];
  let prompts = 0;
  let sent = 0;
  const ranked = [
    ...Map.groupBy(
      investigated.sort((a, b) => b.score - a.score),
      (t) => t.trail.origin
    ).values()
  ];
  let background = 0;
  for (const { rows, matches, trail, seeds } of roundRobin(ranked, investigated.length)) {
    if (anchors.has(trail.words[0])) {
      trail.result = 'Same lead';
      continue;
    }
    const picked: Scene[] = [];
    const weeks = new Set<string>();
    const sources = new Set<SourceKind>();
    const items = new Set<string>();
    while (picked.length < PER_TOPIC) {
      let best: Scene | undefined;
      let high = -1;
      for (const r of rows) {
        if (used.has(r.item) || items.has(r.item) || weeks.has(monday(r.at))) continue;
        if (!picked.length && !seeds.has(r.id)) continue;
        if (
          (r.kind === 'message' || r.kind === 'prompt') &&
          sent + picked.filter((x) => x.kind === 'message' || x.kind === 'prompt').length >=
            OWN_LINES
        )
          continue;
        if (
          r.kind === 'prompt' &&
          prompts + picked.filter((x) => x.kind === 'prompt').length >= OWN_PROMPTS
        )
          continue;
        const score =
          matches.get(r)! * 2 +
          (sources.has(r.source) ? 0 : 1) +
          (r.kind === 'message' || r.kind === 'commit' || r.kind === 'prompt' ? 2 : 0) +
          Math.min(2, r.text.length / 70) +
          (sampled.has(r.id) ? 0 : 1);
        if (score > high) {
          best = r;
          high = score;
        }
      }
      if (!best) break;
      weeks.add(monday(best.at));
      sources.add(best.source);
      items.add(best.item);
      picked.push(excerpt(best, trail.words[0]));
    }
    if (!isPattern({ weeks: weeks.size, sources: sources.size })) {
      if (rows.some((r) => used.has(r.item))) trail.result = 'Evidence already used';
      else if (weeks.size !== trail.weeks) trail.result = 'Too few independent items';
      continue;
    }
    if (threads.length >= REVEAL_TOPICS) {
      trail.result = 'Writer limit';
      continue;
    }
    if (!picked.some((r) => r.from_me || r.kind === 'commit') && ++background > 6) {
      trail.result = 'Background only';
      continue;
    }
    for (const r of picked) {
      used.add(r.item);
      if (r.kind === 'message' || r.kind === 'prompt') sent++;
      if (r.kind === 'prompt') prompts++;
      report.coverage.find((c) => c.source === r.source)!.selected++;
      trail.examples.push({
        source: r.source,
        day: dayOf(r.at),
        title: r.title,
        text: r.text,
        extra: !sampled.has(r.id)
      });
    }
    anchors.add(trail.words[0]);
    threads.push({ rows: picked, trail });
    trail.result = 'Selected';
  }
  return threads;
}
