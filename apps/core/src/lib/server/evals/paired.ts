// The paired run's rule: the same context is asked `PAIRED_SAMPLES` times before and after a
// change, and a statement reads better or worse only when one side passes `PAIRED_K` more times.
// The rates below are exact, not simulated.

/** How many times each side's context is asked. `PAIRED_K` follows from this count. */
export const PAIRED_SAMPLES = 10;
/** The most statements one batch may read. Above it a false worse becomes too likely. */
export const PAIRED_MAX_FACTS = 60;
/** How often a batch of `PAIRED_MAX_FACTS` statements may read one worse when nothing changed. */
const FALSE_WORSE_BAR = 0.05;
/** How many more passes one side needs before a statement reads better or worse. */
export const PAIRED_K = pairedK(PAIRED_SAMPLES);

/** The smallest lead that keeps `PAIRED_MAX_FACTS` statements under the false-worse bar. */
export function pairedK(samples: number): number {
  for (let k = 1; k <= samples; k++)
    if (falseWorseRate(PAIRED_MAX_FACTS, { samples, k }) < FALSE_WORSE_BAR) return k;
  throw new Error(`No lead in ${samples} samples keeps a false worse under the bar.`);
}

/** The day words a prompt's `todayLine` opens with, such as `Wednesday, November 25, 2026`. */
const DAY_WORDS = String.raw`\w+, \w+ \d{1,2}, -?\d{4}`;

/**
 * The time of day on a prompt's `todayLine`, which differs between runs as the eval clock ticks.
 * Not anchored to a line start, since the line may move.
 */
export const TODAY_TIME = new RegExp(
  String.raw`(\bToday: ${DAY_WORDS},? (?:at )?)\d{1,2}:\d{2} [AP]M`,
  'g'
);

/** The day of a prompt's first `Today:` line, without its time; null when there is none. */
export function todayOf(prompt: string): string | null {
  return new RegExp(String.raw`\bToday: (${DAY_WORDS})`).exec(prompt)?.[1] ?? null;
}

/** Whether `text` is day words alone, as `todayOf` gives them. */
export const isDayWords = (text: string): boolean =>
  new RegExp(String.raw`^${DAY_WORDS}$`).test(text);

/** The text with every `Today:` time of day hidden, for telling two contexts apart. */
export function maskToday(text: string): string {
  return text.replace(TODAY_TIME, '$1--:--');
}

export const PAIRED_READS = ['better', 'same', 'worse'] as const;
export type PairedRead = (typeof PAIRED_READS)[number];

/** One statement's read from its passes before and after, at a lead of `k`. */
export function pairedRead(passes: { before: number; after: number }, k = PAIRED_K): PairedRead {
  if (passes.after - passes.before >= k) return 'better';
  if (passes.before - passes.after >= k) return 'worse';
  return 'same';
}

function binomial(n: number, p: number): number[] {
  const out: number[] = [];
  let choose = 1;
  for (let i = 0; i <= n; i++) {
    out.push(choose * p ** i * (1 - p) ** (n - i));
    choose = (choose * (n - i)) / (i + 1);
  }
  return out;
}

/** The chance `after` passes at least `k` more times than `before` in `n` samples each. */
export function chanceAhead(
  n: number,
  k: number,
  chance: { pBefore: number; pAfter: number }
): number {
  const a = binomial(n, chance.pBefore);
  const b = binomial(n, chance.pAfter);
  let sum = 0;
  for (let i = 0; i <= n; i++) for (let j = i + k; j <= n; j++) sum += a[i] * b[j];
  return sum;
}

/** The chance at least one of `statements` reads worse when nothing changed, at the worst rate. */
export function falseWorseRate(
  statements: number,
  rule: { samples: number; k: number } = { samples: PAIRED_SAMPLES, k: PAIRED_K }
): number {
  let perStatement = 0;
  for (let i = 1; i <= 99; i++) {
    const p = i / 100;
    perStatement = Math.max(
      perStatement,
      chanceAhead(rule.samples, rule.k, { pBefore: p, pAfter: p })
    );
  }
  return 1 - (1 - perStatement) ** statements;
}

/** The chance that a statement whose pass rate went from 0.05 to 0.95 reads better. */
export function detectionRate(): number {
  return chanceAhead(PAIRED_SAMPLES, PAIRED_K, { pBefore: 0.05, pAfter: 0.95 });
}
