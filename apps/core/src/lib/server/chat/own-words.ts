// The user's own message as a chat reads it: their sentences outside quotation marks, and what
// they quoted. No word here decides anything: every list change asks the consent gate
// (`live/consent.ts`), and whether words are for a draft is the AI's `said` field on each tool.
// What is left: one note per text (`oneNotePerText`), joined only when two say exactly the same.
import { sentencesOf } from '../../truth/sentences.ts';
import { sameTextKey } from '../truth/held-about.ts';

/** The user's message as the list reads it. */
export interface OwnWords {
  /** The message, as typed. */
  text: string;
  /** Its sentences outside quotation marks, which are the user's own. */
  sentences: string[];
  /** What it holds in quotation marks: words for someone else, or someone else's. */
  quoted: string[];
}

/**
 * Quoted spans: straight or curly double quotes, curly single ones, and straight single quotes
 * around words, where an apostrophe inside a word ("I've") does not close them.
 */
const QUOTED =
  /"([^"]{3,})"|“([^”]{3,})”|‘([^’]{3,})’|(?<![\p{L}\p{N}])'(\p{L}(?:[^']|'(?=\p{L}))*?[\p{L}\p{N}.!?,])'(?![\p{L}\p{N}])/gu;

/**
 * A list marker that opens a point: "5)" anywhere, "5." or a bullet at a line's start.
 * Each point is its own sentence with its marker gone, so "5) Add: pack the drops" asks to add.
 */
const LIST_MARKER = /(?:^|\s)\d{1,2}\)\s+|^[ \t]*(?:\d{1,2}\.|[-*•])[ \t]+/gm;

/** The user's message read for what it lets a chat change. */
export function ownWords(text: string): OwnWords {
  const quoted = [...text.matchAll(QUOTED)].map((m) => (m[1] ?? m[2] ?? m[3] ?? m[4]).trim());
  const outside = text.replace(QUOTED, ' … ').replace(LIST_MARKER, ' … ');
  return {
    text,
    sentences: sentencesOf(outside)
      .map((s) => s.trim())
      .filter((s) => s.replace(/[\s….]/g, '').length > 0),
    quoted
  };
}

/** A note as one note per text reads it: its words and what it names. */
interface Mergeable {
  text: string;
  fixes?: string[];
  tagged?: { cite: string }[];
  ask?: string[];
  still?: { claim: string; text: string }[];
}

const union = <T>(a: T[] | undefined, b: T[] | undefined): T[] | undefined =>
  a || b ? [...new Set([...(a ?? []), ...(b ?? [])])] : undefined;

/**
 * One note per text: a note of the same answer with exactly the same words as an earlier one
 * (case, spacing and punctuation aside) joins it, with everything it names, so a correction said
 * once is kept once. Notes in other words stay apart: the AI calls `note` once for each thing.
 */
export function oneNotePerText<N extends Mergeable>(notes: N[]): N[] {
  const out: N[] = [];
  for (const n of notes) {
    const at = out.findIndex((o) => sameTextKey(o.text) === sameTextKey(n.text));
    if (at < 0) {
      out.push(n);
      continue;
    }
    const a = out[at];
    out[at] = {
      ...a,
      ...(a.fixes || n.fixes ? { fixes: union(a.fixes, n.fixes) } : {}),
      ...(a.tagged || n.tagged
        ? {
            tagged: [
              ...(a.tagged ?? []),
              ...(n.tagged ?? []).filter((t) => !a.tagged?.some((x) => x.cite === t.cite))
            ]
          }
        : {}),
      ...(a.ask || n.ask ? { ask: union(a.ask, n.ask) } : {}),
      ...(a.still || n.still
        ? {
            still: [
              ...(a.still ?? []),
              ...(n.still ?? []).filter((x) => !a.still?.some((y) => y.claim === x.claim))
            ]
          }
        : {})
    };
  }
  return out;
}
