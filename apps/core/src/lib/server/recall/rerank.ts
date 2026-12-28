import type { PassageFound } from '../kept-search.ts';
import { scorePassages } from '@uuli/models';

export type Retrieval = 'fast' | 'deep' | 'adaptive' | 'original';
export type SearchRoute = 'fast' | 'verified' | 'deep' | 'original' | 'unavailable';

// Prefer a second look for corrections, partial names and questions about competing versions.
function canStop(query: string, words: string[], hits: PassageFound[]) {
  if (
    words.length < 2 ||
    !hits.length ||
    /\b(?:original|old|current|instead|rather|after|now|replac\w*|latest|final|except|excluding|changed?)\b/i.test(
      query
    )
  )
    return false;
  const digits = query.match(/\d+/g) ?? [];
  const present: string[] = passageText(hits[0]).match(/\d+/g) ?? [];
  return digits.every((number) => present.includes(number));
}
const passageText = (p: PassageFound) => [p.title, p.text].filter(Boolean).join('\n');

export function decisive(query: string, words: string[], hits: PassageFound[]) {
  if (!canStop(query, words, hits)) return false;
  const coverage = hits.map((hit) => {
    const tokens = new Set(
      (hit.text + ' ' + (hit.title ?? '')).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    );
    return words.filter((w) => tokens.has(w)).length;
  });
  const best = coverage[0];
  return best === words.length && coverage.slice(1).every((n) => n < best);
}

// Check the leading indexed hit against its two closest competitors before scanning the archive.
// These are raw cross-encoder logits, not probabilities. See test/rerank.test.ts.
export async function shortcut(
  query: string,
  words: string[],
  hits: PassageFound[],
  signal?: AbortSignal,
  score = scorePassages
): Promise<'fast' | 'verified' | null> {
  if (!canStop(query, words, hits)) return null;
  if (decisive(query, words, hits)) return 'fast';
  const probe = hits.slice(0, 3);
  try {
    const scores = await score(query, probe.map(passageText), signal);
    signal?.throwIfAborted();
    if (
      scores.length === probe.length &&
      scores.every(Number.isFinite) &&
      scores[0] >= 6 &&
      scores.slice(1).every((x) => scores[0] - x >= 3)
    )
      return 'verified';
  } catch {
    signal?.throwIfAborted();
  }
  return null;
}

// When word matches independently identify the same subject, keep weak unrelated leads out.
export function sharedSubject(words: string[], primary: PassageFound[]) {
  const leaders = primary.filter((x) => x.by !== 'meaning').slice(0, 2);
  if (leaders.length < 2) return [];
  const evidence = leaders.map(
    (p) =>
      new Set(
        passageText(p)
          .toLowerCase()
          .match(/[\p{L}\p{N}]+/gu) ?? []
      )
  );
  const shared = words.filter((word) => evidence.every((tokens) => tokens.has(word)));
  return shared.length >= 2 ? shared : [];
}

// A cross-encoder can confuse similar place or project names. Preserve a unique
// long lexical match with a contiguous phrase, even if one verb differs in tense.
function phraseMatch(query: string, words: string[], pool: PassageFound[]) {
  if (words.length < 5) return;
  const phrases = words.slice(2).map((_, i) => words.slice(i, i + 3).join(' '));
  const matches = pool.filter((p) => {
    if (p.by === 'meaning') return false;
    const tokens =
      passageText(p)
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu) ?? [];
    const vocabulary = new Set(tokens);
    if (words.filter((w) => vocabulary.has(w)).length < words.length - 1) return false;
    const text = ' ' + tokens.join(' ') + ' ';
    return phrases.some((phrase) => text.includes(' ' + phrase + ' '));
  });
  return matches.length === 1 && canStop(query, words, matches) ? matches[0].id : undefined;
}

export async function rerank(
  query: string,
  primary: PassageFound[],
  exact: PassageFound[],
  centered: PassageFound[],
  signal?: AbortSignal,
  {
    score = scorePassages,
    subject = [],
    words = []
  }: { words?: string[]; score?: typeof scorePassages; subject?: string[] } = {}
) {
  const pool = [...new Map([...exact, ...centered, ...primary].map((p) => [p.id, p])).values()];
  if (!pool.length) return [];
  const logits = await score(query, pool.map(passageText), signal);
  if (logits.length !== pool.length || !logits.every(Number.isFinite))
    throw Error('Incomplete relevance scores');
  // A weak pair model can put a loose paraphrase behind an entire cluster of near copies.
  // Increase the reciprocal-rank contribution from the independent centered search in that case.
  const strength = logits.some((x) => x > 0) ? 6 : 18;
  const boosts = new Map(centered.map((p, i) => [p.id, strength / (2 + i)]));
  const protectedId = phraseMatch(query, words, pool);
  const nearest = new Set(exact.slice(0, 3).map((x) => x.id));
  const topics = new Set(centered.slice(0, 5).map((x) => x.id));
  const pairs = new Set([...pool.keys()].sort((a, b) => logits[b] - logits[a]).slice(0, 5));
  const supported = new Set(primary.map((p) => p.id));
  // Use original evidence to set a floor for additional candidates.
  const floor = Math.min(0, ...logits.filter((_, i) => supported.has(pool[i].id)));
  return pool
    .flatMap((p, i) => {
      // With no original hits, require agreement between independent rankings.
      const agreement = !supported.size && topics.has(p.id) && (nearest.has(p.id) || pairs.has(i));
      if (!supported.has(p.id) && !agreement && logits[i] <= floor) return [];
      if (subject.length && logits[i] < 0 && p.by === 'meaning') {
        const tokens = new Set(
          passageText(p)
            .toLowerCase()
            .match(/[\p{L}\p{N}]+/gu) ?? []
        );
        if (!subject.some((word) => tokens.has(word))) return [];
      }
      const relevance = 0.5 + Math.atan((logits[i] + (boosts.get(p.id) ?? 0)) / 4) / Math.PI;
      return [{ ...p, score: p.id === protectedId ? 1 : relevance }];
    })
    .sort((a, b) => b.score - a.score);
}
