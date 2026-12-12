// What recall gathered, sent, cut and held for one question, for a chat turn's debug trace
// (`chat/debug.ts`). Built from what `recall` already decided; it changes nothing that is sent.
import type {
  CutLine,
  CutWhy,
  HeldLine,
  Pool,
  PoolTrace,
  SectionTrace,
  TraceLine,
  Why
} from '#lib/chats/turn-trace.ts';
import { HEADINGS, roomOf, sectionOf } from './prompt.ts';
import type { Fenced } from './prompt.ts';

/** What recall's trace reads of a line. */
export interface TracedCandidate {
  n?: number;
  text: string;
  cite: string;
  refs?: string[];
  at?: string;
  label?: string;
  theirs?: Fenced[];
  part?: Exclude<Pool, 'rest'>;
  why?: Why;
}

/** One budget as `pack` filled it. */
export interface Filled<C> {
  pool: Pool;
  budget: number;
  packed: C[];
  cut: { line: C; why: CutWhy }[];
}

export interface RecallTrace {
  pools: PoolTrace[];
  sections: SectionTrace[];
  cut: CutLine[];
  held: HeldLine[];
}

const poolOf = (c: TracedCandidate): Pool => c.part ?? 'rest';

const ORDER: Why = { kind: 'order' };

function traced(c: TracedCandidate): TraceLine {
  const section = sectionOf(c.cite);
  return {
    ...(c.n !== undefined ? { n: c.n } : {}),
    text: c.text,
    cite: c.cite,
    ...(c.refs?.length ? { refs: c.refs } : {}),
    ...(c.at ? { at: c.at } : {}),
    ...(c.label ? { label: c.label } : {}),
    section,
    pool: poolOf(c),
    why: c.why ?? ORDER
  };
}

/**
 * The trace of one recall: each budget's fill, each section in send order with its lines, what
 * was cut and why, and what the gate held. `sent` is the evidence in the order it goes; a line a
 * budget packed that is not in it was taken off after packing (a working-set repeat, or a list
 * heading whose items all fell).
 */
export function traceRecall<C extends TracedCandidate>(r: {
  sent: C[];
  fills: Filled<C>[];
  repeats: C[];
  /** Lines a pool's source never read, past its read cap. */
  unread: Partial<Record<Pool, number>>;
  held: { text: string; category: string; n?: number; cite?: string; standIn?: string }[];
}): RecallTrace {
  const sentSet = new Set(r.sent);
  const workingCites = new Set(r.sent.filter((c) => c.part === 'working').map((c) => c.cite));
  const cut: CutLine[] = [];
  const say = (line: C, why: CutWhy) =>
    cut.push({
      text: line.text,
      section: sectionOf(line.cite),
      why,
      cite: line.cite,
      ...(line.n !== undefined ? { n: line.n } : {})
    });
  for (const f of r.fills) {
    for (const { line, why } of f.cut) say(line, why);
    for (const line of f.packed)
      if (!sentSet.has(line))
        say(
          line,
          workingCites.has(line.cite) && line.part !== 'working' ? 'working-repeat' : 'budget'
        );
  }
  for (const line of r.repeats) say(line, 'repeat');
  const pools: PoolTrace[] = r.fills.map((f) => {
    const sent = r.sent.filter((c) => poolOf(c) === f.pool);
    const unread = r.unread[f.pool] ?? 0;
    return {
      pool: f.pool,
      budget: f.budget,
      chars: sent.reduce((n, c) => n + roomOf(c), 0),
      found: f.packed.length + f.cut.length,
      sent: sent.length,
      ...(unread ? { unread } : {})
    };
  });
  const budgetOf = new Map(r.fills.map((f) => [f.pool, f.budget]));
  const bySection = new Map<string, C[]>();
  for (const c of r.sent) {
    const s = sectionOf(c.cite);
    bySection.set(s, [...(bySection.get(s) ?? []), c]);
  }
  const cutIn = (s: string) => cut.filter((c) => c.section === s).length;
  const sections: SectionTrace[] = [...bySection].map(([section, lines]) => {
    const counts = new Map<Pool, number>();
    for (const l of lines) counts.set(poolOf(l), (counts.get(poolOf(l)) ?? 0) + 1);
    const pool = [...counts].sort((a, b) => b[1] - a[1])[0][0];
    return {
      section,
      heading: HEADINGS[section as keyof typeof HEADINGS],
      pool,
      budget: budgetOf.get(pool) ?? 0,
      chars: lines.reduce((n, c) => n + roomOf(c), 0),
      found: lines.length + cutIn(section),
      sent: lines.length,
      lines: lines.map(traced)
    };
  });
  const held: HeldLine[] = r.held.map((h) => ({
    ...(h.n !== undefined ? { n: h.n } : {}),
    text: h.text,
    section: h.cite ? sectionOf(h.cite) : 'list',
    category: h.category,
    went: h.standIn ? 'stand-in' : 'left out',
    ...(h.standIn ? { standIn: h.standIn } : {})
  }));
  return { pools, sections, cut, held };
}
