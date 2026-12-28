// Only reorder eligible passages. A date or a word such as "updated" alone proves nothing.
import { searchWords, tokensOf } from '../kept-search.ts';
import type { SentLine } from './index.ts';

const history =
  /\b(?:originally|original|initial|previous|former|before the change|used to|at first)\b/i;
const earlier =
  /\b(?:initial(?:ly)?|original(?:ly)?|first (?:plan|draft|estimate|proposal)|previous(?:ly)?|used to|last year['’]s|obsolete|outdated|superseded|ruled out|theory failed)\b/i;
const revision =
  /\b(?:corrected|correction|replaces?|revised|instead|new|moved (?:from|to)|approved|final|confirmed|updated?)\b/i;
const denied = /\b(?:not|never|no longer|unconfirmed|pending|unapproved)\b/i;
const contrast = /\b(?:rather than|as opposed to|instead of|excluding|but not)\b/i;
const codes = (s: string) =>
  new Set(
    (s.toLowerCase().match(/\b[a-z]{2,}[-_]?\d{2,}\b/g) ?? []).map((x) => x.replace(/[-_]/g, ''))
  );

export function rankRevisions(
  question: string,
  lines: Pick<SentLine, 'passage' | 'n'>[],
  ranks: Map<number, number>
) {
  const [target, excluded] = question.split(contrast, 2);
  const words = searchWords(target);
  const avoid = excluded ? searchWords(excluded).filter((x) => !words.includes(x)) : [];
  const identifiers = codes(target);
  const past = history.test(target);
  const rows = lines.flatMap(({ n, passage }) => {
    const score = ranks.get(n);
    if (!score || !passage) return [];
    const text = passage.passage;
    const tokens = new Set(tokensOf(text));
    const held = words.filter((w) => tokens.has(w));
    const ids = codes(text);
    const exact = [...identifiers].filter((x) => ids.has(x));
    return [
      {
        n,
        score,
        held,
        exact,
        prior: earlier.test(text),
        update: revision.test(text) && !denied.test(text),
        excluded: avoid.some((x) => tokens.has(x))
      }
    ];
  });
  const identified = rows.some((r) => r.exact.length);
  for (const row of rows) {
    const peers = rows.filter(
      (other) =>
        other !== row &&
        (row.exact.length || other.exact.length
          ? row.exact.some((code) => other.exact.includes(code))
          : row.held.filter((w) => other.held.includes(w)).length >= 2)
    );
    // Keep a strong match for the shared subject when the old wording led the results.
    const preferred = past ? row.prior : row.update && !row.prior;
    const alternatives = peers.filter((p) => (past ? p.update && !p.prior : p.prior));
    let score = preferred ? Math.max(row.score, ...alternatives.map((p) => p.score)) : row.score;
    const displaced = past
      ? row.update && !row.prior && peers.some((p) => p.prior)
      : row.prior && peers.some((p) => p.update && !p.prior);
    if (displaced) score *= 0.5;
    if (identified && !row.exact.length) score *= 0.25;
    if (row.excluded && rows.some((x) => !x.excluded && x.held.length >= 2)) score *= 0.5;
    ranks.set(row.n, score);
  }
}
