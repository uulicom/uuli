// Recall's word-for-word lines: the passages nearest the question in meaning and those holding its
// words, each once, with where it came from, when, and who wrote it. Each goes to the gate as a
// passage part: the user's own words as they are, anyone else's fenced where the exit allows, every
// name inside as written. Decision: docs/decisions/2026-12-01_uuli-keeps-the-full-text.md.
import type { Memory, PassageHit } from '@uuli/memory';
import { embedderName } from '@uuli/models';
import { tokenize } from '@uuli/topics';
import { passageJudged, type Gate } from '../gate/index.ts';
import { byUser, passagePart, writerOf } from '../passages/part.ts';
import type { PassagePart } from '../gate/types.ts';
import { notTheirs } from './not-theirs.ts';
import { cite } from './prompt.ts';

/** The most passages recall gathers before the gate and the budget. */
export const PASSAGES_GATHERED = 14;
/** The most characters of one passage in a line. */
export const PASSAGE_LINE_CHARS = 700;

/** One passage as recall sends it, with the line the budget and the gate's first look read. */
export interface PassageLine {
  /** The line as the AI reads it, the words inline: what the budget counts. */
  text: string;
  whole: string;
  cite: string;
  label?: string;
  at?: string;
  handles?: string[];
  passage: PassagePart;
  /**
   * `passage:<id>`: a chat keeps it in its working set when an answer used the line, so the next
   * answer reads the same words again (a blind run, 7 Dec: a plan gave the operation's new time
   * from a sister's message, the next plan in the same chat "could not find" it).
   */
  refs: string[];
}

/** Meaning hits and word hits in turn, each passage once. */
function interleave(a: PassageHit[], b: PassageHit[], limit: number): PassageHit[] {
  const seen = new Set<string>();
  const out: PassageHit[] = [];
  for (let i = 0; i < Math.max(a.length, b.length) && out.length < limit; i++)
    for (const p of [a[i], b[i]])
      if (p && !seen.has(p.id) && out.length < limit) {
        seen.add(p.id);
        out.push(p);
      }
  return out;
}

/** How far under RELEVANT a passage may score and still come, when few clear it (multilingual). */
export const CROSS_LANGUAGE_SLACK = 0.06;
/** Fewer passages than this over the bar lets the closest ones just under it come. */
export const CROSS_LANGUAGE_FEW = 3;

/** Up to `RECENCY_LEAN` added to a passage's meaning score: all of it today, half at 90 days. */
export const RECENCY_LEAN = 0.04;
function recency(at: Date | null, now = Date.now()): number {
  if (!at) return 0;
  const days = Math.max(0, (now - at.getTime()) / 86_400_000);
  return RECENCY_LEAN * (90 / (90 + days));
}

/**
 * One passage as a line. The gate says who wrote it as the exit names people and fences its
 * words, whoever wrote them; the words keep every name as written.
 */
export function passageLine(
  p: Pick<PassageHit, 'id' | 'kind' | 'title' | 'text' | 'at' | 'from_me' | 'who'> &
    Partial<Pick<PassageHit, 'source' | 'url'>> & { aside?: string },
  max = PASSAGE_LINE_CHARS
): PassageLine {
  const passage = passagePart(p, max);
  return {
    text: `[${[passage.head, writerOf(passage)].filter(Boolean).join(' · ')}] ${passage.passage}`,
    // As the gate judges the passage when it seals it, so its verdict is read once.
    whole: passageJudged(passage),
    cite: cite('passage', p.id),
    ...(p.title ? { label: p.title } : {}),
    ...(p.at ? { at: new Date(p.at).toISOString() } : {}),
    ...(p.who ? { handles: [p.who] } : {}),
    passage,
    refs: [`passage:${p.id}`]
  };
}

/**
 * Whether a passage may go on this gate: the user's own always, others' only with `theirs` (the
 * exit lets their passages out), and a calendar title only where the gate carries calendar.
 */
export const maySend = (
  p: Pick<PassageHit, 'from_me' | 'kind'>,
  gate: Pick<Gate, 'calendar'>,
  theirs: boolean
): boolean => byUser(p) || (theirs && (p.kind !== 'event' || gate.calendar));

/** The passages for a question, nearest first. `theirs` false sends only the user's own words. */
export async function passageLines(
  mem: Memory,
  question: string,
  qvec: number[] | null,
  opts: {
    gate: Gate;
    theirs: boolean;
    relevant: number;
    direct?: PassageHit[];
    nearest?: PassageHit[];
  }
): Promise<PassageLine[]> {
  if (!question) return [];
  // Meaning first, with a light lean toward what is recent. With the multilingual model a question
  // in one language scores a little lower against text in another: when few passages clear the
  // bar, the closest few just under it come too.
  const slack = embedderName() === 'bge-small-en' ? 0 : CROSS_LANGUAGE_SLACK;
  const found = opts.nearest
    ? opts.nearest.filter((p) => p.score >= opts.relevant - slack)
    : qvec
      ? await mem.searchPassages(qvec, { limit: PASSAGES_GATHERED * 2, min: opts.relevant - slack })
      : [];
  const clear = found.filter((p) => p.score >= opts.relevant);
  const near =
    clear.length >= CROSS_LANGUAGE_FEW ? [] : found.filter((p) => p.score < opts.relevant);
  const meaning = [
    ...clear
      .map((p) => ({ p, rank: p.score + recency(p.at) }))
      .sort((a, b) => b.rank - a.rank)
      .slice(0, PASSAGES_GATHERED)
      .map((x) => x.p),
    ...near.sort((a, b) => b.score - a.score).slice(0, CROSS_LANGUAGE_FEW - clear.length)
  ];
  // Connected search already ranked word and meaning matches. Keep recall's multilingual fallback.
  const words = opts.direct ? [] : [...new Set(tokenize(question).filter((w) => w.length >= 4))];
  const matched =
    opts.direct ??
    (words.length ? await mem.matchPassages(words.join(' '), { limit: PASSAGES_GATHERED }) : []);
  const ranked = opts.direct
    ? interleave(matched, meaning, PASSAGES_GATHERED)
    : interleave(meaning, matched, PASSAGES_GATHERED);
  const sent = ranked.filter((p) => maySend(p, opts.gate, opts.theirs));
  // A message not theirs to act on says so beside its words, so no answer makes it their task.
  const aside = sent.some((p) => p.kind === 'message')
    ? await notTheirs(mem.db).catch(() => new Map<string, string>())
    : new Map<string, string>();
  return sent.map((p) => passageLine({ ...p, aside: aside.get(p.item) }));
}
