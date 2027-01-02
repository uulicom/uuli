// What a request's tokens would cost at a provider's public API price. Pure: no fetch, no database.
// It never guesses. A request with no price for its exact model and date, or without the counts a
// price needs, stays unpriced and says why.
import { z } from 'zod';
import type { AgentCli } from '@uuli/contract';

const day = z.iso.date();
const rate = z
  .string()
  .regex(/^(0|[1-9]\d{0,3})(\.\d{1,6})?$/)
  .describe('US dollars for one million tokens, as a decimal string such as "0.125".');
const cacheRate = (what: string) =>
  rate
    .nullable()
    .optional()
    .describe(
      `US dollars for one million tokens ${what}. Null when the source lists no such price. Left out when the price is not verified.`
    );

const tier = z.strictObject({
  maxPrompt: z
    .int()
    .positive()
    .nullable()
    .describe('The largest prompt this tier covers, cached tokens included. Null has no top.'),
  input: rate.describe('Input neither read from a cache nor written to one.'),
  cacheRead: cacheRate('read from a cache'),
  cacheWrite5m: cacheRate('written to a cache for 5 minutes'),
  cacheWrite1h: cacheRate('written to a cache for an hour'),
  output: rate
});

const entry = z
  .strictObject({
    provider: z
      .enum(['claude', 'codex', 'grok', 'agy', 'acp'])
      .describe('The app that made the request, as the usage ledger names it.'),
    name: z.string().min(1).max(80),
    models: z
      .array(z.string().min(1).max(120))
      .min(1)
      .describe('Exact model ids. Never an alias that can move to another model, such as "opus".'),
    basis: z
      .enum(['announced', 'observed'])
      .describe(
        'announced: the source gives the day the price starts. observed: it does not, so the price starts the first day it was seen there: the day it was read, or the date of the provider’s own post that lists it.'
      ),
    from: day.describe('The first day, in UTC, this price holds. Earlier requests are not priced.'),
    until: day.optional().describe('The first day, in UTC, this price no longer holds.'),
    tiers: z
      .array(tier)
      .min(1)
      .max(8)
      .describe('Smallest prompts first. Only the last one has no top.'),
    sources: z
      .array(z.strictObject({ url: z.url({ protocol: /^https$/ }), checked: day }))
      .min(1)
      .describe('Where the price is published and the day it was last read there, prices first.'),
    note: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('How the rates follow from the sources, when the first one does not list them.')
  })
  .superRefine((e, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (e.until && e.until <= e.from) fail('A price must end after it starts.');
    if (e.basis === 'observed' && e.sources.every((s) => s.checked < e.from))
      fail('An observed price cannot start after the last day it was read.');
    e.tiers.forEach((t, i) => {
      const last = i === e.tiers.length - 1;
      if (last !== (t.maxPrompt === null)) fail('Only the last tier has no top, and it must.');
      const before = i ? e.tiers[i - 1].maxPrompt : 0;
      if (t.maxPrompt !== null && before !== null && t.maxPrompt <= before)
        fail('Tiers go from the smallest prompts to the largest.');
    });
  });

/** The public format, explained in `docs/price-catalog.md`. Its JSON Schema is made from this. */
export const catalogSchema = z
  .strictObject({
    schema: z.literal(1).describe('The shape of this file. Any change to the shape raises it.'),
    version: z.int().positive().describe('Goes up by at least one with every edit.'),
    published: day.describe('The day, in UTC, this version was made.'),
    currency: z.literal('USD'),
    entries: z.array(entry)
  })
  .superRefine((c, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    const seen = new Map<string, { from: string; until?: string }[]>();
    for (const e of c.entries) {
      if (e.sources.some((s) => s.checked > c.published))
        fail(`${e.name} was read after this catalog was published.`);
      for (const model of e.models) {
        const key = JSON.stringify([e.provider, model]);
        const others = seen.get(key) ?? [];
        if (others.some((o) => e.from < (o.until ?? '~') && o.from < (e.until ?? '~')))
          fail(`Two prices for ${model} on the same day.`);
        seen.set(key, [...others, e]);
      }
    }
  });

export type PriceCatalog = z.infer<typeof catalogSchema>;
export type PriceEntry = PriceCatalog['entries'][number];
/** Checks a catalog from any source. Throws when any part of it is wrong, so none of it is used. */
export const parseCatalog = (raw: unknown): PriceCatalog => catalogSchema.parse(raw);

/**
 * The price for one model at one moment. Catalogs are tried in order, so one placed first
 * overrides the ones after it, for the models and days it covers and no others.
 */
export function priceFor(
  catalogs: readonly PriceCatalog[],
  provider: string,
  model: string | null,
  at: Date
): { entry: PriceEntry } | { why: 'model' | 'date' } {
  let listed = false;
  if (model !== null)
    for (const { entries } of catalogs)
      for (const e of entries) {
        if (e.provider !== provider || !e.models.includes(model)) continue;
        listed = true;
        // A bare date reads as midnight in UTC, which is how the catalog counts days.
        if (+at >= Date.parse(e.from) && (!e.until || +at < Date.parse(e.until)))
          return { entry: e };
      }
  return { why: listed ? 'date' : 'model' };
}

export interface PricedCall {
  provider: string;
  model: string | null;
  at: Date;
  tokens: number | null;
  /** Includes cache reads and writes. */
  input: number | null;
  output: number | null;
  cached: number | null;
  written: number | null;
  /** The counts may hold earlier turns as well as this request. */
  repeats?: boolean;
}

/** Why a request has no estimate. */
export const UNPRICED = ['local', 'uncounted', 'repeated', 'model', 'date', 'split'] as const;
export type Unpriced = (typeof UNPRICED)[number];

export const PARTS = ['input', 'cacheRead', 'cacheWrite', 'output'] as const;
export interface Money {
  low: number;
  high: number;
}
export type Estimate = Money & {
  parts: Record<(typeof PARTS)[number], Money>;
  /** Tokens with no checked price. Above zero, both ends are the least the request would cost. */
  missing: number;
  entry: PriceEntry;
};

type Tier = PriceEntry['tiers'][number];
const WRITES = ['cacheWrite5m', 'cacheWrite1h'] as const;

const LOCAL: ReadonlySet<string> = new Set<AgentCli>(['ollama', 'lmstudio']);
/** These count cache writes inside their input and never say how many there were. */
const HIDES_WRITES: ReadonlySet<string> = new Set<AgentCli>(['codex']);

/** One request's estimate, or the one reason it has none. */
export function estimate(
  call: PricedCall,
  catalogs: readonly PriceCatalog[]
): Estimate | { why: Unpriced } {
  if (LOCAL.has(call.provider)) return { why: 'local' };
  if (call.tokens === null) return { why: 'uncounted' };
  if (call.repeats) return { why: 'repeated' };
  const found = priceFor(catalogs, call.provider, call.model, call.at);
  if ('why' in found) return found;
  const { tiers } = found.entry;
  const { input, output } = call;
  // With no such price on the page, a missing count is no gap. An unverified price leaves it one.
  const count = (n: number | null, keys: readonly (keyof Tier)[]) =>
    n ?? (tiers.every((t) => keys.every((k) => t[k] === null)) ? 0 : null);
  const cached = count(call.cached, ['cacheRead']);
  // With every write price known, a hidden count is still bounded: none of the fresh input was
  // written to a cache, or all of it was.
  const hidden =
    call.written === null &&
    HIDES_WRITES.has(call.provider) &&
    tiers.every((t) => WRITES.every((k) => t[k] !== undefined) && WRITES.some((k) => t[k]));
  const written = hidden ? 0 : count(call.written, WRITES);
  if (input === null || output === null || cached === null || written === null)
    return { why: 'split' };
  const fresh = input - cached - written;
  // Tokens outside input and output have no price, and neither does a split that does not add up.
  if (fresh < 0 || call.tokens !== input + output) return { why: 'split' };
  // One row can cover many requests to the model, and a tier applies to each alone. The total only
  // proves which tiers were out of reach, so every tier it could have reached stays in the range.
  const reached = tiers.filter((_, i) => !i || input > tiers[i - 1].maxPrompt!);
  let missing = 0;
  const cost = (tokens: number, keys: readonly Exclude<keyof Tier, 'maxPrompt'>[]): Money => {
    if (!tokens) return { low: 0, high: 0 };
    const rates: number[] = [];
    for (const t of reached) {
      const listed = keys.map((k) => t[k]).filter((r) => r !== null);
      // One unknown price could be the one that applied, so these tokens get none.
      if (!listed.length || listed.includes(undefined)) {
        missing += tokens;
        return { low: 0, high: 0 };
      }
      rates.push(...listed.map(Number));
    }
    return { low: (tokens * Math.min(...rates)) / 1e6, high: (tokens * Math.max(...rates)) / 1e6 };
  };
  const parts = {
    input: cost(fresh, ['input']),
    cacheRead: cost(cached, ['cacheRead']),
    cacheWrite: cost(written, WRITES),
    output: cost(output, ['output'])
  };
  if (hidden) {
    // The input above already has these tokens at the input price, so only the difference is added.
    const extra = reached.flatMap((t) =>
      WRITES.flatMap((k) => (t[k] ? [Number(t[k]) - Number(t.input)] : []))
    );
    parts.cacheWrite = {
      low: (fresh * Math.min(0, ...extra)) / 1e6,
      high: (fresh * Math.max(0, ...extra)) / 1e6
    };
  }
  const sum = (end: keyof Money) => PARTS.reduce((n, p) => n + parts[p][end], 0);
  return { low: sum('low'), high: sum('high'), parts, missing, entry: found.entry };
}
