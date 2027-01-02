// Subscription value on the Cost tab's own engine: real ledger rows, priced for one login at a time.
// Every login, price and amount here is invented.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { delimiter, join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { addDays, dayOf, startOfDay, type Day } from '@uuli/contract';
import { compile, compileModule } from 'svelte/compiler';
import { render } from 'svelte/server';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('subscription-cost', { scan: true });
const home = process.env.UULI_SCAN_HOME!;
const bin = join(home, 'bin');
mkdirSync(bin);
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
for (const name of ['claude', 'codex'])
  writeFileSync(join(bin, name), '#!/bin/sh\n', { mode: 0o700 });
function profile(name: string, file: string) {
  const dir = join(home, '.' + name);
  mkdirSync(dir);
  writeFileSync(join(dir, file), file.endsWith('.json') ? '{}' : '');
  return dir;
}
const main = { cli: 'claude' as const, profileDir: profile('claude', 'settings.json') };
const work = { cli: 'claude' as const, profileDir: profile('claude-work', 'settings.json') };
const codex = { cli: 'codex' as const, profileDir: profile('codex', 'config.toml') };
const codexWork = { cli: 'codex' as const, profileDir: profile('codex-work', 'config.toml') };

const { parseCatalog } = await import('#lib/server/ai/prices.ts');
const rate = (input: string) => ({
  maxPrompt: null,
  input,
  cacheRead: '1',
  cacheWrite5m: input,
  cacheWrite1h: input,
  output: '50'
});
const entry = (provider: string, name: string, tier: object) => ({
  provider,
  name,
  models: [name],
  basis: 'announced',
  from: '2026-01-01',
  tiers: [tier],
  sources: [{ url: 'https://prices.example/models', checked: '2026-05-01' }]
});
const book = (input = '10') =>
  parseCatalog({
    schema: 1,
    version: 1,
    published: '2026-08-01',
    currency: 'USD',
    entries: [
      entry('claude', 'sample-1', rate(input)),
      // Nobody checked its cache read price.
      entry('claude', 'sample-2', { ...rate(input), cacheRead: undefined }),
      entry('codex', 'sample-1', rate(input))
    ]
  });
let prices = book();
const currentPrices = mock.fn(async () => prices);
mock.module('#lib/server/ai/price-updates.ts', { namedExports: { currentPrices } });

const { memory } = await import('@uuli/memory');
const { idOf } = await import('#lib/server/chat-models.ts');
const { costEstimator, FEES, saveFee, subscriptionReport } =
  await import('#lib/server/ai/subscription-value.ts');
const { LOGINS } = await import('#lib/server/ai/usage-logins.ts');
const { providerCosts } = await import('#lib/server/ai/usage-cost.ts');
const {
  compare,
  daysWords,
  estimateWords,
  feeShare,
  gapLines,
  HOW_IT_WORKS,
  multipleWords,
  requestWords,
  WHOSE_WORK
} = await import('#lib/usage/subscriptions.ts');
const hooks = registerHooks({
  load(url, context, next) {
    const build = url.endsWith('.svelte')
      ? compile
      : url.endsWith('.svelte.js')
        ? compileModule
        : undefined;
    if (!build) return next(url, context);
    const filename = fileURLToPath(url);
    return {
      shortCircuit: true,
      format: 'module',
      source: build(readFileSync(filename, 'utf8'), { filename, generate: 'server' }).js.code
    };
  }
});
const { default: Card } = await import('#lib/usage/SubscriptionCard.svelte');
hooks.deregister();
const { GET } = await import('../src/routes/api/usage/subscriptions/+server.ts');
const cost = await import('../src/routes/api/usage/cost/+server.ts');
const mem = await memory();
type Login = typeof main | typeof codex;

// Codex chats before 20 December 2026 could not repeat turns, so these tests keep one clock after it.
const NOW = new Date(2027, 0, 25, 15);
const FROM: Day = '2026-12-25';
const TO: Day = '2027-01-23';
const noon = (day: Day) => new Date(+startOfDay(day) + 12 * 3_600_000);

interface Row {
  to?: string;
  profile?: string | null;
  model?: string;
  purpose?: string;
  tokens?: number | null;
  cached?: number;
  turnOnly?: boolean | null;
}
/** One finished request: 1M tokens in and 100K out is $15 at the sample price. */
async function ran(day: Day, row: Row = {}) {
  const { to = 'claude', profile = '.claude', model = 'sample-1', purpose = 'chat' } = row;
  const tokens = row.tokens === undefined ? 1_100_000 : row.tokens;
  const counted = tokens !== null;
  // Straight in, since the ledger drops what is old by the real clock each time it writes.
  await mem.db.query(
    `insert into egress (id, at, purpose, to_ai, profile, model, bytes, ok, ms, tokens,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, turn_only)
     values (gen_random_uuid()::text, $1, $2, $3, $4, $5, 1, true, 1, $6, $7, $8, $9, $10, $11)`,
    [
      noon(day).toISOString(),
      purpose,
      to,
      profile,
      model,
      tokens,
      counted ? tokens - 100_000 : null,
      counted ? 100_000 : null,
      counted ? (row.cached ?? 0) : null,
      counted ? 0 : null,
      row.turnOnly ?? null
    ]
  );
}
const turn: Row = { to: 'codex', profile: '.codex', turnOnly: true };
/** A project chat picked up again with no earlier total to take away: no count at all. */
const resumed: Row = { ...turn, tokens: null };
/** A chat saved by an older Uuli, whose count may hold earlier turns again. */
const repeated: Row = { ...turn, turnOnly: null, tokens: 9_100_000 };

const pay = (login: Login, usd: number, from = FROM, to = TO, now = NOW) =>
  saveFee({ account: idOf(login), usd, from, to }, now);
const report = (catalogs = [book()]) => subscriptionReport(costEstimator(NOW, catalogs), NOW);
/** The one fee with this amount. */
const paid = async (usd: number) => (await report()).fees.find((f) => f.usd === usd)!;

beforeEach(async () => {
  prices = book();
  currentPrices.mock.resetCalls();
  await mem.db.query('delete from egress');
  await mem.setSetting(FEES, []);
  await mem.setSetting(LOGINS, []);
  for (const a of [main, work, codex, codexWork])
    await mem.setSetting('dev-ai:' + a.cli + ':' + a.profileDir, true);
  await mem.setSetting('access', { agent: main, sources: {}, folders: [], aiReadsText: true });
  // Uuli was running before every period here.
  await ran('2026-12-01', { to: 'ollama', profile: null });
});

test('two logins of one provider each get their own requests, never its total', async () => {
  await ran('2027-01-02');
  // The default login is saved without a name by some requests.
  await ran('2027-01-03', { profile: null });
  await ran('2027-01-04', { profile: '.claude-work' });
  await ran('2027-01-05', { profile: '.claude-work', model: 'unlisted' });
  // A login nobody added a fee for, and days outside the period.
  await ran('2027-01-06', { profile: '.claude-old' });
  await ran('2026-12-24');
  await ran('2027-01-24');
  await pay(main, 10);
  await pay(work, 30);
  await pay(codex, 20);

  const [mine, theirs, idle] = [await paid(10), await paid(30), await paid(20)];
  assert.deepEqual([mine.estimate?.requests, mine.estimate?.low], [2, 30]);
  assert.equal(multipleWords(mine), '3×');
  assert.deepEqual(gapLines(mine, '2027-01-25'), []);
  assert.deepEqual([theirs.estimate?.requests, theirs.estimate?.low], [2, 15]);
  assert.equal(multipleWords(theirs), 'At least 0.5×');
  assert.equal(estimateWords(idle), 'No requests');

  // With the third login, they add up to the provider's total, which is shown for none of them.
  const until = startOfDay(addDays(TO, 1));
  const { providers, coverage } = await providerCosts(startOfDay(FROM), until, NOW, [book()]);
  assert.equal(coverage.complete, true);
  assert.deepEqual(
    providers.map((p) => [p.provider, p.requests, p.low]),
    [['claude', 5, 60]]
  );
});

test('a resumed Codex project chat with no count makes the value a floor', async () => {
  await ran('2027-01-02', turn);
  await ran('2027-01-03', resumed);
  await ran('2027-01-04', resumed);
  await pay(codex, 10);
  const fee = await paid(10);
  // Nothing is partly priced, so only the request counts say that some are missing.
  assert.deepEqual(
    [fee.estimate?.requests, fee.estimate?.priced, fee.estimate?.partial],
    [3, 1, 0]
  );
  assert.equal(estimateWords(fee), 'At least $15.00');
  assert.equal(multipleWords(fee), 'At least 1.5×');
  assert.equal(compare(fee)?.atLeast, true);
  assert.equal(requestWords(fee.estimate!), '3 requests, 2 not priced');
  assert.deepEqual(gapLines(fee, '2027-01-25'), ['No token count reported (2 requests).']);
});

test('Codex counts that may repeat turns are in no amount and the card says so', async () => {
  await ran('2027-01-02', turn);
  await ran('2027-01-03', repeated);
  await ran('2027-01-04', resumed);
  // Only chats resume threads, so another use of Codex is whole without the mark.
  await ran('2027-01-05', { ...turn, purpose: 'panel', turnOnly: null });
  await pay(codex, 10);
  const fee = await paid(10);
  const e = fee.estimate!;
  assert.deepEqual([e.requests, e.priced, e.partial, e.low, e.high], [4, 2, 0, 30, 30]);
  assert.deepEqual(e.tokens, { priced: 2_200_000, reported: 11_300_000, unsure: 9_100_000 });
  assert.equal(multipleWords(fee), 'At least 3×');
  const lines = gapLines(fee, '2027-01-25');
  assert.equal(requestWords(e), '4 requests, 2 not priced');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], 'No token count reported (1 request).');
  assert.match(lines[1], /may include earlier turns again.* \(1 request\)\.$/);
  assert.equal(lines[2], '2.2M of up to 11.3M reported tokens are priced.');
});

for (const [name, rows] of [
  ['resumed', [resumed, resumed]],
  ['repeated', [repeated]],
  ['resumed and repeated', [resumed, repeated]]
] as const)
  test(`only ${name} Codex chats give no amount and no multiple`, async () => {
    for (const row of rows) await ran('2027-01-02', row);
    await pay(codex, 10);
    const fee = await paid(10);
    assert.deepEqual([fee.estimate?.requests, fee.estimate?.priced], [rows.length, 0]);
    assert.equal(estimateWords(fee), 'Not known');
    assert.equal(multipleWords(fee), 'Not known');
    assert.equal(compare(fee), null);
    assert.match(requestWords(fee.estimate!), /(none|not) priced$/);
    assert.ok(gapLines(fee, '2027-01-25').length);
  });

test('one Codex login’s uncertain chats never touch another’s value', async () => {
  await ran('2027-01-02', turn);
  for (const row of [repeated, resumed])
    await ran('2027-01-03', { ...row, profile: '.codex-work' });
  await pay(codex, 10);
  await pay(codexWork, 20);
  const [clean, unsure] = [await paid(10), await paid(20)];
  assert.equal(multipleWords(clean), '1.5×');
  assert.deepEqual(gapLines(clean, '2027-01-25'), []);
  assert.equal(multipleWords(unsure), 'Not known');
});

test('an unchecked cache price leaves a floor, with the tokens it left out', async () => {
  await ran('2027-01-02', { model: 'sample-2', cached: 400_000 });
  await pay(main, 10);
  const fee = await paid(10);
  assert.deepEqual([fee.estimate?.priced, fee.estimate?.partial], [1, 1]);
  assert.equal(estimateWords(fee), 'At least $11.00');
  const lines = gapLines(fee, '2027-01-25');
  assert.match(lines[0], /^Cache tokens with no checked price.* \(1 request\)\.$/);
  assert.equal(lines[1], '700.0K of 1.1M reported tokens are priced.');
});

test('requests of a login that left never raise the value of the next one with its name', async () => {
  const was = { account: 'a'.repeat(32), cli: 'claude', folder: '.claude' };
  await ran('2027-01-02');
  await ran('2027-01-12');
  await pay(main, 10);
  await pay(work, 20);
  assert.equal(multipleWords(await paid(10)), '3×');
  // The ledger has one name for both logins, so the first request could be the old one's.
  await mem.setSetting(LOGINS, [{ ...was, gone: '2027-01-08' }]);
  const mixed = await paid(10);
  assert.deepEqual([mixed.shared, mixed.estimate], [true, null]);
  assert.equal(multipleWords(mixed), 'Not known');
  // A login under another name keeps its own answer.
  assert.equal((await paid(20)).shared, false);
  // A period that starts after it left is the connected login's alone.
  await pay(main, 15, '2027-01-24', '2027-01-24');
  await ran('2027-01-24');
  assert.equal(multipleWords(await paid(15)), '1×');
});

/** The words on the card, as a person reads them. */
const card = async () =>
  render(Card, { props: { report: await report() } as never })
    .body.replace(/<!--.*?-->|<[^>]+>/gs, ' ')
    .replace(/\s+/g, ' ');

test('a folder signed in to another account counts all its work, and the card says so', async () => {
  await ran('2027-01-02');
  await pay(main, 10);
  const before = idOf(main);
  // The same folder, made again for somebody else's account. Nothing Uuli keeps can show it.
  rmSync(main.profileDir, { recursive: true });
  mkdirSync(main.profileDir);
  writeFileSync(join(main.profileDir, 'settings.json'), '{"account":"another"}');
  await ran('2027-01-12');
  assert.equal(idOf(main), before);
  const fee = await paid(10);
  assert.deepEqual([fee.shared, fee.estimate?.requests], [false, 2]);
  assert.equal(multipleWords(fee), '3×');
  const words = await card();
  assert.ok(words.includes('3×'));
  assert.ok(words.includes(WHOSE_WORK));
  assert.doesNotMatch(words, /same account/);
});

test('a known second login hides its days on the card, and clear days stay', async () => {
  const was = { account: 'a'.repeat(32), cli: 'claude', folder: '.claude', gone: '2027-01-08' };
  await ran('2027-01-02');
  await ran('2027-01-12');
  await ran('2027-01-13');
  await mem.setSetting(LOGINS, [was]);
  await pay(main, 10, FROM, '2027-01-08');
  await pay(main, 15, '2027-01-09', TO);
  assert.equal(multipleWords(await paid(10)), 'Not known');
  assert.equal(multipleWords(await paid(15)), '2×');
  const words = await card();
  assert.ok(words.includes('Two logins share a folder name'));
  assert.ok(words.includes('2×') && !words.includes('1.5×'));
  assert.ok(words.includes(WHOSE_WORK));
});

test('the card keeps its details behind named info buttons, and what matters in view', async () => {
  await ran('2027-01-02', turn);
  await ran('2027-01-04', resumed);
  await pay(codex, 10);
  const { body } = render(Card, { props: { report: await report() } as never });
  const buttons = [...body.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(buttons.includes('How subscription value is worked out'));
  assert.ok(buttons.some((label) => label.startsWith('What is left out for ')));
  const words = await card();
  for (const line of [...HOW_IT_WORKS, ...gapLines(await paid(10), '2027-01-25')])
    assert.ok(!words.includes(line), line);
  assert.doesNotMatch(words, /days that are over/);
  for (const shown of [WHOSE_WORK, 'At least 1.5×', '2 requests, 1 not priced'])
    assert.ok(words.includes(shown), shown);
});

test('models on this computer are never a plan’s requests', async () => {
  await ran('2027-01-02', { to: 'ollama', profile: null });
  await ran('2027-01-02', { to: 'lmstudio', profile: '.claude' });
  await pay(main, 10);
  assert.equal(estimateWords(await paid(10)), 'No requests');
  await ran('2027-01-03');
  const mixed = await paid(10);
  assert.equal(mixed.estimate?.requests, 1);
  assert.equal(multipleWords(mixed), '1.5×');
});

test('a period the ledger joined late compares the same days on both sides', async () => {
  await mem.db.query('delete from egress');
  // The first day on record may have begun before it, so it counts on neither side.
  await ran('2027-01-08');
  await ran('2027-01-10');
  await pay(main, 30);
  const fee = await paid(30);
  assert.equal(daysWords(fee), '15 of 30 days');
  assert.deepEqual([feeShare(fee), fee.estimate?.requests, fee.estimate?.low], [15, 1, 15]);
  assert.equal(multipleWords(fee), '1×');
  const { days } = fee.coverage;
  const until = startOfDay(addDays(days!.to, 1));
  const { coverage } = await providerCosts(startOfDay(days!.from), until, NOW, [book()]);
  assert.equal(coverage.complete, true);
});

test('no fee asks for no estimate, and a fee of nothing is refused', async () => {
  await ran('2027-01-02');
  const never = () => assert.fail('asked for an estimate');
  assert.deepEqual((await subscriptionReport(never, NOW)).fees, []);
  await assert.rejects(pay(main, 0), /what you paid/);
  assert.deepEqual((await subscriptionReport(never, NOW)).fees, []);
});

test('the route uses the Cost tab’s prices, read once for every fee', async () => {
  const today = dayOf(new Date());
  const [from, to] = [addDays(today, -20), addDays(today, -11)];
  await mem.db.query('delete from egress');
  await ran(addDays(from, -2));
  await ran(addDays(from, 1));
  await ran(addDays(from, 2), { profile: '.claude-work' });
  await pay(main, 30, from, to, new Date());
  await pay(work, 60, from, to, new Date());
  const shown = async () =>
    (await (await GET()).json()).fees
      .map((f: Parameters<typeof multipleWords>[0]) => [f.usd, f.estimate?.high, multipleWords(f)])
      .sort((a: number[], b: number[]) => a[0] - b[0]);
  assert.deepEqual(await shown(), [
    [30, 15, '0.5×'],
    [60, 15, '0.25×']
  ]);
  assert.equal(currentPrices.mock.callCount(), 1);

  // A download changes both tabs together.
  prices = book('40');
  assert.deepEqual(await shown(), [
    [30, 45, '1.5×'],
    [60, 45, '0.75×']
  ]);
  const url = new URL(`http://localhost/api/usage/cost?period=custom&from=${from}&to=${to}`);
  const { totals } = await (
    await cost.GET({ url } as unknown as Parameters<typeof cost.GET>[0])
  ).json();
  assert.equal(totals.high, 90);
});
