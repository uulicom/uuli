// How the user writes, measured per register on the Mac with no AI (sentence length, openings,
// punctuation, emoji, capitals), as counts in plain lines for drafts and the guide. Counts only:
// which words are theirs, and what they never do, is for the guide's own AI call to say from the
// sample of their lines it is sent.
import { EM_DASH } from '../no-dash.ts';
import { REGISTERS, REGISTER_LABEL, type Register } from './register.ts';

export interface StyleMeasures {
  pieces: number;
  words: number;
  /** Mean words per sentence. */
  sentenceWords: number;
  /** Share of sentences of six words or fewer. */
  shortSentences: number;
  /** Median words per piece. */
  pieceWords: number;
  /** The words they open with, lowercased, with the share of pieces that open that way. */
  openers: { text: string; share: number }[];
  /** How pieces end, as shares of all pieces. */
  endings: {
    full: number;
    exclaim: number;
    question: number;
    ellipsis: number;
    emoji: number;
    none: number;
  };
  /** Marks per 100 words. */
  per100: {
    commas: number;
    exclaims: number;
    questions: number;
    ellipses: number;
    semicolons: number;
    colons: number;
    dashes: number;
    emDashes: number;
    parens: number;
  };
  /** Share of pieces with any emoji, and the ones they use most. */
  emoji: number;
  topEmoji: string[];
  /** Share of pieces with an exclamation mark. */
  exclaim: number;
  /** Share of pieces that start with a lowercase letter. */
  lowerStart: number;
  /** Share of pieces with letters that are all lowercase. */
  allLower: number;
  /** Of every "I" they write on its own, the share written "i". */
  lowerI: number;
  /** Share of pieces with list lines (- item, 1. item). */
  lists: number;
}

export interface StyleProfile {
  at: string;
  registers: Partial<Record<Register, StyleMeasures>>;
}

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const EMOJI = /\p{Extended_Pictographic}/gu;
const EN_OR_SPACED_DASH = new RegExp(`${String.fromCharCode(0x2013)}| - | -- `, 'g');

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const share = (n: number, of: number) => (of > 0 ? round(n / of) : 0);
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => (s.match(WORD) ?? []).length > 0);
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const norm = (w: string) => w.toLowerCase().replace(/’/g, "'");

/** How one set of pieces (one register) is written. */
export function measure(texts: string[]): StyleMeasures {
  const pieces = texts.map((t) => t.trim()).filter(Boolean);
  let words = 0;
  let sentences = 0;
  let sentenceWords = 0;
  let short = 0;
  const perPiece: number[] = [];
  const openers = new Map<string, number>();
  const endings = { full: 0, exclaim: 0, question: 0, ellipsis: 0, emoji: 0, none: 0 };
  const marks = {
    commas: 0,
    exclaims: 0,
    questions: 0,
    ellipses: 0,
    semicolons: 0,
    colons: 0,
    dashes: 0,
    emDashes: 0,
    parens: 0
  };
  const emojiCount = new Map<string, number>();
  let withEmoji = 0;
  let withExclaim = 0;
  let lowerStart = 0;
  let allLower = 0;
  let lettered = 0;
  let iLower = 0;
  let iAll = 0;
  let lists = 0;
  for (const p of pieces) {
    const w = p.match(WORD) ?? [];
    words += w.length;
    perPiece.push(w.length);
    for (const s of sentencesOf(p)) {
      const n = (s.match(WORD) ?? []).length;
      sentences++;
      sentenceWords += n;
      if (n <= 6) short++;
    }
    const first = w[0] ? norm(w[0]) : '';
    if (first) openers.set(first, (openers.get(first) ?? 0) + 1);
    const end = p.replace(/\s+$/, '');
    if (/\p{Extended_Pictographic}️?$/u.test(end)) endings.emoji++;
    else if (/(\.\.\.|…)$/.test(end)) endings.ellipsis++;
    else if (/!$/.test(end)) endings.exclaim++;
    else if (/\?$/.test(end)) endings.question++;
    else if (/\.$/.test(end)) endings.full++;
    else endings.none++;
    marks.commas += count(p, /,/g);
    marks.exclaims += count(p, /!/g);
    marks.questions += count(p, /\?/g);
    marks.ellipses += count(p, /\.\.\.|…/g);
    marks.semicolons += count(p, /;/g);
    marks.colons += count(p, /:(?!\/\/)/g);
    marks.emDashes += count(p, EM_DASH);
    marks.dashes += count(p, EN_OR_SPACED_DASH);
    marks.parens += count(p, /\(/g);
    const emo = p.match(EMOJI) ?? [];
    if (emo.length) withEmoji++;
    for (const e of emo) emojiCount.set(e, (emojiCount.get(e) ?? 0) + 1);
    if (p.includes('!')) withExclaim++;
    const letter = p.match(/\p{L}/u)?.[0];
    if (letter) {
      lettered++;
      if (letter === letter.toLowerCase() && letter !== letter.toUpperCase()) lowerStart++;
      const letters = p.replace(/[^\p{L}]/gu, '');
      if (letters.length >= 3 && letters === letters.toLowerCase()) allLower++;
    }
    // "I", "I'm", "I'll", "I'd", "I've": written with a small i or a capital.
    for (const x of w) {
      if (/^[iI](?:['’](?:m|ll|d|ve))?$/.test(x)) {
        iAll++;
        if (x[0] === 'i') iLower++;
      }
    }
    if (/^\s*(?:[-*•]|\d+[.)])\s+\S/m.test(p) && p.includes('\n')) lists++;
  }
  const n = pieces.length;
  const per100 = Object.fromEntries(
    Object.entries(marks).map(([k, v]) => [k, words ? round((v * 100) / words, 1) : 0])
  ) as StyleMeasures['per100'];
  const m: StyleMeasures = {
    pieces: n,
    words,
    sentenceWords: sentences ? round(sentenceWords / sentences, 1) : 0,
    shortSentences: share(short, sentences),
    pieceWords: median(perPiece),
    openers: [...openers]
      .filter(([, c]) => c >= 2 && c / Math.max(n, 1) >= 0.03)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([text, c]) => ({ text, share: share(c, n) })),
    endings: {
      full: share(endings.full, n),
      exclaim: share(endings.exclaim, n),
      question: share(endings.question, n),
      ellipsis: share(endings.ellipsis, n),
      emoji: share(endings.emoji, n),
      none: share(endings.none, n)
    },
    per100,
    emoji: share(withEmoji, n),
    topEmoji: [...emojiCount]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([e]) => e),
    exclaim: share(withExclaim, n),
    lowerStart: share(lowerStart, lettered),
    allLower: share(allLower, lettered),
    lowerI: iAll ? share(iLower, iAll) : 0,
    lists: share(lists, n)
  };
  return m;
}

/** The profile: one set of measures per register with at least four pieces. */
export function profileOf(pieces: { register: string; text: string }[]): StyleProfile {
  const registers: StyleProfile['registers'] = {};
  for (const r of REGISTERS) {
    const texts = pieces.filter((p) => p.register === r).map((p) => p.text);
    if (texts.length >= 4) registers[r] = measure(texts);
  }
  return { at: new Date().toISOString(), registers };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const inN = (x: number) =>
  x >= 0.95
    ? 'almost always'
    : x >= 0.5
      ? `in ${pct(x)} of pieces`
      : x >= 0.1
        ? `about 1 in ${Math.round(1 / x)}`
        : x > 0
          ? 'rarely'
          : 'never';

/** The measures as a few plain lines, for the drafting prompt and the voice guide. */
export function describeStyle(m: StyleMeasures, register: Register): string {
  const lines: string[] = [];
  lines.push(
    `${REGISTER_LABEL[register]} (measured on ${m.pieces} of their pieces): about ${m.sentenceWords} words a sentence, ${pct(m.shortSentences)} of sentences six words or fewer; a typical ${register === 'texting' || register === 'team-chat' ? 'message' : 'passage (part of a longer piece)'} is ${m.pieceWords} words.`
  );
  if (m.openers.length)
    lines.push(`Opens with: ${m.openers.map((o) => `"${o.text}" (${pct(o.share)})`).join(', ')}.`);
  const e = m.endings;
  const ends = [
    ['a full stop', e.full],
    ['no punctuation', e.none],
    ['an exclamation mark', e.exclaim],
    ['a question mark', e.question],
    ['an emoji', e.emoji],
    ['an ellipsis', e.ellipsis]
  ]
    .filter(([, v]) => (v as number) >= 0.05)
    .sort((a, b) => (b[1] as number) - (a[1] as number))
    .map(([k, v]) => `${k} ${pct(v as number)}`);
  if (ends.length) lines.push(`Ends with ${ends.join(', ')}.`);
  const caps: string[] = [];
  if (m.lowerStart >= 0.2) caps.push(`starts lowercase in ${pct(m.lowerStart)} of pieces`);
  else caps.push('starts with a capital');
  if (m.allLower >= 0.2) caps.push(`writes all in lowercase ${pct(m.allLower)} of the time`);
  if (m.lowerI >= 0.3) caps.push(`writes "i" for "I" ${pct(m.lowerI)} of the time`);
  lines.push(`Capitals: ${caps.join('; ')}.`);
  lines.push(
    `Emoji ${inN(m.emoji)}${m.topEmoji.length ? ` (${m.topEmoji.join(' ')})` : ''}; exclamation marks ${inN(m.exclaim)}.`
  );
  const p = m.per100;
  lines.push(
    `Per 100 words: ${p.commas} commas, ${p.questions} question marks, ${p.ellipses} ellipses, ${p.colons} colons, ${p.semicolons} semicolons, ${p.dashes} dashes, ${p.emDashes} em-dashes, ${p.parens} brackets.`
  );
  if (m.lists >= 0.1) lines.push(`Uses list lines in ${pct(m.lists)} of pieces.`);
  return lines.join('\n');
}
