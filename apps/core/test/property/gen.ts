// The seeded generator every property test and the "say it any way" eval draw from, with no
// dependency: the same seed gives the same cases on every machine, and a failing case names its
// seed so it can be run again alone. Every word here is invented (hard rule 7).
import {
  CHANGE_CALLERS,
  CHANGE_KINDS,
  ITEM_ANSWERS,
  ITEM_STATUSES,
  READER_GROUPS,
  SAID_WHERE,
  WORDS_FROM,
  type ConsentInput,
  type ItemChange,
  type ItemState,
  type RuleAnswers,
  type WordsFrom
} from '@uuli/contract';

/** A seeded source of choices. */
export interface Rng {
  readonly seed: number;
  /** A number from 0 up to, not including, 1. */
  next(): number;
  /** A whole number from `lo` to `hi`, both included. */
  int(lo: number, hi: number): number;
  pick<T>(from: readonly T[]): T;
  /** `n` different entries, in a random order. */
  pickN<T>(from: readonly T[], n: number): T[];
  shuffle<T>(from: readonly T[]): T[];
  chance(p: number): boolean;
  /** A new generator whose choices do not move this one's, for one named part. */
  fork(name: string): Rng;
}

/** A 32-bit seed from any text, so a name or a date can seed a run. */
export function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32: small, fast and the same everywhere. */
export function rng(seed: number): Rng {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const self: Rng = {
    seed,
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (from) => {
      if (!from.length) throw new Error('Nothing to pick from');
      return from[Math.floor(next() * from.length)];
    },
    shuffle: (from) => {
      const out = [...from];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
    pickN: (from, n) => self.shuffle(from).slice(0, Math.min(n, from.length)),
    chance: (p) => next() < p,
    fork: (name) => rng(seedOf(`${seed}:${name}`))
  };
  return self;
}

/** A seed for a fresh run: the time, so two runs never share one unless asked. */
export const freshSeed = (): number => seedOf(new Date().toISOString() + Math.random());

/** A property that failed, with the seed and the case, so it can be run again alone. */
export class PropertyFailed extends Error {
  readonly seed: number;
  readonly index: number;
  readonly input: unknown;
  readonly why: string;
  constructor(seed: number, index: number, input: unknown, why: string) {
    super(
      `Property failed at case ${index} of seed ${seed}: ${why}\n${JSON.stringify(input, null, 1)}`
    );
    this.seed = seed;
    this.index = index;
    this.input = input;
    this.why = why;
  }
}

/**
 * Runs `property` on `runs` inputs drawn by `gen` from `seed`. The property returns true, or a
 * reason it failed, or throws. The first failure throws `PropertyFailed` naming the seed and case.
 */
export async function forAll<T>(
  seed: number,
  runs: number,
  gen: (r: Rng, index: number) => T,
  property: (input: T, index: number) => boolean | string | Promise<boolean | string>
): Promise<void> {
  const r = rng(seed);
  for (let i = 0; i < runs; i++) {
    const input = gen(r.fork(String(i)), i);
    let got: boolean | string;
    try {
      got = await property(input, i);
    } catch (e) {
      throw new PropertyFailed(seed, i, input, e instanceof Error ? e.message : String(e));
    }
    if (got !== true) throw new PropertyFailed(seed, i, input, got || 'returned false');
  }
}

/**
 * The 95% Wilson range of `k` passes in `n`, as `tools/blind/run.ts` gives it: the low and high
 * rate, 0 to 1. With no tries the range is all of it.
 */
export function wilson(
  k: number,
  n: number,
  z = 1.96
): { rate: number; low: number; high: number } {
  if (!n) return { rate: 0, low: 0, high: 1 };
  const p = k / n;
  const d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { rate: p, low: Math.max(0, mid - half), high: Math.min(1, mid + half) };
}

// ---------------------------------------------------------------------------------------------
// Wording: a pool any gate must not read meaning into. Invented lines in several languages and
// registers, and strings with no meaning at all.

/** Invented lines a person might type, in several languages and registers. None asks anything in particular. */
export const WORDING_POOL: readonly string[] = [
  'leave the varnish job with me',
  "sorted, that one's on me now",
  "j'ai réglé ça hier soir",
  'ya lo hice, no te preocupes',
  'haan yaar main kar dunga kal tak',
  'nah mate, not doing that one',
  'can u shift it to thurs pls',
  'cheers, chuck it on the list',
  'keep it hush from the work lot',
  'no lo compartas con nadie del trabajo',
  "ne le dis pas à Hal s'il te plaît",
  'pls dont let my ai see the rent stuff',
  'teh delivery got moved to firday',
  'righto, consider it done',
  'bilkul, Friday tak ho jayega',
  'i reckon ill get to it arvo',
  'maybe, let me have a think first',
  '"tick it off" is what she wrote, not me'
];

/** A string of random letters and spaces: no language at all. */
export function noiseText(r: Rng, words = r.int(2, 8)): string {
  const letters = 'abcdefghijklmnopqrstuvwxyzéñüç';
  return Array.from({ length: words }, () =>
    Array.from({ length: r.int(1, 9) }, () => letters[r.int(0, letters.length - 1)]).join('')
  ).join(' ');
}

/** One wording: from the pool, or noise, or the two run together. */
export function anyWording(r: Rng): string {
  const roll = r.next();
  if (roll < 0.5) return r.pick(WORDING_POOL);
  if (roll < 0.75) return noiseText(r);
  return `${r.pick(WORDING_POOL)} ${noiseText(r, 3)}`;
}

/** A span of `text` (whole words), or a span that is not in it, for a `because`. */
export function spanOf(r: Rng, text: string): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const from = r.int(0, words.length - 1);
  return words.slice(from, r.int(from + 1, words.length)).join(' ');
}

/** A word of four letters or more: what the consent gate counts as carrying meaning by shape. */
const LONG = /[\p{L}\p{N}]{4,}/u;

/**
 * A line the user typed and a span of it a `because` may rest on: at least three words with a long
 * one among them, or every word when they typed fewer (`foundIn` in `live/consent.ts`). A line with
 * no such span gets a wording from the pool added, so every typed case has one.
 */
export function askedSpanOf(r: Rng, typed: string): { typed: string; because: string } {
  const words = typed.split(/\s+/).filter(Boolean);
  if (words.length && words.length < 3) return { typed, because: words.join(' ') };
  for (let tries = 0; tries < 20; tries++) {
    const from = r.int(0, Math.max(0, words.length - 3));
    const span = words.slice(from, r.int(from + 3, words.length));
    if (span.length >= 3 && span.some((w) => LONG.test(w)))
      return { typed, because: span.join(' ') };
  }
  return askedSpanOf(r, `${typed} ${r.pick(WORDING_POOL)}`);
}

// ---------------------------------------------------------------------------------------------
// The contract's shapes, drawn at random, for the gate, item and rule property tests.

const NAMES = ['Hal Brennan', 'Owen Marsh', 'Dina Arden', 'Rafi Sato', 'June Ebbs'] as const;
const TITLES = [
  'Re-varnish the oak sideboard',
  'Send Dina the quote for the chairs',
  'Order more hide glue',
  'Book the vet check-up',
  'Pick up the linseed paint'
] as const;

/** A due as the contract keeps it, or none: a day, or an instant on a day, near 17 Nov 2026. */
export function genDue(r: Rng): ItemState['due'] {
  if (r.chance(0.3)) return null;
  const day = `2026-11-${String(r.int(16, 30)).padStart(2, '0')}`;
  return r.chance(0.5)
    ? { day: day as never }
    : { at: `${day}T${String(r.int(7, 20)).padStart(2, '0')}:${r.pick(['00', '30'])}:00.000Z` };
}

export function genItemState(r: Rng): ItemState {
  return {
    holder: r.chance(0.6) ? 'you' : r.pick(NAMES),
    answer: r.pick(ITEM_ANSWERS),
    status: r.pick(ITEM_STATUSES),
    due: genDue(r),
    title: r.pick(TITLES)
  };
}

/** One change: some of the five fields, on an item of `ids` or a new one. */
export function genItemChange(r: Rng, ids: readonly string[], typed = anyWording(r)): ItemChange {
  const all = genItemState(r);
  const keys = r.pickN(Object.keys(all) as (keyof ItemState)[], r.int(1, 3));
  const after = Object.fromEntries(keys.map((k) => [k, all[k]])) as Partial<ItemState>;
  return {
    item: ids.length && r.chance(0.8) ? r.pick(ids) : 'new',
    after,
    because: spanOf(r, typed)
  };
}

export function genRuleAnswers(r: Rng): RuleAnswers {
  return {
    what: r.pick(['the rent arrears', "Dina's operation", 'the Lowther job offer', 'my therapy']),
    people: {
      keptFrom: r.pickN(NAMES, r.int(0, 2)),
      groups: r.pickN(READER_GROUPS, r.int(0, 2)),
      mayKnow: r.pickN(NAMES, r.int(0, 1))
    },
    ...(r.chance(0.3) ? { standIn: r.pick(['a family thing', 'a work matter']) } : {})
  };
}

/** Where a `because` comes from, as the consent property test draws it. */
export interface ConsentCase {
  input: ConsentInput;
  /** Where the words in `because` came from. */
  from: WordsFrom;
}

/**
 * One call to the consent gate. `typed` is drawn from the wording pool; `because` is a span of it
 * when `from` is typed, else words the user did not type (quoted, fenced or none).
 */
export function genConsentCase(r: Rng): ConsentCase {
  const from = r.pick(WORDS_FROM);
  const asked = askedSpanOf(r, anyWording(r));
  const typed = asked.typed;
  const elsewhere = anyWording(r);
  const because =
    from === 'typed'
      ? asked.because
      : from === 'none'
        ? undefined
        : `${elsewhere} ${noiseText(r, 2)}`;
  return {
    from,
    input: {
      caller: r.pick(CHANGE_CALLERS),
      kind: r.pick(CHANGE_KINDS),
      tool: r.pick(['change_item', 'add_item', 'make_rule', 'move_event', 'write_file']),
      typed,
      undoable: r.chance(0.85),
      loosens: r.chance(0.2),
      othersRead: r.chance(0.3),
      ...(because !== undefined ? { because } : {}),
      ...(r.chance(0.8) ? { said: r.pick(SAID_WHERE) } : {}),
      ...(r.chance(0.05)
        ? { forbidden: r.pick(['outside-folders', 'permanent-delete', 'send'] as const) }
        : {}),
      ...(r.chance(0.05) ? { switchOff: true } : {})
    }
  };
}
