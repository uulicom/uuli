// What the rules held from an answer's background, as the answer may speak of it. A held line
// that bears on the question (in the time asked about, sharing a word the question means, or very
// near it by meaning) leaves as a stand-in (`gate/stand-ins.ts`): its kind and time, so a day the
// user's own rule holds something on is never read as empty. The rest is counted for the ledger
// and set aside (`Gate.aside`).
import { dateWords, type Withheld } from '@uuli/contract';
import { significantWords } from '@uuli/funnel';
import { embed, similarity } from '@uuli/models';
import { joinWithheld } from '../gate/match.ts';
import type { HeldKind } from '../gate/stand-ins.ts';
import type { PassagePart } from '../gate/types.ts';

/**
 * How near by meaning a held line must be to the question to bear on it with no word in common.
 * Higher than recall's own bar: the model puts most short lines about a day near any question
 * about one, and a hold said on every answer teaches the user to ignore it.
 */
export const HELD_NEAR = 0.7;

/** A held line as `heldMatters` reads it. */
export interface HeldRead {
  /** The words the gate judged. */
  text: string;
  category: string;
  /** In the time the question asks about (Coming up, the day asked about). */
  inTime?: boolean;
  vector?: number[] | null;
}

/** A word's stem, so "invoices" meets "invoice". */
const stem = (w: string) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w);

/**
 * Which held lines bear on the question: one in the time asked about, one that shares a word the
 * question means, or one within `HELD_NEAR` of its meaning. With no question vector, those by time
 * and words only.
 */
export async function heldMatters(
  held: readonly HeldRead[],
  question: string,
  qvec: number[] | null,
  signal?: AbortSignal
): Promise<boolean[]> {
  const asked = new Set(
    significantWords(question)
      .filter((w) => w.length >= 3)
      .map(stem)
  );
  const byWords = held.map(
    (h) => !!h.inTime || significantWords(h.text).some((w) => asked.has(stem(w)))
  );
  if (!qvec) return byWords;
  const need = held.flatMap((h, i) => (byWords[i] || h.vector ? [] : [i]));
  const fresh = need.length
    ? await embed(
        need.map((i) => held[i].text),
        { signal }
      )
    : [];
  const vectorOf = new Map(need.map((i, j) => [i, fresh[j]]));
  return held.map(
    (h, i) => byWords[i] || similarity(h.vector ?? vectorOf.get(i)!, qvec) >= HELD_NEAR
  );
}

/** The counts of the held lines that do not bear on the question, for `Gate.aside`. */
export const besides = (held: readonly HeldRead[], matters: readonly boolean[]): Withheld[] =>
  joinWithheld(held.flatMap((h, i) => (matters[i] ? [] : [{ category: h.category, count: 1 }])));

/** A held line as its stand-in needs it: where it came from, and its words. */
export interface HeldLine {
  cite: string;
  text: string;
  whole?: string;
  at?: string;
  passage?: PassagePart;
}

/**
 * What a held line's stand-in says (`gate.standIn`): its kind by where it came from, when it was
 * said or is, and the real words for the user's own screen. Nothing else of it leaves.
 */
export function standInOf(
  line: HeldLine,
  now: Date
): { kind: HeldKind; when?: string; real: string } {
  const p = line.passage;
  const head = p?.head?.toLowerCase() ?? '';
  const kind: HeldKind = p
    ? p.message
      ? 'message'
      : p.web || head.startsWith('page')
        ? 'page'
        : head.startsWith('mail')
          ? 'mail'
          : head.startsWith('calendar')
            ? 'appointment'
            : 'file'
    : /^(?:list|keeper|ahead:keeper):/.test(line.cite)
      ? 'list item'
      : /^(?:calendar|ahead:event|ahead:node):/.test(line.cite)
        ? 'appointment'
        : 'note';
  let when: string | undefined;
  try {
    when = line.at ? dateWords(line.at, now) : undefined;
  } catch {
    when = undefined;
  }
  const real = (p?.passage ?? line.whole ?? line.text).replace(/\s+/g, ' ').trim();
  return { kind, ...(when ? { when: kind === 'appointment' ? when : `from ${when}` } : {}), real };
}
