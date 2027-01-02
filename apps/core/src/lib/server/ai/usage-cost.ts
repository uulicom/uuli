import { memory } from '@uuli/memory';
import { AI_NAME as providers } from '../../chats/progress.ts';
import type { Span } from '../../usage/span.ts';
import { acpNames } from './acp/attribution.ts';
import { PRICES } from './price-catalog.ts';
import {
  estimate,
  PARTS,
  UNPRICED,
  type Estimate,
  type PriceCatalog,
  type PricedCall,
  type Unpriced
} from './prices.ts';
import { ACP_COLUMNS, bucketStarts, features, keptSince, named, spanEnd, whoOf } from './usage.ts';

type Row = PricedCall & {
  provider: keyof typeof providers;
  /** The provider as the Tokens tab names it. Each ACP agent has its own. */
  who: string;
  purpose: keyof typeof features;
  reported: number | null;
};

// The first Uuli code that could resume a Codex thread is from December 21, 2026. No install can have
// run it before it was written, so the day before is a safe floor. There is no such date for the fix:
// each install got it at its own time, so only the row can say (`turn_only`).
const CODEX_RESUMES = Date.parse('2026-12-20T00:00:00Z');
/**
 * Whether a row may count earlier turns again. Older versions saved a resumed Codex thread's whole
 * total. Only chats resume threads, and nothing on an old row tells a resumed one from a new one.
 */
export const mayRepeat = (row: {
  provider: string;
  purpose: string;
  at: Date;
  turnOnly: boolean | null;
}) =>
  row.provider === 'codex' && row.purpose === 'chat' && !row.turnOnly && +row.at >= CODEX_RESUMES;

/** An empty scope for `addCost`. */
export function costs() {
  const zero = () => ({ low: 0, high: 0 });
  return {
    requests: 0,
    /** Requests with an estimate. The rest are counted once each in `unpriced`. */
    priced: 0,
    /** Priced requests with some tokens left out, because their price is not known. */
    partial: 0,
    tokens: 0,
    /** Tokens in `tokens` from models on this computer, which have no API price to miss. */
    localTokens: 0,
    /** Tokens in `tokens` that may count earlier turns again, so the real number may be lower. */
    unsureTokens: 0,
    pricedTokens: 0,
    ...zero(),
    parts: { input: zero(), cacheRead: zero(), cacheWrite: zero(), output: zero() },
    unpriced: Object.fromEntries(UNPRICED.map((why) => [why, 0])) as Record<
      (typeof UNPRICED)[number],
      number
    >,
    /** What an agent said a request cost. Never added to an estimate. */
    reported: { requests: 0, usd: 0 }
  };
}
export type Costs = ReturnType<typeof costs>;

/** One login of a provider, as the ledger names it. */
export interface CostLogin {
  /** The ledger's `to_ai`. */
  provider: Row['provider'];
  /** The ledger's `profile`: the login's folder name. */
  folder: string;
  /** This is the default login, so a row with no profile is its own too. */
  orNone: boolean;
}

/**
 * Every finished request to an AI from `from` until just before `until`, oldest first. With a
 * `login`, only the requests that went through it.
 */
async function costRows(from: number, until: number, login?: CostLogin): Promise<Row[]> {
  const mem = await memory();
  const names = await acpNames();
  const { rows } = await mem.db.query<
    Omit<Row, 'who' | 'repeats'> & {
      profile: string | null;
      acp: string | null;
      turnOnly: boolean | null;
    }
  >(
    `select at, purpose, to_ai as provider, ${ACP_COLUMNS}, model, tokens, input_tokens as input,
       output_tokens as output, cache_read_tokens as cached, cache_write_tokens as written,
       cost_usd as reported, turn_only as "turnOnly"
     from egress
     where at >= $1 and at < $2 and ok is not null
       and to_ai = any($3::text[]) and purpose = any($4::text[])
       and ($5::text is null or profile = $5 or ($6 and profile is null))
     order by at, seq`,
    [
      new Date(from).toISOString(),
      new Date(until).toISOString(),
      login ? [login.provider] : Object.keys(providers),
      Object.keys(features),
      login?.folder ?? null,
      login?.orNone ?? false
    ]
  );
  return rows.map(({ profile, acp, turnOnly, ...row }) => ({
    ...row,
    repeats: mayRepeat({ ...row, turnOnly }),
    who: whoOf({ provider: row.provider, profile, acp }, names)
  }));
}

/** What the ledger can answer for: nothing before `limit`, and nothing known before `first`. */
async function ledgerCoverage(now: Date) {
  const limit = keptSince(now);
  const mem = await memory();
  const { rows } = await mem.db.query<{ first: Date | null }>(
    'select min(at) as first from egress where at >= $1',
    [new Date(limit).toISOString()]
  );
  const first = rows[0]?.first;
  return { limit, first: first ? +first : null };
}

/** Counts one request in a scope, with its estimate or the one reason it has none. */
export function addCost(scope: Costs, row: Row, made: Estimate | { why: Unpriced }) {
  scope.requests++;
  scope.tokens += row.tokens ?? 0;
  if (row.reported !== null) {
    scope.reported.requests++;
    scope.reported.usd += row.reported;
  }
  if ('why' in made) {
    if (made.why === 'local') scope.localTokens += row.tokens ?? 0;
    if (made.why === 'repeated') scope.unsureTokens += row.tokens ?? 0;
    scope.unpriced[made.why]++;
    return;
  }
  scope.priced++;
  if (made.missing) scope.partial++;
  scope.pricedTokens += (row.tokens ?? 0) - made.missing;
  scope.low += made.low;
  scope.high += made.high;
  for (const part of PARTS) {
    scope.parts[part].low += made.parts[part].low;
    scope.parts[part].high += made.parts[part].high;
  }
}

/**
 * Each provider's estimate for any stretch of time, such as a billing month. `until` is not
 * included. Show an estimate with its `priced`, `partial` and `unpriced` counts, and check
 * `coverage.complete`: without it the ledger may not hold the whole stretch. `unpriced.repeated`
 * requests have counts nobody can trust. They are in no amount, so the estimate is a part of the cost.
 * A provider's total covers all of its logins. Pass a `login` for the requests of that one alone.
 */
export async function providerCosts(
  from: Date,
  until: Date,
  now = new Date(),
  catalogs: readonly PriceCatalog[] = [PRICES],
  login?: CostLogin
) {
  const coverage = await ledgerCoverage(now);
  const found = new Map<string, { provider: Row['provider']; name: string } & Costs>();
  for (const row of await costRows(Math.max(+from, coverage.limit), +until, login)) {
    const scope = found.get(row.who) ?? { provider: row.provider, name: row.who, ...costs() };
    found.set(row.who, scope);
    addCost(scope, row, estimate(row, catalogs));
  }
  return {
    from: +from,
    until: +until,
    coverage: {
      ...coverage,
      complete: +from >= coverage.limit && coverage.first !== null && coverage.first <= +from
    },
    providers: [...found.values()].sort((a, b) => b.high - a.high || b.tokens - a.tokens)
  };
}
export type ProviderCosts = Awaited<ReturnType<typeof providerCosts>>;

/**
 * What the span's requests would cost at public API prices, worked out from the local ledger.
 * It asks no provider and sends nothing. Put a catalog before `PRICES` to override it.
 */
export async function costReport(
  span: Span,
  now = new Date(),
  catalogs: readonly PriceCatalog[] = [PRICES]
) {
  const starts = bucketStarts(span, now);
  const coverage = await ledgerCoverage(now);
  const rows = await costRows(Math.max(starts[0], coverage.limit), spanEnd(span, now));
  const totals = costs();
  const buckets = starts.map((at) => ({ at, ...costs() }));
  const groups = {
    Models: new Map<string, ReturnType<typeof group>>(),
    Providers: new Map<string, ReturnType<typeof group>>(),
    Features: new Map<string, ReturnType<typeof group>>()
  };
  function group(name: string | null, provider: string | null) {
    return {
      name,
      provider,
      ...costs(),
      /** Where the prices used here are published. */
      sources: [] as {
        name: string;
        url: string;
        from: string;
        checked: string;
        note?: string;
      }[]
    };
  }
  for (const row of rows) {
    const bucket = buckets.findLast((b) => b.at <= +row.at);
    if (!bucket) continue;
    const provider = row.who;
    const into = (view: keyof typeof groups, name: string | null, owner: string | null) => {
      const key = JSON.stringify([owner, name]);
      const found = groups[view].get(key) ?? group(name, owner);
      groups[view].set(key, found);
      return found;
    };
    const model = into('Models', row.model, provider);
    const scopes = [
      totals,
      bucket,
      model,
      into('Providers', provider, provider),
      into('Features', features[row.purpose], null)
    ];
    const made = estimate(row, catalogs);
    for (const scope of scopes) addCost(scope, row, made);
    if ('why' in made) continue;
    const { name, from, sources, note } = made.entry;
    // The first source is the one with the prices.
    const [{ url, checked }] = sources;
    if (!model.sources.some((s) => s.url === url && s.checked === checked && s.from === from))
      model.sources.push({ name, from, url, checked, ...(note && { note }) });
  }
  const list = (view: keyof typeof groups) =>
    [...groups[view].values()].sort(
      (a, b) => b.high - a.high || b.tokens - a.tokens || b.requests - a.requests
    );
  return {
    ...named(span, now),
    coverage,
    catalogs: catalogs.map((c) => c.version),
    totals,
    buckets,
    groups: { Models: list('Models'), Providers: list('Providers'), Features: list('Features') }
  };
}
export type CostReport = Awaited<ReturnType<typeof costReport>>;
