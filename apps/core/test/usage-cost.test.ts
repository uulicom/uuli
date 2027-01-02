// API cost estimates: the price catalog, one request's price, and the report. Every figure in a
// test catalog is invented. The shipped catalog is checked against the prices read from its sources.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { z } from 'zod';
import { addDays, dayOf } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('usage-cost', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { catalogSchema, estimate, parseCatalog, priceFor } =
  await import('#lib/server/ai/prices.ts');
const { openSigned } = await import('#lib/server/ai/price-file.ts');
const { PRICES } = await import('#lib/server/ai/price-catalog.ts');
const { costReport, mayRepeat, providerCosts } = await import('#lib/server/ai/usage-cost.ts');
const { tokenReport } = await import('#lib/server/ai/usage.ts');
const { recorded } = await import('#lib/server/ai/ledger.ts');
const { GET } = await import('../src/routes/api/usage/cost/+server.ts');
const {
  costLede,
  estimateWords,
  gaps,
  incomplete,
  lastShown,
  money,
  moneyRange,
  priceable,
  priceableTokens,
  priceNotes,
  sourceKey,
  sourceName,
  usedSources
} = await import('#lib/usage/cost.ts');
const mem = await memory();
type Call = Parameters<typeof estimate>[0];

const source = { url: 'https://prices.example/models', checked: '2026-05-01' };
const flat = {
  maxPrompt: null,
  input: '10',
  cacheRead: '1',
  cacheWrite5m: '12',
  cacheWrite1h: '20',
  output: '50'
};
const noCache = { cacheRead: null, cacheWrite5m: null, cacheWrite1h: null };
const entry = (over: object = {}) => ({
  provider: 'claude',
  name: 'Sample',
  models: ['sample-1'],
  basis: 'announced',
  from: '2026-05-01',
  tiers: [flat],
  sources: [source],
  ...over
});
const book = (...entries: object[]) =>
  parseCatalog({ schema: 1, version: 1, published: '2026-08-01', currency: 'USD', entries });
const call = (over: Partial<Call> = {}): Call => ({
  provider: 'claude',
  model: 'sample-1',
  at: new Date('2026-05-02T12:00:00Z'),
  tokens: 1_100_000,
  input: 1_000_000,
  output: 100_000,
  cached: 600_000,
  written: 100_000,
  ...over
});
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
function priced(c: Call, catalogs = [book(entry())]) {
  const made = estimate(c, catalogs);
  assert.ok('low' in made, JSON.stringify(made));
  return made;
}

test('fresh input, cache reads, cache writes and output each get their own price', () => {
  const made = priced(call());
  near(made.parts.input.low, 3);
  near(made.parts.cacheRead.low, 0.6);
  near(made.parts.output.low, 5);
  // The ledger does not say how long a write was kept, so both prices stay in the range.
  near(made.parts.cacheWrite.low, 1.2);
  near(made.parts.cacheWrite.high, 2);
  near(made.low, 9.8);
  near(made.high, 10.6);
  const none = priced(call({ written: 0 }));
  assert.equal(none.low, none.high);
});

test('a missing count, model or date gives a reason and never a number', () => {
  const books = [book(entry())];
  const why = (over: Partial<Call>) => {
    const made = estimate(call(over), books);
    return 'why' in made ? made.why : 'priced';
  };
  assert.equal(why({ tokens: null }), 'uncounted');
  for (const field of ['input', 'output', 'cached', 'written'] as const)
    assert.equal(why({ [field]: null }), 'split', field);
  assert.equal(why({ tokens: 1_200_000 }), 'split', 'tokens outside input and output');
  assert.equal(why({ cached: 1_000_000 }), 'split', 'more cached than input');
  for (const model of [null, 'opus', 'sample-1-high', 'SAMPLE-1'])
    assert.equal(why({ model }), 'model', String(model));
  assert.equal(why({ provider: 'codex' }), 'model');
  assert.equal(why({ at: new Date('2026-04-30T23:59:59Z') }), 'date');
  assert.equal(why({ at: new Date('2026-05-01T00:00:00Z') }), 'priced');
  for (const provider of ['ollama', 'lmstudio']) assert.equal(why({ provider }), 'local');
});

test('a total past a tier keeps every tier it could have used', () => {
  const books = [
    book(
      entry({
        tiers: [
          { maxPrompt: 100, input: '1', ...noCache, output: '2' },
          { maxPrompt: null, input: '5', ...noCache, output: '10' }
        ]
      })
    )
  ];
  const at = (input: number) =>
    priced(call({ input, tokens: input, output: 0, cached: 0, written: null }), books);
  near(at(100).high, 100 / 1e6);
  near(at(100).low, 100 / 1e6);
  near(at(101).low, 101 / 1e6);
  near(at(101).high, 505 / 1e6);
});

test('an unknown cache price leaves its tokens out and never counts them as free', () => {
  const at = (tier: object, over: Partial<Call> = {}) =>
    estimate(call(over), [book(entry({ tiers: [{ ...flat, ...tier }] }))]);
  const partial = (made: ReturnType<typeof at>, missing: number, low: number) => {
    assert.ok('low' in made, JSON.stringify(made));
    assert.equal(made.missing, missing);
    near(made.low, low);
  };
  partial(at({}), 0, 9.8);
  for (const unknown of [undefined, null]) {
    partial(at({ cacheRead: unknown }), 600_000, 9.2);
    partial(at({ cacheWrite5m: unknown, cacheWrite1h: unknown }), 100_000, 8.6);
  }
  // The ledger does not say which write price applied, so one unverified price hides both.
  partial(at({ cacheWrite1h: undefined }), 100_000, 8.6);
  partial(at({ cacheWrite1h: null }), 0, 9.8);
  // No count and no such price on the page: nothing is missing. An unverified price proves nothing.
  const none = { cacheWrite5m: null, cacheWrite1h: null };
  partial(at(none, { written: null }), 0, 4 + 0.6 + 5);
  assert.deepEqual(at({ cacheWrite1h: undefined }, { written: null }), { why: 'split' });
});

test('prices change on their day, and a catalog placed first overrides only what it covers', () => {
  const base = book(
    entry({ until: '2026-06-01' }),
    entry({ from: '2026-06-01', tiers: [{ ...flat, input: '20' }] })
  );
  const own = book(
    entry({ from: '2026-06-10', until: '2026-06-12', tiers: [{ ...flat, input: '1' }] })
  );
  const input = (day: string, catalogs = [own, base]) => {
    const found = priceFor(catalogs, 'claude', 'sample-1', new Date(day + 'T00:00:00Z'));
    return 'entry' in found ? Number(found.entry.tiers[0].input) : found.why;
  };
  assert.deepEqual(
    ['2026-04-30', '2026-05-31', '2026-06-01', '2026-06-10', '2026-06-12'].map((d) => input(d)),
    ['date', 10, 20, 1, 20]
  );
  assert.equal(input('2026-06-10', [base]), 20);
});

test('a catalog with any mistake is refused whole', () => {
  const bad: [string, object[]][] = [
    ['two prices on one day', [entry(), entry({ from: '2026-07-01' })]],
    ['ends before it starts', [entry({ until: '2026-04-01' })]],
    ['last tier has a top', [entry({ tiers: [{ ...flat, maxPrompt: 5 }] })]],
    [
      'tiers out of order',
      [entry({ tiers: [{ ...flat, maxPrompt: 9 }, { ...flat, maxPrompt: 5 }, flat] })]
    ],
    ...['-1', 1, '1e3', '.5', '01', '', '0.1234567'].map((input): [string, object[]] => [
      `rate ${JSON.stringify(input)}`,
      [entry({ tiers: [{ ...flat, input }] })]
    ]),
    ['no output price', [entry({ tiers: [{ ...flat, output: undefined }] })]],
    ['no basis', [entry({ basis: undefined })]],
    ['observed before it was read', [entry({ basis: 'observed', from: '2026-05-02' })]],
    ['read after publishing', [entry({ sources: [{ ...source, checked: '2026-08-02' }] })]],
    ['no source', [entry({ sources: [] })]],
    ['source not https', [entry({ sources: [{ ...source, url: 'http://prices.example' }] })]],
    ['not a date', [entry({ from: '2026-13-01' })]],
    ['unknown field', [entry({ discount: 1 })]],
    ['local model', [entry({ provider: 'ollama' })]]
  ];
  for (const [name, entries] of bad)
    assert.throws(() => book(...entries), { name: 'ZodError' }, name);
  const empty = { schema: 1, version: 1, published: '2026-08-01', currency: 'USD', entries: [] };
  parseCatalog(empty);
  for (const over of [{ schema: 2 }, { version: 0 }, { published: '' }, { currency: 'EUR' }])
    assert.throws(() => parseCatalog({ ...empty, ...over }), { name: 'ZodError' });
});

test('the shipped prices match their sources and start no earlier than those show', () => {
  const rates = (provider: string, model: string, day = '2027-01-01') => {
    const found = priceFor([PRICES], provider, model, new Date(day + 'T00:00:00Z'));
    return 'entry' in found
      ? found.entry.tiers.map((t) => [
          t.maxPrompt,
          ...[t.input, t.cacheRead, t.cacheWrite5m, t.cacheWrite1h, t.output].map(
            (n) => n && Number(n)
          )
        ])
      : found.why;
  };
  assert.deepEqual(rates('claude', 'claude-opus-5-6'), [[null, 4, 0.2, 5, 8, 20]]);
  assert.deepEqual(rates('claude', 'claude-opus-5-6[1m]'), [[null, 4, 0.2, 5, 8, 20]]);
  assert.deepEqual(rates('claude', 'claude-fable-5-2'), [[null, 8, 0.2, 10, 16, 40]]);
  assert.deepEqual(rates('claude', 'claude-haiku-5-5'), [
    [100_000, 0.1, 0.01, 0.125, 0.2, 0.5],
    [null, 0.5, 0.05, 0.625, 1, 2.5]
  ]);
  const grok = [
    [199_999, 2, 0.5, null, null, 6],
    [null, 4, 1, null, null, 12]
  ];
  assert.deepEqual(rates('grok', 'grok-4.7', '2026-09-21'), grok);
  assert.equal(rates('grok', 'grok-4.7', '2026-09-20'), 'date');
  // Each dated price starts on the day of the post that states it, and not a day sooner.
  const opus = [[null, 4, 0.2, 5, 8, 20]];
  const sonnet = (read: number) => [[null, 2, read, 2.5, 4, 10]];
  const haiku = [
    [100_000, 0.1, 0.01, 0.125, 0.2, 0.5],
    [null, 0.5, 0.05, 0.625, 1, 2.5]
  ];
  const starts: [model: string, before: string, from: string, prices: unknown][] = [
    ['claude-opus-5-6', '2026-12-20', '2026-12-21', opus],
    ['claude-opus-5-5', '2026-09-21', '2026-09-22', opus],
    ['claude-opus-5', '2026-09-21', '2026-09-22', [[null, 5, 0.5, 6.25, 10, 25]]],
    ['claude-sonnet-5-6', '2026-12-20', '2026-12-21', sonnet(0.1)],
    ['claude-sonnet-5-5', '2026-09-27', '2026-09-28', sonnet(0.2)],
    ['claude-sonnet-5', '2026-09-27', '2026-09-28', sonnet(0.2)],
    ['claude-haiku-5-5', '2026-10-06', '2026-10-07', haiku],
    ['claude-haiku-4-5', '2026-10-06', '2026-10-07', [[null, 1, 0.1, 1.25, 2, 5]]],
    // The docs give these no start day, so they hold from the day they were read.
    ['claude-fable-5-2', '2026-12-31', '2027-01-01', [[null, 8, 0.2, 10, 16, 40]]],
    ['claude-opus-4-8', '2026-12-31', '2027-01-01', [[null, 5, 0.5, 6.25, 10, 25]]]
  ];
  for (const [model, before, from, prices] of starts) {
    assert.equal(rates('claude', model, before), 'date', model);
    assert.deepEqual(rates('claude', model, from), prices, model);
  }
  // Sonnet 5.5's cache reads halved on 7 October 2026.
  assert.deepEqual(rates('claude', 'claude-sonnet-5-5', '2026-10-06'), sonnet(0.2));
  assert.deepEqual(rates('claude', 'claude-sonnet-5-5', '2026-10-07'), sonnet(0.1));
  for (const model of ['opus', 'sonnet', 'haiku', 'fable', 'default'])
    assert.equal(rates('claude', model), 'model');
  // Anthropic prices a write at 1.25 and 2 times input.
  for (const e of PRICES.entries.filter((e) => e.provider === 'claude'))
    for (const t of e.tiers) {
      near(Number(t.cacheWrite5m), Number(t.input) * 1.25);
      near(Number(t.cacheWrite1h), Number(t.input) * 2);
    }
});

test('a Codex request with no cache write count runs from no writes to all fresh input written', () => {
  const both = { cacheWrite5m: '12.5', cacheWrite1h: '12.5' };
  const at = (tiers: object[], over: Partial<Call> = {}) =>
    estimate(call({ provider: 'codex', written: null, ...over }), [
      book(entry({ provider: 'codex', tiers }))
    ]);
  const made = at([{ ...flat, ...both }]);
  assert.ok('low' in made);
  // 400,000 fresh, 600,000 read and 100,000 out. The fresh tokens cost $10 or $12.50 a million.
  near(made.low, 4 + 0.6 + 5);
  near(made.high, 5 + 0.6 + 5);
  near(made.parts.input.high, 4);
  near(made.parts.cacheWrite.low, 0);
  near(made.parts.cacheWrite.high, 1);
  assert.equal(made.missing, 0);
  // All of it cached leaves nothing to write.
  const reread = at([{ ...flat, ...both }], { cached: 1_000_000 });
  assert.ok('low' in reread);
  near(reread.low, reread.high);
  // Past a tier, the ends are the short price with no writes and the long price with all of them.
  const long = { ...flat, input: '20', cacheRead: '2', output: '75' };
  const tiered = at([
    { ...flat, ...both, maxPrompt: 272_000 },
    { ...long, cacheWrite5m: '25', cacheWrite1h: '25' }
  ]);
  assert.ok('low' in tiered);
  near(tiered.low, 4 + 0.6 + 5);
  near(tiered.high, 10 + 1.2 + 7.5);
  // An unverified write price, a missing read count or another provider stays unpriced.
  assert.deepEqual(at([{ ...flat, cacheWrite1h: undefined }]), { why: 'split' });
  assert.deepEqual(at([{ ...flat, ...both }], { cached: null }), { why: 'split' });
  for (const provider of ['claude', 'agy', 'acp'])
    assert.deepEqual(
      estimate(call({ provider, written: null }), [book(entry({ provider }))]),
      { why: 'split' },
      provider
    );
});

test('the shipped OpenAI prices match their posts, from the day of each', () => {
  const find = (model: string, day: string) =>
    priceFor([PRICES], 'codex', model, new Date(day + 'T00:00:00Z'));
  const listed: [model: string, before: string, from: string, short: number[]][] = [
    ['gpt-6.3-astra', '2026-12-10', '2026-12-11', [8, 0.4, 10, 40]],
    ['gpt-6.2-astra', '2026-11-16', '2026-11-17', [8, 0.4, 10, 40]],
    ['gpt-6.2-sol', '2026-11-16', '2026-11-17', [2, 0.1, 2.5, 10]],
    ['gpt-6.1-terra', '2026-10-25', '2026-10-26', [1, 0.05, 1.25, 5]],
    ['gpt-6.1-sol', '2026-09-28', '2026-09-29', [2, 0.1, 2.5, 10]],
    ['gpt-6-sol', '2026-09-21', '2026-09-22', [2, 0.2, 2.5, 10]],
    ['gpt-6-luna', '2026-09-21', '2026-09-22', [0.1, 0.01, 0.125, 0.5]],
    ['gpt-6-astra', '2026-09-02', '2026-09-03', [10, 1, 12.5, 50]],
    ['gpt-5.6-terra', '2026-07-29', '2026-07-30', [2, 0.2, 2.5, 12]],
    ['gpt-5.6-luna', '2026-07-29', '2026-07-30', [0.2, 0.02, 0.25, 1.2]],
    // The cut was for three months. The price after it is known only from the day it was read.
    ['gpt-5.6-sol', '2026-08-20', '2026-08-21', [4, 0.4, 5, 20]],
    ['gpt-5.6-sol', '2026-12-31', '2027-01-01', [4, 0.4, 5, 20]]
  ];
  // Fast mode's long prices for input, cache read and output, as its page lists them.
  const fastLong: Record<string, number[]> = {
    'gpt-6.3-astra': [32, 1.6, 120],
    'gpt-6.2-astra': [32, 1.6, 120],
    'gpt-6.2-sol': [8, 0.4, 30],
    'gpt-6.1-terra': [4, 0.2, 15],
    'gpt-6.1-sol': [8, 0.4, 30],
    'gpt-6-sol': [8, 0.8, 30],
    'gpt-6-luna': [0.4, 0.04, 1.5],
    'gpt-6-astra': [40, 4, 150],
    'gpt-5.6-terra': [8, 0.8, 36],
    'gpt-5.6-luna': [0.8, 0.08, 3.6],
    'gpt-5.6-sol': [16, 1.6, 60]
  };
  for (const [model, before, from, [input, read, write, output]] of listed) {
    assert.deepEqual(find(model, before), { why: 'date' }, model + ' ' + before);
    const found = find(model, from);
    assert.ok('entry' in found, model + ' ' + from);
    const [short, long, ...more] = found.entry.tiers;
    assert.equal(more.length, 0);
    assert.deepEqual([short.maxPrompt, long.maxPrompt], [272_000, null]);
    near(Number(short.input), input);
    near(Number(short.cacheRead), read);
    near(Number(short.output), output);
    near(Number(short.cacheWrite5m), write);
    const [longInput, longRead, longOutput] = fastLong[model];
    near(Number(long.input), longInput / 2);
    near(Number(long.cacheRead), longRead / 2);
    near(Number(long.output), longOutput / 2);
    for (const t of [short, long]) {
      near(Number(t.cacheWrite5m), Number(t.input) * 1.25);
      assert.equal(t.cacheWrite1h, t.cacheWrite5m);
    }
  }
  assert.ok('entry' in find('gpt-5.6-sol', '2026-11-20'));
  assert.deepEqual(find('gpt-5.6-sol', '2026-11-21'), { why: 'date' });
  // No standard price was read for these, and a near name is another model.
  for (const model of [
    'gpt-5.5',
    'gpt-5.4',
    'gpt-5.3-codex',
    'gpt-6',
    'gpt-6.2',
    'gpt-6.2-sol-fast'
  ])
    assert.deepEqual(find(model, '2027-01-01'), { why: 'model' }, model);
});

test('the shipped Gemini prices follow their posts, price changes and cache write day', () => {
  const rates = (model: string, day: string) => {
    const found = priceFor([PRICES], 'agy', model, new Date(day + 'T00:00:00Z'));
    if ('why' in found) return found.why;
    const [t, ...more] = found.entry.tiers;
    assert.equal(more.length, 0);
    assert.equal(t.cacheWrite1h, t.cacheWrite5m);
    return [t.input, t.cacheRead, t.cacheWrite5m, t.output].map((n) => n && Number(n));
  };
  const days: [model: string, day: string, prices: unknown][] = [
    ['gemini-4-neon', '2026-11-17', 'date'],
    ['gemini-4-neon', '2026-11-18', [3, 0.15, null, 15]],
    ['gemini-4-neon', '2027-01-11', [3, 0.15, null, 15]],
    ['gemini-4-neon', '2027-01-12', [3, 0.15, 3.75, 15]],
    ['gemini-4-hydrogen', '2026-11-11', 'date'],
    // The cache read price was not in the post, so it is unknown rather than free.
    ['gemini-4-hydrogen', '2026-11-12', [1.5, undefined, null, 7.5]],
    ['gemini-4-hydrogen', '2027-01-01', [1.5, 0.075, null, 7.5]],
    ['gemini-4-hydrogen', '2027-01-12', [1.5, 0.075, 1.875, 7.5]],
    ['gemini-helium', '2026-12-31', 'date'],
    ['gemini-helium', '2027-01-01', [1.5, 0.075, null, 7.5]],
    ['gemini-helium', '2027-01-12', [1.5, 0.075, 1.875, 7.5]],
    ['gemini-4-carbon', '2026-11-09', 'date'],
    ['gemini-4-carbon', '2026-11-30', [2, 0.1, null, 10]],
    ['gemini-4-carbon', '2026-12-01', [4, 0.2, null, 20]]
  ];
  for (const [model, day, prices] of days) assert.deepEqual(rates(model, day), prices, model + day);
  // The thinking level is in the id and does not change the price.
  for (const effort of ['low', 'medium', 'high', 'xhigh'])
    assert.deepEqual(rates('gemini-4-neon-' + effort, '2027-01-01'), [3, 0.15, null, 15]);
  for (const model of [
    'gemini-4-carbon-xhigh',
    'gemini-4-argon',
    'gemini-3-pro-high',
    'gemini-pro-orchestrator-neon',
    'claude-opus-5-5'
  ])
    assert.equal(rates(model, '2027-01-01'), 'model', model);

  // Before the write day a missing write count hides nothing. After it, the request is unpriced.
  const at = (day: string, written: number | null) =>
    estimate(
      call({ provider: 'agy', model: 'gemini-4-neon', at: new Date(day + 'T12:00:00Z'), written }),
      [PRICES]
    );
  const before = at('2027-01-11', null);
  assert.ok('low' in before);
  near(before.low, 1.2 + 0.09 + 1.5);
  near(before.high, before.low);
  assert.deepEqual(at('2027-01-12', null), { why: 'split' });
  const after = at('2027-01-12', 100_000);
  assert.ok('low' in after);
  near(after.high, 0.9 + 0.09 + 0.375 + 1.5);
});

const shared = (name: string) =>
  JSON.parse(
    readFileSync(new URL('../../../docs/price-catalog.v1.' + name, import.meta.url), 'utf8')
  );

test('the public schema is the one the app checks with', () => {
  // When this fails, run scripts/price-schema.ts and prettier.
  assert.deepEqual(
    shared('schema.json'),
    JSON.parse(JSON.stringify(z.toJSONSchema(catalogSchema, { io: 'input' })))
  );
});

test('the public example prices each day by its own entry and leaves the rest unknown', () => {
  const books = [parseCatalog(shared('example.json'))];
  const at = (model: string, day: string, over: Partial<Call> = {}) =>
    estimate(call({ provider: 'acp', model, at: new Date(day + 'T12:00:00Z'), ...over }), books);
  const low = (made: ReturnType<typeof at>) => ('low' in made ? made.low : made.why);
  // 300,000 fresh, 600,000 read, 100,000 written and 100,000 out.
  near(Number(low(at('sample-large-1', '2026-05-31'))), 1.2 + 0.24 + 0.5 + 2);
  near(Number(low(at('sample-large-1', '2026-06-01'))), 0.9 + 0.18 + 0.375 + 1.5);
  assert.equal(low(at('sample-large-1', '2026-02-28')), 'date');
  const small = (day: string) => at('sample-small-1', day, { written: null });
  assert.equal(low(small('2026-05-09')), 'date');
  assert.ok('low' in small('2026-07-01'));
  for (const day of ['2026-07-02', '2026-07-03']) assert.equal(low(small(day)), 'date', day);
  const partial = small('2026-07-04');
  assert.ok('low' in partial);
  assert.equal(partial.missing, 600_000);
  assert.equal(low(at('sample-unlisted', '2026-06-01')), 'model');
});

test('a signed catalog opens only with a known key and its exact bytes', () => {
  const pair = generateKeyPairSync('ed25519');
  const keys = new Map([['test', pair.publicKey]]);
  const text = JSON.stringify(shared('example.json'));
  const file = (over: object = {}) =>
    JSON.stringify({
      schema: 1,
      key: 'test',
      signature: sign(null, Buffer.from(text), pair.privateKey).toString('base64'),
      catalog: text,
      ...over
    });
  assert.equal(openSigned(file(), keys).version, 3);
  const other = new Map([['test', generateKeyPairSync('ed25519').publicKey]]);
  assert.throws(() => openSigned(file(), other), /not signed/);
  for (const over of [{ key: 'other' }, { catalog: text + ' ' }, { signature: '' }])
    assert.throws(() => openSigned(file(over), keys), /not signed/);
  assert.throws(() => openSigned(file({ schema: 2 }), keys), { name: 'ZodError' });
  // A good signature does not excuse a bad catalog.
  const bad = text.replace('"USD"', '"EUR"');
  const signature = sign(null, Buffer.from(bad), pair.privateKey).toString('base64');
  assert.throws(() => openSigned(file({ catalog: bad, signature }), keys), { name: 'ZodError' });
});

type Extra = Partial<Omit<Call, 'at'>> & {
  usd?: number;
  purpose?: string;
  agent?: string;
  turnOnly?: boolean;
};
async function write(at: Date, extra: Extra = {}) {
  const c = call(extra);
  const id = await mem.startEgress({
    to: c.provider,
    purpose: extra.purpose ?? 'chat',
    profile: 'private-path',
    acpAgent: extra.agent,
    model: c.model,
    tools: false,
    bytes: 1,
    withheld: [],
    pieces: null
  } as Parameters<typeof mem.startEgress>[0]);
  await mem.finishEgress(id, {
    ok: true,
    ms: 1,
    tokens: c.tokens,
    inputTokens: c.input ?? undefined,
    outputTokens: c.output ?? undefined,
    cacheReadTokens: c.cached ?? undefined,
    cacheWriteTokens: c.written ?? undefined,
    costUsd: extra.usd,
    turnOnly: extra.turnOnly
  });
  await mem.db.query('update egress set at=$2 where id=$1', [id, at.toISOString()]);
}
beforeEach(() => mem.db.query('delete from egress'));

test('the report counts every request once and keeps reported costs apart', async () => {
  const now = new Date();
  const ago = (hours: number) => new Date(+now - hours * 3_600_000);
  const books = [book(entry({ from: '2026-01-01' }))];
  await write(ago(1));
  await write(ago(2), { purpose: 'panel' });
  await write(ago(2), { model: null });
  await write(ago(3), { tokens: null });
  await write(ago(3), { provider: 'ollama', model: 'local-sample' });
  await write(ago(4), { provider: 'acp', model: 'sample-1', usd: 0.25 });
  await write(ago(5), { purpose: 'mcp:search' });
  await write(ago(30));
  const r = await costReport('24h', now, books);
  const { totals } = r;
  assert.equal(totals.requests, 6);
  assert.equal(totals.priced, 2);
  assert.deepEqual(totals.unpriced, {
    local: 1,
    uncounted: 1,
    repeated: 0,
    model: 2,
    date: 0,
    split: 0
  });
  near(totals.low, 2 * 9.8);
  near(totals.high, 2 * 10.6);
  assert.deepEqual(totals.reported, { requests: 1, usd: 0.25 });
  for (const rows of [r.buckets, ...Object.values(r.groups)]) {
    const sum = (read: (c: typeof totals) => number) => rows.reduce((n, c) => n + read(c), 0);
    assert.equal(
      sum((c) => c.requests),
      totals.requests
    );
    assert.equal(
      sum((c) => c.priced),
      totals.priced
    );
    near(
      sum((c) => c.high),
      totals.high
    );
  }
  const tokens = (await tokenReport('24h', now)).views[0].totals;
  assert.equal(totals.requests, tokens.requests);
  assert.equal(totals.tokens, tokens.tokens);
  assert.ok(!JSON.stringify(r).includes('private-path'));
  assert.equal(r.groups.Models[0].sources[0].url, source.url);

  assert.equal(estimateWords(totals), '$19.60 to $21.20+');
  assert.match(costLede(r, now), /^The tokens Uuli can price in the last 24 hours would cost/);
  assert.deepEqual(
    gaps(totals).map((g) => [g.why, g.requests]),
    [
      ['model', 2],
      ['uncounted', 1],
      ['local', 1]
    ]
  );
});

test('a partly priced request shows as the least it could cost', async () => {
  const now = new Date();
  const books = [book(entry({ from: '2026-01-01', tiers: [{ ...flat, cacheRead: undefined }] }))];
  await write(now);
  const { totals } = await costReport('24h', now, books);
  assert.equal(totals.priced, 1);
  assert.equal(totals.partial, 1);
  assert.equal(totals.tokens, 1_100_000);
  assert.equal(totals.pricedTokens, 500_000);
  assert.equal(estimateWords(totals), '$9.20 to $10.00+');
  assert.deepEqual(
    gaps(totals).map((g) => [g.why, g.requests]),
    [['partial', 1]]
  );
});

test('tokens from a model on this computer never lower the share of tokens priced', async () => {
  const now = new Date();
  const books = [book(entry({ from: '2026-01-01' }))];
  await write(now);
  await write(now, { provider: 'ollama', model: 'local-sample' });
  await write(now, { provider: 'lmstudio', model: 'local-sample', tokens: null });
  const mixed = await costReport('24h', now, books);
  // The total, its bucket and the feature hold both kinds. Every cloud token has a price.
  for (const c of [mixed.totals, mixed.buckets.at(-1)!, mixed.groups.Features[0]]) {
    assert.deepEqual([c.requests, priceable(c), c.priced], [3, 1, 1]);
    assert.deepEqual([c.tokens, c.localTokens], [2_200_000, 1_100_000]);
    assert.deepEqual([c.pricedTokens, priceableTokens(c)], [1_100_000, 1_100_000]);
    assert.equal(incomplete(c), false);
    assert.equal(estimateWords(c), '$9.80 to $10.60');
  }
  // A cloud request with no price still counts against the share.
  await write(now, { model: 'unlisted' });
  const { totals } = await costReport('24h', now, books);
  assert.deepEqual([totals.pricedTokens, priceableTokens(totals)], [1_100_000, 2_200_000]);
  assert.equal(estimateWords(totals), '$9.80 to $10.60+');
});

test('a period with only local models has nothing to price', async () => {
  const now = new Date();
  await write(now, { provider: 'ollama', model: 'local-sample' });
  await write(now, { provider: 'lmstudio', model: 'local-sample' });
  const { totals } = await costReport('24h', now, [book(entry({ from: '2026-01-01' }))]);
  assert.deepEqual([totals.tokens, totals.localTokens], [2_200_000, 2_200_000]);
  assert.deepEqual(
    [priceable(totals), priceableTokens(totals), totals.pricedTokens, totals.priced],
    [0, 0, 0, 0]
  );
  assert.equal(incomplete(totals), false);
  assert.equal(estimateWords(totals), null);
  assert.deepEqual(
    gaps(totals).map((g) => [g.why, g.requests]),
    [['local', 2]]
  );
});

test('Sonnet 5.5 before October 7 links to the post that gives its old cache read price', async () => {
  const haiku = 'https://www.anthropic.com/news/claude-haiku-5-5';
  const at = (day: string) => {
    const found = priceFor([PRICES], 'claude', 'claude-sonnet-5-5', new Date(day + 'T12:00:00Z'));
    assert.ok('entry' in found, day);
    return found.entry;
  };
  for (const [day, read] of [
    ['2026-09-28', 0.2],
    ['2026-10-06', 0.2],
    ['2026-10-07', 0.1]
  ] as const) {
    assert.equal(Number(at(day).tiers[0].cacheRead), read, day);
    assert.equal(at(day).sources[0].url, haiku, day);
  }
  // Its own post still backs the start day and the other prices.
  assert.ok(at('2026-09-28').sources.some((s) => s.url.endsWith('/claude-sonnet-5-5')));
  const now = new Date(2026, 11, 20, 15);
  await write(new Date('2026-10-05T18:00:00Z'), { model: 'claude-sonnet-5-5', written: 0 });
  await write(new Date('2026-10-08T18:00:00Z'), { model: 'claude-sonnet-5-5', written: 0 });
  const report = await costReport({ from: '2026-10-04', to: '2026-10-09' }, now);
  // 600,000 tokens read from a cache each time, at $0.20 and then $0.10 a million.
  near(report.totals.parts.cacheRead.high, 0.12 + 0.06);
  assert.deepEqual(
    usedSources(report).map((s) => s.url),
    [haiku]
  );
});

// Codex counts as Uuli saves them: no cache write count.
const codexBook = () =>
  book(
    entry({
      provider: 'codex',
      from: '2026-01-01',
      tiers: [{ ...flat, cacheWrite5m: '12.5', cacheWrite1h: '12.5' }]
    })
  );
const codexRow = { provider: 'codex', written: null };

test('only a Codex chat that could have resumed a thread, with no mark, may repeat turns', () => {
  const row = (over: object = {}) =>
    mayRepeat({
      provider: 'codex',
      purpose: 'chat',
      at: new Date('2026-12-25T12:00:00Z'),
      turnOnly: null,
      ...over
    });
  assert.equal(row(), true);
  assert.equal(row({ turnOnly: false }), true);
  assert.equal(row({ turnOnly: true }), false);
  // Before any Uuli could resume a thread.
  assert.equal(row({ at: new Date('2026-12-19T23:59:59Z') }), false);
  assert.equal(row({ at: new Date('2026-12-20T00:00:00Z') }), true);
  // An install that got the fix late, or never, writes unmarked rows long after it was made.
  for (const day of ['2026-12-31', '2027-01-15', '2027-06-01'])
    assert.equal(row({ at: new Date(day + 'T12:00:00Z') }), true, day);
  // Only chats resume threads, and only Codex saved a thread's total.
  assert.equal(row({ purpose: 'commit-message' }), false);
  for (const provider of ['claude', 'agy', 'grok', 'acp', 'ollama'])
    assert.equal(row({ provider }), false, provider);
});

test('a Codex count that may repeat turns is never priced, whatever its model', () => {
  const made = (over: Partial<Call>) => estimate(call({ ...codexRow, ...over }), [codexBook()]);
  assert.deepEqual(made({ repeats: true }), { why: 'repeated' });
  assert.deepEqual(made({ repeats: true, model: 'unlisted' }), { why: 'repeated' });
  assert.deepEqual(made({ repeats: true, tokens: null }), { why: 'uncounted' });
  assert.ok('low' in made({ repeats: false }));
});

test('older Codex chats stay out of the estimate and the ledger keeps their counts', async () => {
  const books = [codexBook(), book(entry({ from: '2026-01-01' }))];
  const now = new Date(2027, 0, 20, 15);
  // Reliable: before threads could resume, and another use of Codex with no thread to resume.
  await write(new Date('2026-12-18T12:00:00Z'), codexRow);
  await write(new Date('2026-12-24T12:00:00Z'), { ...codexRow, purpose: 'panel' });
  // Legacy, then an install that had not updated two weeks after the fix.
  await write(new Date('2026-12-24T13:00:00Z'), {
    ...codexRow,
    tokens: 9_100_000,
    input: 9_000_000
  });
  await write(new Date('2027-01-13T12:00:00Z'), {
    ...codexRow,
    tokens: 9_100_000,
    input: 9_000_000
  });
  // Corrected, and another provider beside it.
  await write(new Date('2027-01-14T12:00:00Z'), { ...codexRow, turnOnly: true });
  await write(new Date('2027-01-14T13:00:00Z'));
  const saved = async () =>
    (await mem.db.query('select * from egress order by seq')).rows as Record<string, unknown>[];
  const before = await saved();
  const r = await costReport({ from: '2026-12-15', to: '2027-01-20' }, now, books);
  const codex = r.groups.Providers.find((g) => g.provider === 'Codex')!;
  for (const c of [codex, r.groups.Models.find((g) => g.provider === 'Codex')!]) {
    assert.deepEqual([c.requests, c.priced, c.unpriced.repeated], [5, 3, 2]);
    assert.deepEqual(
      [c.tokens, c.unsureTokens, c.pricedTokens],
      [21_500_000, 18_200_000, 3_300_000]
    );
    near(c.low, 3 * (4 + 0.6 + 5));
    near(c.high, 3 * (5 + 0.6 + 5));
    assert.equal(incomplete(c), true);
    assert.equal(estimateWords(c), '$28.80 to $31.80+');
  }
  // The other provider is whole, and the totals say what was left out and why.
  const claude = r.groups.Providers.find((g) => g.provider === 'Claude')!;
  assert.deepEqual([claude.priced, claude.unsureTokens, incomplete(claude)], [1, 0, false]);
  const gap = gaps(r.totals);
  assert.deepEqual(
    gap.map((g) => [g.why, g.requests]),
    [['repeated', 2]]
  );
  assert.match(gap[0].text, /may include earlier turns again/);
  assert.match(costLede(r, now), /^The tokens Uuli can price/);
  assert.equal(priceableTokens(r.totals) - r.totals.unsureTokens, r.totals.pricedTokens);
  // Subscription comparisons read the same split.
  const { providers } = await providerCosts(new Date(2026, 11, 15), now, now, books);
  const given = providers.find((p) => p.provider === 'codex')!;
  assert.deepEqual([given.priced, given.unpriced.repeated, given.high], [3, 2, codex.high]);
  assert.deepEqual(await saved(), before);
});

test('the ledger keeps the mark a finished Codex request gives it, and adds none itself', async () => {
  const send = (done: object) =>
    recorded(
      {
        to: 'codex',
        profile: null,
        model: 'sample-1',
        tools: false,
        bytes: 1,
        pieces: null,
        gate: { exit: 'chat', withheld: () => [] }
      } as unknown as Parameters<typeof recorded>[0],
      async () => ({
        ok: true,
        tokens: 1_100_000,
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        cacheReadTokens: 600_000,
        ...done
      })
    );
  await send({ turnOnly: true });
  await send({});
  const { rows } = await mem.db.query('select turn_only from egress order by seq');
  assert.deepEqual(rows, [{ turn_only: true }, { turn_only: null }]);
  const { totals } = await costReport('24h', new Date(Date.now() + 1000), [codexBook()]);
  assert.deepEqual([totals.priced, totals.unpriced.repeated], [1, 1]);
});

test('a period with only older Codex chats shows no amount', async () => {
  const now = new Date();
  await write(now, codexRow);
  const { totals, ...rest } = await costReport('24h', now, [codexBook()]);
  assert.equal(estimateWords(totals), null);
  assert.deepEqual([totals.high, totals.unsureTokens], [0, 1_100_000]);
  assert.match(costLede({ totals, ...rest }), /^Uuli can’t price any of your AI requests/);
});

test('a price its first page does not list says how it was worked out', async () => {
  const at = (model: string, day: string) => {
    const found = priceFor([PRICES], 'codex', model, new Date(day + 'T12:00:00Z'));
    assert.ok('entry' in found, model);
    return found.entry;
  };
  const old = at('gpt-5.6-sol', '2027-01-02');
  assert.match(old.sources[0].url, /api-priority-processing/);
  // The post that says Fast mode costs twice the standard price for this model.
  assert.ok(old.sources.some((s) => s.url.includes('frontier-with-gpt-5-6')));
  assert.match(old.note!, /^Half of OpenAI’s Fast mode prices/);
  const sol = at('gpt-6.2-sol', '2026-12-01');
  assert.match(sol.sources[0].url, /introducing-gpt-6-1-sol/);
  assert.ok(sol.sources.some((s) => s.url.includes('introducing-gpt-6-2-astra-sol')));
  assert.match(sol.note!, /GPT-6\.1 Sol’s prices/);
  assert.equal(at('gpt-5.6-sol', '2026-10-01').note, undefined);
  const now = new Date();
  for (const model of ['gpt-6.2-sol', 'gpt-6.1-sol'])
    await write(now, { ...codexRow, model, turnOnly: true });
  assert.deepEqual(priceNotes(await costReport('24h', now)), [
    { note: sol.note, names: 'GPT-6.2 Sol' }
  ]);
});

test('a page read on two days is listed once for each, with a key of its own', async () => {
  const now = new Date();
  const again = { ...source, checked: '2026-07-01' };
  const books = [
    book(
      entry({ from: '2026-01-01' }),
      entry({ from: '2026-01-01', models: ['sample-2'] }),
      entry({ from: '2026-01-01', models: ['sample-3'], sources: [again] })
    )
  ];
  for (const model of ['sample-1', 'sample-2', 'sample-3']) await write(now, { model });
  const used = usedSources(await costReport('24h', now, books));
  assert.deepEqual(used.map((s) => [s.url, s.checked]).sort(), [
    [source.url, source.checked],
    [source.url, again.checked]
  ]);
  assert.equal(new Set(used.map(sourceKey)).size, used.length);
  // The view must key its list the same way, or Svelte refuses to draw it.
  const view = readFileSync(new URL('../src/lib/usage/CostView.svelte', import.meta.url), 'utf8');
  assert.match(view, /\{#each sources as s, i \(sourceKey\(s\)\)\}/);
});

test('an empty or unpriced period never shows a made-up zero', async () => {
  const now = new Date();
  const empty = await costReport('7d', now);
  assert.equal(estimateWords(empty.totals), null);
  assert.match(costLede(empty), /no AI requests saved/);
  await write(now, { model: 'unlisted' });
  const unknown = await costReport('7d', now);
  assert.equal(estimateWords(unknown.totals), null);
  assert.match(costLede(unknown), /^Uuli can’t price any of your AI requests /);
});

test('the route answers from the ledger alone and refuses an unknown period', async (t) => {
  const fetched = t.mock.method(globalThis, 'fetch', () => assert.fail('asked the network'));
  const ask = (query: string) =>
    GET({ url: new URL('http://localhost/api/usage/cost' + query) } as Parameters<typeof GET>[0]);
  const res = await ask('?period=30d');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await res.json()).catalogs, [PRICES.version]);
  assert.equal((await (await ask('?period=90d')).json()).buckets.length, 90);
  const today = dayOf(new Date());
  const custom = await (await ask(`?period=custom&from=${addDays(today, -2)}&to=${today}`)).json();
  assert.deepEqual([custom.period, custom.buckets.length], ['custom', 3]);
  await assert.rejects(ask('?period=12y'), { status: 400 });
  await assert.rejects(ask(`?period=custom&from=${today}&to=${addDays(today, -1)}`), {
    status: 400
  });
  assert.equal(fetched.mock.callCount(), 0);
});

test('money never hides a small cost or a range', () => {
  assert.equal(money(0), '$0.00');
  assert.equal(money(0.004), '<$0.01');
  assert.equal(money(1234.5), '$1,234.50');
  assert.equal(moneyRange({ low: 1.001, high: 1.002 }), '$1.00');
  assert.equal(moneyRange({ low: 0.001, high: 2 }), '<$0.01 to $2.00');
});

test('chosen days and 90 days hold the same requests as the Tokens tab', async () => {
  const now = new Date(2026, 11, 20, 15);
  const noon = (day: number) => new Date(2026, 11, day, 12);
  const books = [book(entry({ from: '2026-01-01' }))];
  for (const day of [9, 10, 11, 12, 20]) await write(noon(day));
  await write(new Date(2026, 8, 1, 12));
  const days = { from: '2026-12-10', to: '2026-12-11' } as const;
  for (const [span, requests] of [
    [days, 2],
    ['7d', 1],
    ['90d', 5]
  ] as const) {
    const report = await costReport(span, now, books);
    const tokens = await tokenReport(span, now);
    assert.equal(report.totals.requests, requests);
    assert.equal(report.totals.requests, tokens.views[0].totals.requests);
    assert.deepEqual(
      report.buckets.map((b) => [b.at, b.requests]),
      tokens.views[0].buckets.map((b) => [b.at, b.requests])
    );
    assert.deepEqual([report.period, report.days], [tokens.period, tokens.days]);
    assert.deepEqual(report.coverage, tokens.coverage);
    near(report.totals.high, requests * 10.6);
    assert.equal(dayOf(lastShown(report)), span === days ? days.to : dayOf(now));
  }
  assert.match(
    costLede(await costReport(days, now, books), now),
    /^Your tokens from .* would cost about \$19\.60 to \$21\.20 at API prices\.$/
  );
});

test('each ACP agent has the name the Tokens tab gives it', async () => {
  const now = new Date();
  await write(now, { provider: 'acp', model: 'sample-1' });
  await write(now);
  const report = await costReport('24h', now);
  const named = (await tokenReport('24h', now)).views
    .slice(1)
    .filter((v) => v.totals.requests)
    .map((v) => v.name);
  assert.deepEqual(report.groups.Providers.map((p) => p.name).sort(), named.sort());
});

test('provider costs say how much of a stretch they cover', async () => {
  const now = new Date();
  const ago = (days: number) => new Date(+now - days * 86_400_000);
  const books = [book(entry({ from: '2026-01-01' }))];
  await write(ago(20));
  await write(ago(5));
  await write(ago(4), { model: 'unlisted' });
  await write(ago(3), { provider: 'codex', model: 'unlisted' });
  await write(ago(1));
  const month = await providerCosts(ago(10), ago(2), now, books);
  assert.equal(month.coverage.complete, true);
  const [claude, codex, ...more] = month.providers;
  assert.equal(more.length, 0);
  assert.deepEqual(
    [claude.provider, claude.requests, claude.priced, claude.unpriced.model],
    ['claude', 2, 1, 1]
  );
  near(claude.low, 9.8);
  near(claude.high, 10.6);
  assert.deepEqual([codex.provider, codex.priced, codex.high], ['codex', 0, 0]);
  assert.equal(estimateWords(codex), null);
  // The end is not included, and the ledger cannot answer for time before its first request.
  assert.equal((await providerCosts(ago(10), ago(5), now, books)).providers.length, 0);
  assert.equal((await providerCosts(ago(25), now, now, books)).coverage.complete, false);
  assert.equal((await providerCosts(ago(200), now, now, books)).coverage.complete, false);
  assert.ok(!JSON.stringify(month).includes('private-path'));
});

test('each source is named by its own page', () => {
  assert.equal(sourceName('https://www.prices.example/news/one'), 'prices.example/news/one');
  assert.equal(sourceName('https://docs.prices.example/two/'), 'docs.prices.example/two');
});
