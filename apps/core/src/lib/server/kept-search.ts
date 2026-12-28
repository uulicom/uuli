// One search over what Uuli keeps on this Mac: ⌘K (`quick-find.ts`), a chat's search_memory
// (`live/known.ts`) and recall's word-for-word lines (`recall/passages.ts`) all find with it, so a
// chat finds what the Memory page and ⌘K show (a blind run, 7 Dec: chat said it had nothing on
// letterpress business cards; Memory's search showed the 19 Nov item). It finds by words and by
// meaning together, over passages, Memory's nodes and the open list:
//
// - Words: each word as a prefix ("lett" finds "letterpress"), stop words left out. A passage that
//   holds every word ranks first; with three words or more, one that holds most of them comes too,
//   ranked by how many it holds, so a question in a sentence still finds its thing.
// - Meaning: the nearest passages and nodes by vector, over a bar the caller sets.
// - Each thing once, best first: a word hit and a meaning hit for one thing rank above either.
//
// Nothing here judges or sends: each caller passes what it finds through its own guard or gate.
// Decision: docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md.
import {
  sharedSubject,
  shortcut,
  rerank,
  type Retrieval,
  type SearchRoute
} from './recall/rerank.ts';
import { itemId } from '@uuli/funnel';
import type { Memory, SearchHit } from '@uuli/memory';
import { embed, embedOne, similarity } from '@uuli/models';
import { embedderName, onScale } from '@uuli/models/scale';
import { STOP_WORDS } from '@uuli/topics';
import { listRows } from './truth/list.ts';
import type { KeeperNow } from './truth/list.ts';

/**
 * How close in meaning a memory or topic must be to be sent at all. Below it hits are noise;
 * higher, broad questions lose their answers in the eval. Word matches do not need it.
 */
export const RELEVANT = 0.52;

/**
 * How close in meaning a hit must be to show. Higher than recall's `RELEVANT` (0.52): a word or two
 * typed into a box is a short query, and at 0.52 "dentist" brought back pages on Portuguese verbs.
 * The explicit lookup pairs are measured in test/floors/search.ts.
 */
export const FIND_MEANING = 0.6;

/** How many of the words a hit needs when it does not hold them all (three words or more). */
export const MOST_WORDS = 0.5;
/** A word hit's rank: from `WORDS_FLOOR` (half the words) up to `WORDS_FLOOR + WORDS_SPAN` (all). */
const WORDS_FLOOR = 0.5;
const WORDS_SPAN = 0.45;
/** Found both by its words and by its meaning: a little above either alone. */
const BOTH_LEAN = 0.03;

/** A vector as Postgres reads one. */
const vec = (v: number[]): string => `[${v.map((x) => x.toFixed(6)).join(',')}]`;

/** Unabridged words for matching local labels and filenames, including revision numbers. */
export const tokensOf = (text: string): string[] =>
  text
    .normalize('NFC')
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** Every word typed, lower case, two letters or more, at most eight. */
export function wordsOf(q: string): string[] {
  return [
    ...new Set((q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 2))
  ].slice(0, 8);
}

/**
 * The words a search looks for: what was typed without stop words ("what", "my", "which"), a word
 * with a digit kept ("0412"). Only stop words typed, or two letters so far: all of them, so a box
 * typed into still finds as the letters come.
 */
export function searchWords(q: string): string[] {
  const all = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 2);
  const kept = [
    ...new Set(all.filter((w) => /\d/.test(w) || (w.length >= 3 && !STOP_WORDS.has(w))))
  ];
  return (kept.length ? kept : wordsOf(q)).slice(0, 10);
}

/**
 * How many of `count` words a hit must hold: all of one or two, else, with `most`, most of them.
 * `any`: one is enough (recall, whose meaning hits stand beside them), ranked by how many.
 */
export type Need = boolean | 'any';
export const wordsNeeded = (count: number, most: Need): number =>
  most === 'any' ? Math.min(1, count) : most && count >= 3 ? Math.ceil(count * MOST_WORDS) : count;

/** The rank a hit holding `held` of `of` words gets. */
export const wordsRank = (held: number, of: number): number =>
  of ? WORDS_FLOOR + WORDS_SPAN * (held / of) : 0;

/** Score an explicit lookup. A weak neighbour alone is not a match. */
export function searchScore(
  words: string[],
  text: string,
  meaning = -Infinity,
  supported = FIND_MEANING
): number {
  const tokens = tokensOf(text);
  const held = words.filter((word) => tokens.some((t) => t.startsWith(word))).length;
  const lexical =
    held && held >= wordsNeeded(words.length, true) ? wordsRank(held, words.length) : 0;
  const semantic = meaning >= (held ? supported : FIND_MEANING) ? meaning : 0;
  return Math.min(1, Math.max(lexical, semantic) + (lexical && semantic ? BOTH_LEAN : 0));
}

/** One passage as a search finds it. */
export interface PassageFound {
  id: string;
  source: string;
  kind: string;
  item: string;
  title: string | null;
  text: string;
  at: Date | null;
  from_me: boolean | null;
  who: string | null;
  app: string | null;
  url: string | null;
  conversation: string | null;
  embedding: string | null;
  /** Its rank, 0 to 1: the better of its words and its meaning. */
  score: number;
  /** How it was found. */
  by: 'words' | 'meaning' | 'both';
}

/**
 * A passage's columns, its address and conversation when kept (read by name, so an older memory
 * without the column answers null), and its vector for a guard.
 */
const PASSAGE_COLUMNS = `p.id, p.source, p.kind, p.item, p.title, p.text, p.at, p.from_me, p.who,
  p.app, to_jsonb(p) ->> 'url' as url, to_jsonb(p) ->> 'conversation' as conversation,
  p.embedding::text as embedding`;

/** The file nodes behind document passages, by the passage's item id. */
export async function filesOfDocs(
  mem: Memory,
  docs: PassageFound[]
): Promise<Map<string, { id: string; key: string }>> {
  const titles = [...new Set(docs.map((d) => d.title).filter((t): t is string => !!t))];
  if (!titles.length) return new Map();
  const r = await mem.db.query<{ id: string; key: string }>(
    `select id, key from nodes where source = 'files' and kind = 'file' and key is not null
       and not hidden and label = any($1)`,
    [titles]
  );
  // A document's passages carry the id of the document it was read as, from the same path.
  const byDoc = new Map<string, { id: string; key: string }>();
  for (const n of r.rows) byDoc.set(itemId({ source: 'files', kind: 'doc', key: n.key }), n);
  return byDoc;
}

/** The passage kinds ⌘K lists: documents, pages, messages, alerts and mail. */
export const LISTED_KINDS = `(p.kind in ('doc', 'page', 'message', 'alert', 'mail') or p.source = 'mail')`;

/** The group a passage is counted in, so one kind cannot fill a search. */
const GROUP = `case when p.source = 'mail' or p.kind = 'mail' then 'mail'
  when p.kind in ('message', 'alert') then 'message' else p.kind end`;

/** One word as a prefix in a text query (`to_tsquery`), with anything but letters and digits left out. */
export const tsWord = (w: string) => `${w.replace(/[^\p{L}\p{N}]/gu, '')}:*`;

/**
 * Passages holding the words: every word, or with `most` and three words or more, most of them,
 * ranked by how many they hold. At most `perGroup` of each kind.
 */
export async function passagesByWords(
  mem: Memory,
  words: string[],
  opts: {
    listed: boolean;
    perGroup: number;
    most: Need;
    vector?: number[] | null;
    signal?: AbortSignal;
  }
): Promise<PassageFound[]> {
  if (!words.length) return [];
  const each = words.map(tsWord);
  // A stop word the dictionary drops counts toward nothing: the need is of the words it keeps.
  const held = each.map((_, i) => `(p.tsv @@ to_tsquery('english', $${i + 3}))::int`).join(' + ');
  const r = await mem.db.query<PassageFound & { held: number }>(
    `select * from (
       select ${PASSAGE_COLUMNS}, (${held}) as held, ts_rank(p.tsv, q, 1) as rank,
         row_number() over (partition by ${GROUP}
           order by (${held}) desc, ts_rank(p.tsv, q, 1) desc, p.at desc nulls last) as n
       from passages p, to_tsquery('english', $1) q
       where p.tsv @@ q ${opts.listed ? `and ${LISTED_KINDS}` : ''}
     ) x where n <= $2
     order by held desc, rank desc, at desc nulls last`,
    [each.join(' | '), opts.perGroup, ...each]
  );
  // The words the dictionary keeps, as the need is counted from them.
  opts.signal?.throwIfAborted();
  const real = await mem.db.query<{ n: number }>(
    `select count(*)::int as n from unnest($1::text[]) w where numnode(to_tsquery('english', w)) > 0`,
    [each]
  );
  const of = Math.max(1, real.rows[0]?.n ?? words.length);
  const need = wordsNeeded(of, opts.most);
  return r.rows.flatMap(({ held, ...row }): PassageFound[] => {
    if (Number(held) >= need)
      return [{ ...row, score: wordsRank(Math.min(Number(held), of), of), by: 'words' }];
    // A partial lexical candidate already came from the local index. Test its own
    // vector even if more popular neighbours filled the nearest-neighbour quota.
    if (!row.embedding || !opts.vector) return [];
    const meaning = similarity(opts.vector, JSON.parse(row.embedding));
    return meaning >= RELEVANT ? [{ ...row, score: meaning, by: 'both' }] : [];
  });
}

// Keep the scan narrow. Adding zero forces exact distance ordering even with an HNSW index.
// Only fetch passage text for the winners. Both rounds of explicit recall share these rows.
async function exactPassages(
  mem: Memory,
  vector: number[],
  limit: number
): Promise<PassageFound[]> {
  const { rows } = await mem.db.query<PassageFound>(
    `with nearest as materialized (
    select id, (embedding <=> $1::vector) + 0 as distance
    from passages where embedding is not null
    order by distance, id limit $2
  )
  select ${PASSAGE_COLUMNS}, 1 - nearest.distance as score
  from nearest join passages p on p.id=nearest.id
  order by nearest.distance, p.id`,
    [vec(vector), limit]
  );
  return rows.map((row) => ({ ...row, score: onScale(row.score), by: 'meaning' }));
}

// Compare both the whole question and its content words with the archive's usual language.
// The original scale gates ordinary results. Deep search separately checks expanded candidates.
async function centeredPassages(
  mem: Memory,
  vector: number[],
  words: string[],
  signal?: AbortSignal,
  expanded?: PassageFound[]
): Promise<PassageFound[]> {
  const sample = await mem.db.query<{ center: string | null }>(`
   select avg(embedding)::text as center from passages tablesample system (2) repeatable (1)
   where embedding is not null having count(*) >= 128`);
  let center = sample.rows[0]?.center;
  // Small histories may not fill the block sample. Bound this read even on sparse tables.
  if (!center && expanded) {
    signal?.throwIfAborted();
    const small = await mem.db.query<{ center: string | null }>(`
     select avg(embedding)::text as center from (
      select embedding from passages where embedding is not null limit 6401
     ) small having count(*) between 2 and 6400`);
    center = small.rows[0]?.center;
  }
  if (!center) return [];
  signal?.throwIfAborted();
  const terms = await embedOne(words.join(' '), { query: true, signal }).catch(() => null);
  signal?.throwIfAborted();
  if (!terms || terms.length !== vector.length) return [];
  const blend = vector.map((x, i) => (x + terms[i]) / 2);
  const { rows } = await mem.db.query<PassageFound & { contrast: number }>(
    `
   with nearest as materialized (
     select id, (embedding - $2::vector) <=> ($1::vector - $2::vector) as distance
     from passages where embedding is not null
     order by distance,id limit $3
   )
   select ${PASSAGE_COLUMNS}, 1-least(p.embedding <=> $4::vector,p.embedding <=> $5::vector) as score,
          1-distance as contrast
   from nearest join passages p on p.id=nearest.id
   order by distance,p.id`,
    [vec(blend), center, expanded ? 64 : FOUND_PASSAGES * 2, vec(vector), vec(terms)]
  );
  signal?.throwIfAborted();
  return rows.flatMap(({ contrast, ...r }): PassageFound[] => {
    const score = onScale(r.score);
    if (!Number.isFinite(contrast) || contrast <= 0 || !Number.isFinite(score)) return [];
    expanded?.push({ ...r, by: 'meaning', score: (contrast + score) / 2 });
    if (score < RELEVANT) return [];
    return [{ ...r, by: 'meaning', score: (contrast + score) / 2 }];
  });
}

/** Passages nearest in meaning, on the English model's scale, at `min` or above. */
export async function passagesByMeaning(
  mem: Memory,
  v: number[],
  opts: { listed: boolean; limit: number; min: number }
): Promise<PassageFound[]> {
  const r = await mem.db.query<PassageFound>(
    `select ${PASSAGE_COLUMNS}, 1 - (p.embedding <=> $1::vector) as score
     from passages p where p.embedding is not null ${opts.listed ? `and ${LISTED_KINDS}` : ''}
     order by p.embedding <=> $1::vector limit $2`,
    [vec(v), opts.limit]
  );
  return r.rows
    .map((x) => ({ ...x, score: onScale(x.score), by: 'meaning' as const }))
    .filter((x) => x.score >= opts.min);
}

/** Two finds of one kind as one list, each thing once with the better rank, best first. */
export function merged<T extends { id: string; score: number; by: 'words' | 'meaning' | 'both' }>(
  ...found: T[][]
): T[] {
  const byId = new Map<string, T>();
  for (const x of found.flat()) {
    const had = byId.get(x.id);
    if (!had) byId.set(x.id, x);
    else if (had.by !== x.by)
      byId.set(x.id, {
        ...(had.score >= x.score ? had : x),
        score: Math.min(1, Math.max(had.score, x.score) + BOTH_LEAN),
        by: 'both'
      });
    else if (x.score > had.score) byId.set(x.id, x);
  }
  return [...byId.values()].sort((a, b) => b.score - a.score);
}

/** One of Memory's nodes as a search finds it. */
export interface NodeFound extends SearchHit {
  by: 'words' | 'meaning' | 'both';
}

const NODE_COLUMNS = `id, type, source, kind, key, label, text, at, facts, hidden, weight, bucket, category, tokens, fingerprint`;

const likeOf = (w: string) => `%${w.replace(/[%_\\]/g, '')}%`;

/**
 * Files by name, people by name or handle, and what Memory shows by its words: every word, or with
 * `most`, most of them.
 */
export async function nodesByWords(
  mem: Memory,
  words: string[],
  opts: { limit: number; most: Need }
): Promise<NodeFound[]> {
  if (!words.length) return [];
  const need = wordsNeeded(words.length, opts.most);
  const r = await mem.db.query<Omit<NodeFound, 'score' | 'by'> & { hay: string }>(
    `(select ${NODE_COLUMNS}, label as hay from nodes
       where not hidden and type = 'item' and source = 'files' and kind = 'file'
         and label ilike any($1) order by at desc nulls last limit $2)
     union all
     (select ${NODE_COLUMNS}, label || ' ' || coalesce(facts ->> 'handles', '') || ' ' ||
         coalesce(facts ->> 'aliases', '') as hay from nodes
       where not hidden and type = 'entity' and facts ->> 'kind' = 'person'
         and lower(label || ' ' || coalesce(facts ->> 'handles', '') || ' ' ||
              coalesce(facts ->> 'aliases', '')) like any($1)
       order by weight desc limit $2)
     union all
     (select ${NODE_COLUMNS}, label || ' ' || text as hay from nodes
       where not hidden and type in ('topic', 'observation', 'entity')
         and coalesce(facts ->> 'kind', '') <> 'person'
         and (label || ' ' || text) ilike any($1)
       order by weight desc limit $2)`,
    [words.map((w) => likeOf(w.toLowerCase())), opts.limit * 4]
  );
  return r.rows
    .map(({ hay, ...n }) => {
      const lower = hay.toLowerCase();
      const held = words.filter((w) => lower.includes(w)).length;
      return { ...n, held, score: wordsRank(held, words.length), by: 'words' as const };
    })
    .filter((n) => n.held >= need)
    .sort((a, b) => b.held - a.held || b.weight - a.weight)
    .map(({ held: _h, ...n }) => n);
}

/** What Memory shows nearest in meaning: topics, conclusions and things, never a person. */
export async function nodesByMeaning(
  mem: Memory,
  v: number[],
  opts: { limit: number; min: number }
): Promise<NodeFound[]> {
  const r = await mem.db.query<Omit<NodeFound, 'by'>>(
    `select ${NODE_COLUMNS}, 1 - (embedding <=> $1::vector) as score from nodes
     where not hidden and embedding is not null and type in ('topic', 'observation', 'entity')
       and coalesce(facts ->> 'kind', '') <> 'person'
     order by embedding <=> $1::vector limit $2`,
    [vec(v), opts.limit]
  );
  return r.rows
    .map((x) => ({ ...x, score: onScale(x.score), by: 'meaning' as const }))
    .filter((x) => x.score >= opts.min);
}

/** An open list item as a search finds it. */
export interface ItemFound {
  id: string;
  item: KeeperNow;
  score: number;
  by: 'words' | 'meaning' | 'both';
}

/** What a list item says, as its words are searched. */
const itemWords = (k: KeeperNow) =>
  [k.summary, k.title, k.detail, k.who, k.reply].filter(Boolean).join(' ').toLowerCase();

/**
 * Open list items, read as the truth layer has them now, holding the words (each as a word start)
 * and, given a vector, nearest in meaning at `min` or above.
 */
export async function listFound(
  words: string[],
  opts: {
    most: Need;
    limit: number;
    vector?: number[] | null;
    min?: number;
    now?: Date;
    signal?: AbortSignal;
  }
): Promise<ItemFound[]> {
  const rows = await listRows({ status: 'open' }, opts.now ? { now: opts.now } : {});
  opts.signal?.throwIfAborted();
  const need = wordsNeeded(words.length, opts.most);
  const prefixes = words.map((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w}`, 'u'));
  const byWords: ItemFound[] = words.length
    ? rows.flatMap((k) => {
        const text = itemWords(k);
        const held = prefixes.filter((pattern) => pattern.test(text)).length;
        return held >= need
          ? [{ id: k.id, item: k, score: wordsRank(held, words.length), by: 'words' as const }]
          : [];
      })
    : [];
  let byMeaning: ItemFound[] = [];
  if (opts.vector && rows.length) {
    const texts = rows.map((k) => `${k.title}\n${k.detail ?? ''}`.trim());
    const vectors = await embed(texts, { signal: opts.signal });
    opts.signal?.throwIfAborted();
    byMeaning = rows
      .map((k, i) => ({
        id: k.id,
        item: k,
        score: similarity(opts.vector!, vectors[i]),
        by: 'meaning' as const
      }))
      .filter((x) => x.score >= (opts.min ?? 1));
  }
  return merged(byWords, byMeaning).slice(0, opts.limit);
}

export const FOUND_PASSAGES = 10;
export const FOUND_NODES = 6;

/** Direct matches for an agent's question, in the same order in chat and connected MCP clients. */
export async function memoryMatches(
  mem: Memory,
  words: string[],
  vector: number[] | null,
  min: number,
  allowed: (passage: PassageFound) => boolean,
  signal?: AbortSignal,
  exactLimit?: number,
  retrieval?: { mode: Retrieval; query: string }
) {
  const probe =
    !!exactLimit && !!vector && (retrieval?.mode === 'fast' || retrieval?.mode === 'adaptive');
  let route: SearchRoute = 'original';
  const [pw, initial, nm] = await Promise.all([
    passagesByWords(mem, words, {
      listed: false,
      perGroup: FOUND_PASSAGES,
      most: true,
      vector,
      signal
    }),
    vector && exactLimit && !probe
      ? exactPassages(mem, vector, exactLimit)
      : vector
        ? passagesByMeaning(mem, vector, {
            listed: false,
            limit: exactLimit ?? FOUND_PASSAGES * 2,
            min: probe ? -1 : min
          })
        : [],
    vector ? nodesByMeaning(mem, vector, { limit: FOUND_NODES, min }) : []
  ]);
  // Queue the contact scan separately so PGlite can yield after the passage and vector reads.
  signal?.throwIfAborted();
  const nw = await nodesByWords(mem, words, { limit: FOUND_NODES, most: true });
  signal?.throwIfAborted();
  let nearest = initial;
  if (probe && vector && exactLimit && retrieval) {
    const fast = merged(
      pw,
      initial.slice(0, FOUND_PASSAGES * 2).filter((p) => p.score >= min)
    ).filter(allowed);
    const done =
      retrieval.mode === 'fast' ? 'fast' : await shortcut(retrieval.query, words, fast, signal);
    if (done) route = done;
    else nearest = await exactPassages(mem, vector, exactLimit);
  }
  signal?.throwIfAborted();
  const deep =
    route === 'original' &&
    !!vector &&
    !!exactLimit &&
    (retrieval?.mode === 'adaptive' || retrieval?.mode === 'deep');
  const expanded: PassageFound[] = [];
  const perItem = new Map<string, number>();
  const pm = nearest.slice(0, FOUND_PASSAGES * 2).filter((p) => p.score >= min);
  const primary = merged(pw, pm).filter(allowed);
  const extra =
    route === 'original' &&
    vector &&
    exactLimit &&
    (words.length >= 4 || (deep && words.length >= 2)) &&
    embedderName() === 'multilingual-e5-small'
      ? await centeredPassages(mem, vector, words, signal, deep ? expanded : undefined)
      : [];
  // Reserve a few places for alternative wording even when one repeated phrase fills the list.
  const half = Math.floor(FOUND_PASSAGES / 2);
  const candidates = words.length >= 4 ? extra.filter(allowed).slice(0, half) : [];
  const preferred = merged(primary.slice(0, half), candidates);
  const rest = primary.slice(half).filter((p) => !preferred.some((x) => x.id === p.id));
  let ordered = [...preferred, ...rest];
  if (deep && retrieval) {
    try {
      ordered = await rerank(
        retrieval.query,
        ordered,
        nearest.filter(allowed),
        expanded.filter(allowed),
        signal,
        { words, subject: sharedSubject(words, primary) }
      );
      route = 'deep';
    } catch {
      signal?.throwIfAborted();
      route = 'unavailable';
    }
  }
  const passages = ordered
    .filter((p) => {
      const n = perItem.get(p.item) ?? 0;
      perItem.set(p.item, n + 1);
      return n < 2;
    })
    .slice(0, FOUND_PASSAGES);
  return {
    passages,
    nodes: merged(nw, nm),
    route,
    nearest: route === 'deep' ? [] : exactLimit ? nearest : undefined
  };
}
