// Breaks for Uuli's own voice (2026-12-04, docs/decisions/2026-12-04_uuli-speaks-with-its-own-voice.md).
// Pocket TTS speaks in pieces of about 50 tokens, cut at punctuation. A long run with none is
// spoken as one piece, and over a long piece the model loses its place: it stutters, skips words
// or fades out (measured: 60 words unpunctuated came out 2.7 s shorter than the same words
// punctuated). So before speaking, a run longer than SOFT_RUN words is cut with a comma before
// a joining word, a run reaching HARD_RUN words is cut where it stands, and a line that ends
// without punctuation ends a sentence. Punctuated text passes unchanged.

export const SOFT_RUN = 8;
export const HARD_RUN = 18;

const JOINERS = new Set([
  'and',
  'but',
  'so',
  'because',
  'then',
  'which',
  'or',
  'while',
  'when',
  'if',
  'otherwise',
  'although',
  'though',
  'unless',
  'where'
]);

const CLOSERS = `'")\\]’”`;
const ENDS_PHRASE = new RegExp(`[.!?,;:…][${CLOSERS}]*$`);
const ENDS_SENTENCE = new RegExp(`[.!?…][${CLOSERS}]*$`);
const OPENERS = /^['"(‘“]+/;

/** `text` with breaks where a long run has none, as Uuli's own voice should read it. */
export function pace(text: string): string {
  const lines: string[] = [];
  for (const line of text.split(/\n+/)) {
    const words = line.split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const out: string[] = [];
    let run = 0;
    for (const w of words) {
      const bare = w.toLowerCase().replace(OPENERS, '');
      if (out.length && (run >= HARD_RUN || (run >= SOFT_RUN && JOINERS.has(bare)))) {
        if (!ENDS_PHRASE.test(out[out.length - 1])) out[out.length - 1] += ',';
        run = 0;
      }
      out.push(w);
      run = ENDS_PHRASE.test(w) ? 0 : run + 1;
    }
    const last = out[out.length - 1];
    if (!ENDS_SENTENCE.test(last)) out[out.length - 1] = last.replace(/[,;:]+$/, '') + '.';
    lines.push(out.join(' '));
  }
  return lines.join(' ');
}
