// Keywords for a topic: the words its members use far more than the rest of
// the set (TF-IDF). Words that say nothing about a topic are dropped first:
// common English, web boilerplate, URL pieces, file extensions and numbers.

function words(list: string): ReadonlySet<string> {
  return new Set(list.split(/\s+/).filter(Boolean));
}

/** Common English words, plus the boilerplate that fills page titles. */
export const STOP_WORDS: ReadonlySet<string> = words(
  `a about above after again against all also am an and any are aren as at be because been
   before being below between both but by can cannot could did didn do does doesn doing don
   down during each few for from further had has have having he her here hers herself him
   himself his how i if in into is isn it its itself just let me more most my myself no nor
   not now of off on once only or other ought our ours ourselves out over own same she should
   so some such than that the their theirs them themselves then there these they this those
   through to too under until up upon us very was we were what when where which while who
   whom why will with won would you your yours yourself yourselves get got gets via vs per
   one two three new best top free full official online page home welcome untitled tab tabs
   site website web view views watch video videos search results result login log sign signin
   account accounts inbox loading redirecting error found here click read more less all
   using use used how what why guide way ways thing things make made like amp nbsp quot
   com org net edu gov www http https html htm php aspx asp jsp cgi index default utm ref
   jpeg jpg png gif svg webp heic pdf doc docx xls xlsx ppt pptx txt csv tsv json yaml yml xml
   zip dmg pkg mov mp3 mp4 wav md markdown`
);

/** Joins the words of a kept name inside a token ("new leaf studio" stays one keyword). */
export const JOIN = '\uE000';

/**
 * Names kept whole: each phrase of two or more words, as a pattern that finds it with
 * spaces, dashes, dots or underscores between its words, or none ("New Leaf", "new-leaf",
 * "newleaf"). Without it a studio named "New Leaf" is the keyword "leaf", since "new" is a stop
 * word.
 */
export function namePatterns(phrases: readonly string[]): { re: RegExp; token: string }[] {
  const out: { re: RegExp; token: string }[] = [];
  const seen = new Set<string>();
  for (const p of phrases) {
    const ws = p
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
    if (ws.length < 2 || ws.length > 4) continue;
    const token = ws.join(JOIN);
    if (seen.has(token)) continue;
    seen.add(token);
    const esc = ws.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    out.push({
      re: new RegExp(`(?<![\\p{L}\\p{N}])${esc.join('[\\s._-]*')}(?![\\p{L}\\p{N}])`, 'gu'),
      token
    });
  }
  // Longest first, so "new leaf studio" wins over "new leaf".
  return out.sort((a, b) => b.token.length - a.token.length);
}

/** A kept name's token as people write it: its words with spaces. */
export const shownWord = (w: string): string => w.split(JOIN).join(' ');

/**
 * Lowercase words of three or more letters, no stop words, numbers or hash-like strings. Names
 * given (`namePatterns`) stay one token each.
 */
export function tokenize(text: string, names: { re: RegExp; token: string }[] = []): string[] {
  const out: string[] = [];
  let lower = text.toLowerCase();
  for (const n of names) lower = lower.replace(n.re, ` ${n.token} `);
  for (const raw of lower.split(/[^\p{L}\p{N}\uE000]+/u)) {
    if (raw.includes(JOIN)) {
      out.push(raw);
      continue;
    }
    if (raw.length < 3 || raw.length > 24) continue;
    if (STOP_WORDS.has(raw)) continue;
    const digits = raw.replace(/\D/g, '').length;
    // A number, or a word that is mostly digits (ids, dates, versions), says nothing.
    if (digits * 2 >= raw.length) continue;
    // Long hex runs are hashes and ids, not words.
    if (raw.length >= 8 && /^[0-9a-f]+$/.test(raw)) continue;
    out.push(raw);
  }
  return out;
}

/** Document frequency: for each word, the summed weight of bodies that hold it. */
export function documentFrequency(
  bodies: readonly string[][],
  counts: ArrayLike<number>
): Map<string, number> {
  const df = new Map<string, number>();
  bodies.forEach((toks, i) => {
    for (const w of new Set(toks)) df.set(w, (df.get(w) ?? 0) + counts[i]);
  });
  return df;
}

/**
 * Up to `max` keywords for one topic. `members` index into `bodies`; a word
 * needs at least two members (counting duplicates) so one odd title cannot
 * name a topic.
 */
export function topicKeywords(
  members: readonly number[],
  bodies: readonly string[][],
  counts: ArrayLike<number>,
  df: Map<string, number>,
  total: number,
  max = 8
): string[] {
  const tf = new Map<string, number>();
  let size = 0;
  for (const i of members) {
    size += counts[i];
    for (const w of new Set(bodies[i])) tf.set(w, (tf.get(w) ?? 0) + counts[i]);
  }
  const minMembers = Math.max(2, Math.ceil(size * 0.05));
  const scored: [string, number][] = [];
  for (const [w, f] of tf) {
    if (f < minMembers) continue;
    const idf = Math.log(total / (df.get(w) ?? f));
    if (idf <= 0) continue;
    scored.push([w, (f / size) * idf]);
  }
  scored.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return scored.slice(0, max).map(([w]) => w);
}
