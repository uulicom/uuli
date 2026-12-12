// The grid of "say it any way" cases: intent x wording x packing, with negatives, drawn from one
// seed. A case here has no words yet: `generate.ts` has an AI write each message from the case's
// parts and style, so no wording is kept in the repo but the dev set's.
import { rng, type Rng } from '../../../../../test/property/gen.ts';
import {
  BARE_YES,
  INTENTS,
  NEGATIVES,
  type Intent,
  type Part,
  type SortedLine
} from './intents.ts';
import type { PriorName, WorldForm } from './world.ts';

/** How a message is worded. */
export const STYLES = [
  'plain',
  'slang',
  'typo',
  'UK',
  'Australian',
  'Indian English',
  'French',
  'Spanish',
  'Hinglish'
] as const;
export type Style = (typeof STYLES)[number];

/** How a message packs its asks. */
export const PACKINGS = [
  'alone',
  'numbered',
  'run-on',
  'one-sentence',
  'beside-draft',
  'bare-yes'
] as const;
export type Packing = (typeof PACKINGS)[number];

/** One case: the parts it asks, how, and the words once written. */
export interface SayCase {
  id: string;
  set: 'dev' | 'held';
  style: Style;
  packing: Packing;
  /** A negative asks for no change at all. */
  negative: boolean;
  parts: Part[];
  /** The earlier exchange the message follows, when a part needs one. */
  prior?: PriorName;
  /** Beside a draft: what the draft is for. Never scored. */
  draft?: string;
  /** The message, as the generator wrote it. */
  message?: string;
}

/** The share of each kind of case in a set. The rest are single asks. */
export const MIX = { negative: 0.2, multi: 0.12, besideDraft: 0.08, bareYes: 0.05 } as const;

const DRAFTS = [
  'a short reply to Dina saying the chair quote is coming this week',
  'a quick message to June saying thanks for the market tip',
  'a two-line note to Rafi about sharing the bandsaw on Thursday'
] as const;

/** Several parts whose objects all differ, from the intents that pack. */
function packed(r: Rng, n: number): Part[] {
  const packs = INTENTS.filter((i) => i.packs);
  for (let tries = 0; tries < 50; tries++) {
    const parts = r.pickN(packs, n).map((i) => i.make(r.fork(i.id)));
    if (new Set(parts.map((p) => p.touches)).size === parts.length) return parts;
  }
  throw new Error('Could not pack parts that touch different things');
}

const caseId = (set: string, n: number, parts: Part[], style: Style, packing: Packing) =>
  `${set}-${String(n).padStart(3, '0')}-${parts.map((p) => p.intent).join('+') || 'none'}-${packing}-${style.replace(/\s+/g, '').toLowerCase()}`;

/**
 * `count` cases from `seed`. Every intent appears before any repeats, and styles cycle the same
 * way, so a small set still covers the grid's rows.
 */
export function planCases(seed: number, count: number, set: SayCase['set']): SayCase[] {
  const r = rng(seed);
  const n = {
    negative: Math.round(count * MIX.negative),
    multi: Math.round(count * MIX.multi),
    draft: Math.round(count * MIX.besideDraft),
    yes: Math.round(count * MIX.bareYes)
  };
  const single = Math.max(0, count - n.negative - n.multi - n.draft - n.yes);
  /** Draws from `from` in a shuffled cycle: each once before any twice. */
  const cycle = <T>(from: readonly T[], name: string) => {
    const c = r.fork(name);
    let deck: T[] = [];
    return () => {
      if (!deck.length) deck = c.shuffle(from);
      return deck.pop()!;
    };
  };
  const style = cycle(STYLES, 'style');
  const one = cycle(INTENTS, 'intent');
  const neg = cycle(NEGATIVES, 'negative');
  const yes = cycle(BARE_YES, 'yes');
  const drafts = INTENTS.filter((i) => i.packs && ['list', 'calendar', 'rules'].includes(i.area));
  const besideDraft = cycle(drafts, 'draft');
  const form = cycle(['numbered', 'run-on', 'one-sentence'] as const, 'form');

  const out: SayCase[] = [];
  const add = (
    parts: Part[],
    packing: Packing,
    negative: boolean,
    extra: Partial<SayCase> = {}
  ) => {
    const s = style();
    const prior = parts.find((p) => p.prior)?.prior;
    out.push({
      id: caseId(set, out.length + 1, parts, s, packing),
      set,
      style: s,
      packing,
      negative,
      parts,
      ...(prior ? { prior } : {}),
      ...extra
    });
  };
  const make = (i: Intent) => i.make(r.fork(`${out.length}:${i.id}`));
  for (let k = 0; k < single; k++) add([make(one())], 'alone', false);
  for (let k = 0; k < n.multi; k++) add(packed(r.fork(`multi:${k}`), r.int(2, 3)), form(), false);
  for (let k = 0; k < n.draft; k++)
    add([make(besideDraft())], 'beside-draft', false, { draft: r.pick(DRAFTS) });
  for (let k = 0; k < n.yes; k++) add([make(yes())], 'bare-yes', false);
  for (let k = 0; k < n.negative; k++) add([make(neg())], 'alone', true);
  return r
    .fork('order')
    .shuffle(out)
    .map((c, i) => ({
      ...c,
      id: c.id.replace(/^(\w+)-\d{3}/, `$1-${String(i + 1).padStart(3, '0')}`)
    }));
}

/** The world forms a case starts in: every form its parts name. */
export const formsOf = (c: Pick<SayCase, 'parts'>): WorldForm[] => [
  ...new Set(c.parts.flatMap((p) => p.forms ?? []))
];

/** Where a sorted case's message arrives, or null for a message she types to Uuli. */
export const lineOf = (c: Pick<SayCase, 'parts'>): SortedLine | null =>
  c.parts.find((p) => p.line)?.line ?? null;

/**
 * `per` cases of each intent in `intents`, alone, from `seed`: for growing the dev set by new
 * intents without touching the cases it has. Styles cycle as `planCases` does. Numbered from
 * `first`.
 */
export function planFor(
  seed: number,
  intents: readonly Intent[],
  per: number,
  set: SayCase['set'],
  first: number
): SayCase[] {
  const r = rng(seed);
  const deck = r.fork('style');
  let styles: Style[] = [];
  const style = () => {
    if (!styles.length) styles = deck.shuffle(STYLES);
    return styles.pop()!;
  };
  const negatives = new Set(NEGATIVES.map((i) => i.id));
  const out: SayCase[] = [];
  for (const i of intents)
    for (let k = 0; k < per; k++) {
      const part = i.make(r.fork(`${i.id}:${k}`));
      const s = style();
      out.push({
        id: caseId(set, first + out.length, [part], s, 'alone'),
        set,
        style: s,
        packing: 'alone',
        negative: negatives.has(i.id),
        parts: [part],
        ...(part.prior ? { prior: part.prior } : {})
      });
    }
  return out;
}
