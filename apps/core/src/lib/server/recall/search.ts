// Explicit searches share relevance and limits. Ordinary chat context has its own budgets.
import { memory } from '@uuli/memory';
import type { Retrieval } from './rerank.ts';
import { embedOne, hasReranker } from '@uuli/models';
import type { Gate } from '../gate/index.ts';
import { timeRead } from '../timing.ts';
import { FIND_MEANING, listFound, memoryMatches, searchWords, tokensOf } from '../kept-search.ts';
import { recall, type SentLine } from './index.ts';
import { findLines, type FoundLine } from './find.ts';
import { maySend, PASSAGES_GATHERED } from './passages.ts';
import { passageBudget } from './budget.ts';
import { roomOf, omittedLines } from './prompt.ts';

export async function searchContext(
  query: string,
  gate: Gate,
  now: Date,
  options: {
    retrieval?: Retrieval;
    limit?: number;
    offset?: number;
    about?: string[];
    vector?: (q: string) => Promise<number[]>;
    signal?: AbortSignal;
  } = {}
) {
  const { signal } = options;
  signal?.throwIfAborted();
  const connected = gate.exit === 'mcp:search_thoughts';
  const purpose = connected ? 'mcp:search_thoughts' : 'chat';
  const budget = passageBudget(purpose);
  const limit = options.limit ?? 30;
  const mem = await memory();
  const words = searchWords(query);
  const embedQuery = options.vector ?? ((text: string) => embedOne(text, { query: true, signal }));
  const vector = query.trim()
    ? await timeRead('search.vector', () => embedQuery(query.trim())).catch(() => null)
    : null;
  signal?.throwIfAborted();
  const [matches, listed, names] = await timeRead('search.index', () =>
    Promise.all([
      memoryMatches(
        mem,
        words,
        vector,
        FIND_MEANING,
        (p) => maySend(p, gate, gate.passages),
        signal,
        PASSAGES_GATHERED * 2,
        { query, mode: options.retrieval ?? (hasReranker() ? 'adaptive' : 'original') }
      ),
      listFound(words, { most: true, limit, vector, min: FIND_MEANING, now, signal }),
      words.length === 2 && tokensOf(query).length === 2 && !options.about?.length
        ? mem.db.query<{ label: string }>(
            `select distinct lower(label) as label from nodes
          where not hidden and type = 'entity' and facts->>'kind' = 'person'
          and regexp_split_to_array(lower(label), '[^[:alnum:]]+') && $1::text[]`,
            [words]
          )
        : Promise.resolve({ rows: [] })
    ])
  );
  signal?.throwIfAborted();
  // A shared part of a person's name cannot identify a particular family member.
  // A complete local name still gets the usual graph expansion and aliases.
  const people = names.rows.map(({ label }) => tokensOf(label));
  const needsFullMatch =
    people.some((name) => name.length > 1) &&
    !people.some((name) => words.every((w) => name.includes(w)));
  const scores = new Map<string, number>();
  for (const p of matches.passages) scores.set('passage:' + p.id, p.score);
  for (const n of matches.nodes) scores.set(n.id, n.score);
  for (const k of listed)
    for (const prefix of ['list:', 'keeper:']) scores.set(prefix + k.id, k.score);
  const r = await recall(
    { question: query, about: options.about, purpose, budget },
    {
      gate,
      now,
      withText: !connected,
      passageText: true,
      search: { vector, matches, scores, signal }
    }
  );
  signal?.throwIfAborted();
  const activity = connected
    ? await findLines(query, { gate, now, withText: false, search: { vector, listed } })
    : [];
  type Entry = { key: string; rank: number; size: number; item?: SentLine; moment?: FoundLine };
  const candidates: Entry[] = [
    ...r.evidence.map((item) => ({
      key: item.cite.includes(':')
        ? item.cite.replace(/^keeper:/, 'list:')
        : item.cite + ':' + item.n,
      rank: item.searchScore ?? 0,
      size: roomOf(item),
      item
    })),
    ...activity.map((moment) => ({
      key: moment.key!,
      rank: moment.score!,
      size: moment.text.length + moment.words.reduce((n, w) => n + w.text.length, 0),
      moment
    }))
  ];
  // Prefer direct testimony and openable records when two matches have equal support.
  const tie = (c: Entry) =>
    c.item?.cite.startsWith('told:')
      ? 3
      : c.moment?.words.length
        ? 2
        : c.item && /^(thing|node|passage):/.test(c.item.cite)
          ? 1
          : 0;
  candidates.sort((a, b) => b.rank - a.rank || tie(b) - tie(a));
  const seen = new Set<string>();
  const items: SentLine[] = [];
  const found: FoundLine[] = [];
  let chars = 0,
    omitted = false;
  for (const c of candidates) {
    if (needsFullMatch) {
      const detail = c.item
        ? [c.item.label, c.item.text, c.item.passage?.head, c.item.passage?.passage]
        : [c.moment?.who, c.moment?.text, ...c.moment!.words.map((w) => w.text)];
      const tokens = tokensOf(detail.join(' '));
      if (!words.every((w) => tokens.includes(w))) continue;
    }
    if (seen.has(c.key)) continue;
    seen.add(c.key);
    if (seen.size <= (options.offset ?? 0)) continue;
    if (items.length + found.length >= limit || chars + c.size > budget) {
      omitted = true;
      // Keep chat pages contiguous. A single oversized item must not prevent later matches.
      if (!connected && items.length) break;
      continue;
    }
    chars += c.size;
    if (c.item) items.push(c.item);
    if (c.moment) found.push(c.moment);
  }
  const notes = omittedLines(r.omitted);
  if (omitted) {
    notes.push('More matching evidence was left out to fit this response.');
    if (!connected && items.length)
      notes.push(`Repeat the same search with offset ${seen.size - 1} for the next page.`);
  }
  return {
    items,
    found,
    notes,
    route: matches.route,
    documents: matches.passages.filter((p) => p.source === 'files' && p.kind === 'doc')
  };
}
