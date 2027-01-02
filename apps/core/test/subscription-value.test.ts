// Subscription value: a typed fee beside the same account's work on the same whole days. Every
// account, estimate and amount here is invented.
import assert from 'node:assert/strict';
import fs, { mkdirSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { delimiter, join } from 'node:path';
import { after, beforeEach, mock, test } from 'node:test';
import { addDays, dayOf, startOfDay, type Day } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { strFromU8, unzipSync } from 'fflate';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('subscription-value', { scan: true });
// The stand-in AI app needs only a disposable working folder, as in codex-resumed-usage.test.ts.
const makeTemp = fs.mkdtempSync;
mock.method(fs, 'mkdtempSync', (prefix: string, options: BufferEncoding) =>
  makeTemp(prefix.includes('uuli-ai-') ? join(root, 'fixture-') : prefix, options)
);
syncBuiltinESMExports();
after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
});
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

useEmbedder(async (texts) => texts.map(() => [1, ...new Array(383).fill(0)]));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { idOf } = await import('#lib/server/chat-models.ts');
const { FEES, removeFee, restoreFees, saveFee, subscriptionReport } =
  await import('#lib/server/ai/subscription-value.ts');
const { callAi } = await import('#lib/server/ai/call.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { fakeCli, sealedAsk } = await import('./fake-cli.ts');
const { LOGINS } = await import('#lib/server/ai/usage-logins.ts');
const { restoreExport, writeExport } = await import('#lib/server/export.ts');
const {
  cadenceOf,
  compare,
  coverage,
  daysWords,
  estimateWords,
  feeDates,
  feeProblem,
  feeShare,
  gapLines,
  HOW_IT_WORKS,
  lastDay,
  multipleWords,
  nextPeriod,
  notice,
  requestWords
} = await import('#lib/usage/subscriptions.ts');
const { changeFee } = await import('#lib/usage/fee-change.ts');
const { record, withHistory } = await import('#lib/server/diagnostics.ts');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { bundle } = await import('#lib/server/diagnostic-export.ts');
const { GET, POST } = await import('../src/routes/api/usage/subscriptions/+server.ts');
type Scope = import('#lib/server/ai/subscription-value.ts').EstimateScope;
type Value = import('#lib/usage/subscriptions.ts').FeeValue;
type Estimate = import('#lib/usage/subscriptions.ts').ApiEstimate;
type FeeDraft = import('#lib/usage/subscriptions.ts').FeeDraft;

const mem = await memory();
const access = { agent: main, sources: {}, folders: [], aiReadsText: true };
for (const a of [work, codex]) await mem.setSetting('dev-ai:' + a.cli + ':' + a.profileDir, true);

const now = new Date();
const today = dayOf(now);
// A finished period of 30 days, well inside what the ledger keeps.
const from = addDays(today, -40);
const to = addDays(today, -11);

/** A row in the ledger, so Uuli knows it was running then. */
async function ran(at: Date) {
  const id = await mem.startEgress({
    to: 'claude',
    purpose: 'chat',
    profile: '.claude',
    model: 'sample-1',
    tools: false,
    bytes: 1,
    withheld: [],
    pieces: null
  } as Parameters<typeof mem.startEgress>[0]);
  await mem.db.query('update egress set at=$2 where id=$1', [id, at.toISOString()]);
}
const noon = (day: Day) => new Date(+startOfDay(day) + 12 * 3_600_000);
const save = (usd: number, over: object = {}) =>
  saveFee({ account: idOf(main), usd, from, to, ...over }, now);
const flat = (usd: number): Estimate => ({
  requests: 4,
  priced: 4,
  partial: 0,
  low: usd,
  high: usd,
  left: [],
  tokens: { priced: 400, reported: 400, unsure: 0 }
});

beforeEach(async () => {
  await mem.db.query('delete from egress');
  await mem.setSetting(FEES, []);
  await mem.setSetting(LOGINS, []);
  await mem.setSetting('access', access);
});

/** A fee shown on 20 December 2026, for the rules that need no ledger. */
const DAY: Day = '2026-12-20';
const value = (over: Partial<Value> = {}, first: Day | null = '2026-01-01'): Value => {
  const period = { from: over.from ?? '2026-11-01', to: over.to ?? '2026-11-30' } as const;
  return {
    id: 'x',
    account: 'a',
    label: 'Orchard',
    cli: 'claude',
    provider: 'Claude',
    connected: true,
    shared: false,
    restored: false,
    unread: null,
    usd: 30,
    estimate: flat(60),
    coverage: coverage(period, DAY, first),
    ...period,
    ...over
  };
};

test('subscription dates ignore incomplete years and recalculate December 9 on selection', () => {
  const today = '2027-01-02';
  for (const day of ['', '0002-12-09', '0020-12-09', '0202-12-09', '20260-12-09']) {
    assert.equal(feeDates(day, today, 'month', today), null);
    assert.equal(feeDates('2026-12-09', day, 'other', today), null);
  }
  assert.equal(feeDates('2027-12-09', today, 'month', today), null);
  const from = '2026-12-09';
  assert.deepEqual(feeDates(from, today, 'month', today), { from, to: '2027-01-08' });
  assert.deepEqual(feeDates(from, today, 'year', today), { from, to: '2027-12-08' });
  assert.deepEqual(feeDates(from, today, 'other', today), { from, to: today });
});

test('a month or a year ends the day before the next one starts', () => {
  for (const [start, every, end] of [
    ['2026-12-01', 'month', '2026-12-31'],
    ['2026-12-15', 'month', '2027-01-14'],
    ['2027-01-31', 'month', '2027-02-27'],
    ['2028-02-29', 'year', '2029-02-27'],
    ['2026-03-01', 'year', '2027-02-28']
  ] as const) {
    assert.equal(lastDay(start, every), end);
    assert.equal(cadenceOf({ from: start, to: end }), every);
  }
  assert.equal(cadenceOf({ from: '2026-12-01', to: '2026-12-30' }), null);
  const fee = { id: 'x', account: 'a', usd: 20 };
  assert.deepEqual(nextPeriod({ ...fee, from: '2026-12-15', to: '2027-01-14' }), {
    account: 'a',
    usd: 20,
    from: '2027-01-15',
    to: '2027-02-14'
  });
  assert.equal(nextPeriod({ ...fee, from: '2026-03-01', to: '2027-02-28' }).to, '2028-02-29');
  assert.equal(nextPeriod({ ...fee, from: '2026-12-01', to: '2026-12-10' }).to, '2026-12-20');
});

test('only whole days that are over and recorded are compared', () => {
  const at = (from: Day, to: Day, first: Day | null = '2026-01-01') =>
    coverage({ from, to }, DAY, first);
  assert.deepEqual(at('2026-11-01', '2026-11-30'), {
    total: 30,
    days: { from: '2026-11-01', to: '2026-11-30' },
    gap: null,
    running: false
  });
  // Today is not over, so it waits.
  assert.deepEqual(at('2026-12-10', '2027-01-09').days, { from: '2026-12-10', to: '2026-12-19' });
  assert.equal(at('2026-12-10', '2027-01-09').running, true);
  assert.equal(at('2026-11-21', DAY).running, true);
  assert.equal(at(DAY, '2027-01-19').gap, 'new');
  // The ledger keeps 90 days: 22 September is the first whole one.
  assert.deepEqual(at('2026-03-01', '2027-02-28').days, { from: '2026-09-22', to: '2026-12-19' });
  assert.equal(at('2026-03-01', '2027-02-28').gap, 'limit');
  assert.equal(at('2026-08-22', '2026-09-21').gap, 'expired');
  assert.equal(at('2026-08-23', '2026-09-22').gap, 'limit');
  // The day of the first record may have begun before it.
  assert.deepEqual(at('2026-11-01', '2026-11-30', '2026-11-10').days?.from, '2026-11-11');
  assert.equal(at('2026-11-01', '2026-11-30', '2026-11-10').gap, 'start');
  assert.equal(at('2026-11-01', '2026-11-30', '2026-11-30').gap, 'unrecorded');
  assert.equal(at('2026-11-01', '2026-11-30', null).gap, 'unrecorded');
});

test('the fee is cut to the days compared, so both sides cover the same ones', () => {
  const whole = value();
  assert.equal(feeShare(whole), 30);
  assert.equal(multipleWords(whole), '2×');
  assert.equal(daysWords(whole), 'All 30 days');
  assert.deepEqual(gapLines(whole, DAY), []);

  // Ten of thirty-one days of a $31 month are $10, never the whole fee.
  const running = value({ usd: 31, from: '2026-12-10', to: '2027-01-09', estimate: flat(25) });
  assert.equal(feeShare(running), 10);
  assert.equal(multipleWords(running), '2.5×');
  assert.equal(daysWords(running), '10 of 31 days');
  // "10 of 31 days" says it, and the info icon says why today is not one of them.
  assert.deepEqual([notice(running, DAY), gapLines(running, DAY)], [null, []]);
  assert.match(HOW_IT_WORKS[0], /Only whole days count, so today is left out/);

  // A year is compared over the 89 whole days the ledger still holds.
  const year = value({ usd: 365, from: '2026-03-01', to: '2027-02-28', estimate: flat(44.5) });
  assert.equal(feeShare(year), 89);
  assert.equal(multipleWords(year), '0.5×');
  assert.match(gapLines(year, DAY)[0], /^Days before 22 Sep are left out, .* keeps 90 days/);
});

test('a multiple says how sure it is, and never rounds a floor up', () => {
  const words = (estimate: Partial<Estimate>, usd = 30) =>
    multipleWords(value({ usd, estimate: { ...flat(60), ...estimate } }));
  assert.equal(words({ low: 60, high: 75 }), '2× to 2.5×');
  assert.equal(words({ low: 60, high: 60.1 }), '2×');
  assert.equal(words({ low: 59.9, high: 75, priced: 3 }), 'At least 1.9×');
  assert.equal(words({ low: 59.9, high: 59.9, partial: 1 }), 'At least 1.9×');
  assert.equal(words({ low: 4500, high: 4500 }), '150×');
  assert.equal(words({ low: 0.1, high: 0.1 }), 'Under 0.01×');
  assert.equal(words({ low: 0.1, high: 0.1, priced: 3 }), 'Not known');
});

test('nothing known is never shown as zero', () => {
  const idle = value({ estimate: { ...flat(0), requests: 0, priced: 0 } });
  assert.equal(estimateWords(idle), 'No requests');
  assert.equal(compare(idle), null);
  assert.equal(multipleWords(idle), 'Not known');

  const unpriced = value({ estimate: { ...flat(0), priced: 0 } });
  assert.equal(estimateWords(unpriced), 'Not known');
  assert.equal(requestWords(unpriced.estimate!), '4 requests, none priced');

  const left = [{ text: 'No token count reported', requests: 1 }];
  const some = value({ estimate: { ...flat(60), priced: 3, left } });
  assert.equal(estimateWords(some), 'At least $60.00');
  assert.equal(requestWords(some.estimate!), '4 requests, 1 not priced');
  assert.deepEqual(gapLines(some, DAY), ['No token count reported (1 request).']);
  const count = (requests: number, priced: number) =>
    requestWords({ ...flat(1), requests, priced });
  assert.deepEqual(
    [count(1, 1), count(1, 0), count(2400, 2400)],
    ['1 request', '1 request, not priced', '2,400 requests']
  );
  const tokens = { priced: 300, reported: 900, unsure: 600 };
  assert.deepEqual(
    gapLines(value({ estimate: { ...flat(60), priced: 3, tokens } }), DAY).at(-1),
    '300 of up to 900 reported tokens are priced.'
  );
  // A floor in dollars is rounded down too, and one under a cent says nothing.
  const floor = (low: number) => estimateWords(value({ estimate: { ...flat(low), priced: 3 } }));
  assert.equal(floor(11.209), 'At least $11.20');
  assert.equal(floor(0.29), 'At least $0.29');
  assert.equal(floor(0.004), 'Not known');

  const waiting = value({ estimate: null });
  assert.equal(estimateWords(waiting), 'Not known');
  assert.equal(notice(waiting, DAY), 'No API price estimate for these days yet.');
  assert.deepEqual(gapLines(waiting, DAY), []);
  const shared = value({ shared: true });
  assert.equal(compare(shared), null);
  assert.match(notice(shared, DAY)!, /can’t tell their requests apart/);
  assert.deepEqual(gapLines(shared, DAY), []);
});

test('a fee needs a real amount and days that do not clash', () => {
  const fees = [{ id: 'x', account: 'a', usd: 20, from, to }];
  const why = (over: object) =>
    feeProblem({ account: 'a', usd: 20, from: addDays(to, 1), to: today, ...over }, fees, today);
  assert.equal(why({}), null);
  assert.equal(why({ usd: 21.6 }), null);
  for (const usd of [0, -5, NaN, 1.005, 100_001]) assert.match(why({ usd })!, /what you paid/);
  assert.match(why({ from: '' })!, /first and last day/);
  assert.match(why({ to: addDays(to, -5), from: to })!, /on or after/);
  assert.match(why({ from: addDays(today, 1), to: addDays(today, 2) })!, /not started/);
  assert.match(why({ from: addDays(today, -1099), to: addDays(today, -1080) })!, /three years/);
  assert.match(why({ to: addDays(to, 367) })!, /a year at most/);
  assert.match(why({ from: to })!, /already has a fee/);
  // Another account can have the same days, and a fee never clashes with itself.
  assert.equal(why({ from: to, account: 'b' }), null);
  assert.equal(why({ from: to, id: 'x' }), null);
});

test('each fee asks for its own account and its own whole days', async () => {
  await ran(noon(addDays(from, -1)));
  await save(30);
  await save(60, { account: idOf(work) });
  await save(31, { account: idOf(codex), from: addDays(today, -4), to: addDays(today, 26) });
  const asked: Scope[] = [];
  const report = await subscriptionReport(async (scope) => {
    asked.push(scope);
    return flat(scope.folder === '.claude' ? 60 : 30);
  }, now);
  const scope = (folder: string) => asked.find((s) => s.folder === folder);
  assert.equal(asked.length, 3);
  assert.deepEqual(scope('.claude'), {
    cli: 'claude',
    folder: '.claude',
    orNone: true,
    from: startOfDay(from),
    until: startOfDay(addDays(to, 1))
  });
  assert.equal(scope('.claude-work')?.orNone, false);
  // Today is still running, so the work so far today waits with its share of the fee.
  assert.deepEqual(
    [scope('.codex')?.from, scope('.codex')?.until],
    [startOfDay(addDays(today, -4)), startOfDay(today)]
  );
  assert.deepEqual(
    report.fees.map((f) => [f.provider, f.usd, multipleWords(f)]).sort((a, b) => +a[1] - +b[1]),
    [
      ['Claude', 30, '2×'],
      ['Codex', 31, '7.5×'],
      ['Claude', 60, '0.5×']
    ]
  );
  assert.deepEqual(
    report.accounts.map((a) => a.provider),
    ['Claude', 'Claude', 'Codex']
  );
});

test('without a ledger, a whole day or an engine, nothing is estimated', async () => {
  const never = () => assert.fail('asked for an estimate');
  await save(30);
  assert.equal((await subscriptionReport(never, now)).fees[0].coverage.gap, 'unrecorded');
  await ran(noon(addDays(from, 3)));
  const [late] = (await subscriptionReport(async () => flat(1), now)).fees;
  assert.deepEqual(late.coverage.days, { from: addDays(from, 4), to });
  assert.equal(late.coverage.gap, 'start');
  assert.equal((await subscriptionReport(null, now)).fees[0].estimate, null);
});

test('two accounts under one ledger name get no estimate', async () => {
  await ran(noon(addDays(from, -1)));
  await save(30);
  const [fee] = (await mem.getSetting<object[]>(FEES))!;
  await mem.setSetting(FEES, [
    fee,
    { ...fee, id: '00000000-0000-4000-8000-000000000001', account: 'gone' }
  ]);
  const { fees } = await subscriptionReport(() => assert.fail('guessed an owner'), now);
  assert.deepEqual(
    fees.map((f) => [f.shared, multipleWords(f)]),
    [
      [true, 'Not known'],
      [true, 'Not known']
    ]
  );
});

test('a fee outlives its account, and an unreadable list is never replaced by a save', async () => {
  await save(30, { account: idOf(codex) });
  const { id } = (await subscriptionReport(null, now)).fees[0];
  await mem.setSetting('access', { ...access, privateMode: true });
  const gone = await subscriptionReport(null, now);
  assert.equal(gone.fees[0].connected, false);
  assert.deepEqual(gone.accounts, []);
  await save(12, { id, account: idOf(codex) });
  assert.equal((await subscriptionReport(null, now)).fees[0].usd, 12);
  await assert.rejects(save(12), /not connected now\. Choose a connected account/);

  await mem.setSetting(FEES, [{ usd: 'lots' }]);
  await assert.rejects(subscriptionReport(null, now));
  await assert.rejects(removeFee(id));
  assert.deepEqual(await mem.getSetting(FEES), [{ usd: 'lots' }]);
});

test('saves made together are all kept, and overlaps are refused', async () => {
  const earlier = { from: addDays(from, -30), to: addDays(from, -1) };
  const results = await Promise.allSettled([save(10), save(11, earlier), save(12)]);
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'fulfilled', 'rejected']
  );
  assert.deepEqual(
    (await subscriptionReport(null, now)).fees.map((f) => f.usd),
    [10, 11]
  );
});

test('an export carries the fees, and a restore adds them without replacing newer ones', async () => {
  const password = 'orchard test 42';
  await save(30);
  await save(40, { account: idOf(work) });
  const saved = await mem.getSetting<{ id: string; account: string }[]>(FEES);
  const { file } = await writeExport(password, join(root, 'exports'), now);

  await mem.setSetting(FEES, []);
  await restoreExport({ path: file }, password);
  assert.deepEqual(await mem.getSetting(FEES), saved);

  // The first was changed since, and the second was replaced by one on the same days.
  const [first, second] = saved!;
  await save(35, { id: first.id });
  await removeFee(second.id);
  await save(45, { account: idOf(work) });
  await restoreExport({ path: file }, password);
  const amounts = async () =>
    (await mem.getSetting<{ usd: number }[]>(FEES))!.map((f) => f.usd).sort();
  assert.deepEqual(await amounts(), [35, 45]);

  // A broken list here is mended, and an edited file brings back only real fees.
  await mem.setSetting(FEES, 'broken');
  await restoreFees([first, { ...second, usd: -1 }, { ...second, folder: 7 }, null], now);
  assert.deepEqual(await amounts(), [30]);
  await restoreFees('broken', now);
  assert.deepEqual(await amounts(), [30]);
  // A fee from years ago is still the person's.
  const old = { ...second, from: addDays(today, -1500), to: addDays(today, -1471) };
  await restoreFees([old], now);
  assert.deepEqual(await amounts(), [30, 40]);
});

test('a fee restored from another computer does not hide the account connected here', async () => {
  await ran(noon(addDays(from, -1)));
  await save(30);
  const [mine] = (await mem.getSetting<object[]>(FEES))!;
  // The same login folder under another home has another account id.
  const id = '00000000-0000-4000-8000-000000000002';
  const theirs = { ...mine, id, account: 'f'.repeat(32), usd: 90 };
  await restoreFees([theirs], now);
  // A second file from that computer is no sign that the account was ever here.
  const next = { ...theirs, id: id.replace(/2$/, '3'), from: addDays(to, 1), to: addDays(to, 5) };
  await restoreFees([next], now);
  const three = (await subscriptionReport(async () => flat(60), now)).fees;
  assert.deepEqual(three.map((f) => [f.usd, f.shared]).sort(), [
    [30, false],
    [90, true],
    [90, true]
  ]);
  await removeFee(next.id);
  const shown = async () =>
    (await subscriptionReport(async () => flat(60), now)).fees
      .map((f) => [f.usd, f.shared, multipleWords(f)])
      .sort((a, b) => +a[0] - +b[0]);
  const apart = [
    [30, false, '2×'],
    [90, true, 'Not known']
  ];
  assert.deepEqual(await shown(), apart);
  assert.ok(!JSON.stringify(await subscriptionReport(null, now)).includes('elsewhere'));

  // Changing its amount keeps it apart. Giving it to the connected account settles it.
  await save(91, { id, account: 'f'.repeat(32) });
  assert.deepEqual(await shown(), [apart[0], [91, true, 'Not known']]);
  await save(60, { id, from: addDays(from, -30), to: addDays(from, -1) });
  assert.ok((await shown()).every(([, shared]) => !shared));

  // With nobody connected under that name, its days here are still not its requests.
  await mem.setSetting(FEES, []);
  await restoreFees([{ ...theirs, folder: '.claude-old' }], now);
  const alone = await subscriptionReport(() => assert.fail('guessed an owner'), now);
  assert.deepEqual(
    alone.fees.map((f) => [f.shared, f.estimate]),
    [[false, null]]
  );
});

/** What Uuli remembers after a login with this folder name, under another home, was here. */
const was = { account: 'a'.repeat(32), cli: 'claude', folder: '.claude' };
const shown = async () =>
  (await subscriptionReport(async () => flat(60), now)).fees
    .map((f) => [f.usd, multipleWords(f)])
    .sort((a, b) => +a[0] - +b[0]);

test('a login that left here keeps its requests from the next one with its name', async () => {
  await ran(noon(addDays(from, -1)));
  await mem.setSetting(LOGINS, [was]);
  await save(30);
  // It never had a fee, so only the remembered login says whose the requests could be.
  assert.deepEqual(await shown(), [[30, 'Not known']]);
  const logins = await mem.getSetting<{ account: string; gone?: Day }[]>(LOGINS);
  assert.equal(logins!.find((l) => l.account === was.account)!.gone, today);

  // Its own fee comes back from an export. It was here, so it is not from another computer.
  const [mine] = (await mem.getSetting<object[]>(FEES))!;
  const id = '00000000-0000-4000-8000-000000000004';
  await restoreFees([{ ...mine, id, account: was.account, usd: 90, elsewhere: true }], now);
  assert.ok(!JSON.stringify(await mem.getSetting(FEES)).includes('elsewhere'));
  assert.deepEqual(await shown(), [
    [30, 'Not known'],
    [90, 'Not known']
  ]);
  // Neither removing that fee nor giving it to the connected account moves the old requests.
  await save(91, { id, from: addDays(to, 1), to: addDays(to, 5) });
  assert.deepEqual((await shown())[0], [30, 'Not known']);
  await removeFee(id);
  assert.deepEqual(await shown(), [[30, 'Not known']]);
});

test('a login that left before the compared days no longer hides the next one', async () => {
  await ran(noon(addDays(from, -1)));
  await save(30);
  for (const [gone, words] of [
    [addDays(from, -1), '2×'],
    [from, 'Not known']
  ] as const) {
    await mem.setSetting(LOGINS, [{ ...was, gone }]);
    assert.deepEqual(await shown(), [[30, words]]);
  }
  // Another name, or another AI with the same name, was never in doubt.
  for (const other of [{ folder: '.claude-old' }, { cli: 'codex' }]) {
    await mem.setSetting(LOGINS, [{ ...was, ...other }]);
    assert.deepEqual(await shown(), [[30, '2×']]);
  }
});

test('a login is remembered without a fee, and an export leaves the list out', async () => {
  await subscriptionReport(null, now);
  const list = async () =>
    (await mem.getSetting<{ account: string; gone?: Day }[]>(LOGINS))!.map((l) => [
      l.account,
      l.gone ?? null
    ]);
  const here = [main, work, codex].map((a) => [idOf(a), null]);
  assert.deepEqual((await list()).sort(), here.sort());
  await mem.setSetting('access', { ...access, privateMode: true });
  await subscriptionReport(null, now);
  assert.ok((await list()).every(([, gone]) => gone === today));
  // Connected again, it is no longer gone.
  await mem.setSetting('access', access);
  await subscriptionReport(null, now);
  assert.ok((await list()).every(([, gone]) => gone === null));

  await mem.setSetting(LOGINS, [was]);
  const { file } = await writeExport('orchard test 42', join(root, 'exports'), now);
  await mem.setSetting(LOGINS, []);
  await restoreExport({ path: file }, 'orchard test 42');
  assert.ok((await list()).every(([account]) => account !== was.account));
});

test('a fee from another computer is like any other once its login was connected here', async () => {
  await ran(noon(addDays(from, -1)));
  await save(30);
  const [mine] = (await mem.getSetting<object[]>(FEES))!;
  const id = '00000000-0000-4000-8000-000000000005';
  await restoreFees([{ ...mine, id, account: was.account, usd: 90 }], now);
  assert.deepEqual(await shown(), [
    [30, '2×'],
    [90, 'Not known']
  ]);
  // That login is then used here and leaves again, so both could own the requests.
  await mem.setSetting(LOGINS, [was]);
  assert.deepEqual(await shown(), [
    [30, 'Not known'],
    [90, 'Not known']
  ]);
  // Under a name nobody else here has had, the requests are its own.
  const old = { ...was, folder: '.claude-old' };
  await mem.setSetting(FEES, []);
  await mem.setSetting(LOGINS, []);
  await restoreFees([{ ...mine, id, ...old, usd: 90 }], now);
  assert.deepEqual(await shown(), [[90, 'Not known']]);
  await mem.setSetting(LOGINS, [old]);
  assert.deepEqual(await shown(), [[90, '0.67×']]);
});

test('the route saves, changes and removes a fee without the network or a folder name', async (t) => {
  const fetched = t.mock.method(globalThis, 'fetch', () => assert.fail('asked the network'));
  const secret = 7654.32;
  const db = openHistory(join(root, 'fee-events'));
  t.after(() => db.close());
  const post = (body: unknown) =>
    POST({
      request: new Request('http://localhost/api/usage/subscriptions', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    });
  await withHistory(db, async () => {
    const fee = { account: idOf(work), usd: secret, from, to };
    const res = await post({ action: 'save', fee });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const text = await res.text();
    for (const hidden of ['.claude', home]) assert.ok(!text.includes(hidden), hidden);
    const { id } = JSON.parse(text).fees[0];
    await post({ action: 'save', fee: { ...fee, id, usd: 20 } });
    assert.deepEqual(
      (await (await GET()).json()).fees.map((f: { id: string; usd: number }) => [f.id, f.usd]),
      [[id, 20]]
    );
    for (const body of [
      null,
      { action: 'drop' },
      { action: 'save' },
      { action: 'save', fee: { ...fee, folder: '/etc' } },
      { action: 'save', fee: { ...fee, account: 'nobody', from: today, to: today } }
    ])
      await assert.rejects(post(body), { status: 400 });
    assert.deepEqual((await (await post({ action: 'remove', id })).json()).fees, []);
    await mem.setSetting(FEES, 'broken');
    await assert.rejects(post({ action: 'remove', id }), { status: 500 });
    await assert.rejects(GET());
    // @ts-expect-error an amount cannot travel with the outcome
    record('usage.fee', { action: 'save', outcome: 'done', usd: secret });
  });
  const events = db.read(0);
  assert.deepEqual(
    events.filter((r) => r.event === 'usage.fee').map((r) => r.data),
    [
      { action: 'save', outcome: 'done' },
      { action: 'save', outcome: 'done' },
      { action: 'remove', outcome: 'done' },
      { action: 'remove', outcome: 'failed' }
    ]
  );
  assert.ok(events.some((r) => r.event === 'usage.failed'));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"event":"usage.fee"/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(String(secret)));
  assert.equal(fetched.mock.callCount(), 0);
});

/** A real request through one login, as a chat or the sorter sends it. */
async function asked(profileDir: string) {
  useCliRunner(fakeCli(() => ({ text: 'done' })).runner);
  try {
    const agent = { cli: 'claude' as const, profileDir };
    const r = await callAi({
      ...(await sealedAsk('sort', 'Sort.', 'hello')),
      agent,
      ms: 5000
    });
    assert.equal(r.ok, true);
  } finally {
    useCliRunner(null);
  }
}

test('a login that came back and sent unseen keeps those requests when it leaves again', async () => {
  // Another home's login with the same folder name, last found gone yesterday.
  const dir = join(root, 'old-home', '.claude');
  mkdirSync(dir, { recursive: true });
  const old = {
    account: idOf({ cli: 'claude', profileDir: dir }),
    cli: 'claude',
    folder: '.claude'
  };
  await ran(noon(addDays(today, -2)));
  await mem.setSetting(LOGINS, [{ ...old, gone: addDays(today, -1) }]);
  // It is used today with nobody opening the card, and is gone again when the card is next read.
  await asked(dir);
  const later = noon(addDays(today, 12));
  await saveFee({ account: idOf(main), usd: 30, from: today, to: addDays(today, 9) }, later);
  const words = async () =>
    (await subscriptionReport(async () => flat(60), later)).fees.map(multipleWords);
  assert.deepEqual(await words(), ['Not known']);
  const list = await mem.getSetting<{ account: string; gone?: Day }[]>(LOGINS);
  assert.equal(list!.find((l) => l.account === old.account)!.gone, dayOf(later));

  // Days after it was found gone this time are the connected login's alone.
  const after = noon(addDays(today, 25));
  const next = { from: addDays(today, 13), to: addDays(today, 22) };
  await saveFee({ account: idOf(main), usd: 30, ...next }, after);
  const fees = (await subscriptionReport(async () => flat(60), after)).fees;
  assert.deepEqual(fees.map(multipleWords), ['2×', 'Not known']);
});

test('a login nobody saw connected is remembered from its first request', async () => {
  const dir = join(root, 'new-home', '.claude');
  mkdirSync(dir, { recursive: true });
  await asked(dir);
  const logins = () => mem.getSetting<{ account: string; gone?: Day }[]>(LOGINS);
  const entry = { account: idOf({ cli: 'claude', profileDir: dir }), cli: 'claude' };
  assert.deepEqual(await logins(), [{ ...entry, folder: '.claude' }]);
  // Nothing is written again while nothing changed.
  const writes = mock.method(mem.db, 'query');
  await asked(dir);
  const sent = writes.mock.calls.map(({ arguments: [sql, params] }) => [sql, params?.[0]]);
  assert.ok(sent.some(([sql, key]) => String(sql).startsWith('select') && key === LOGINS));
  assert.ok(!sent.some(([sql, key]) => String(sql).startsWith('insert') && key === LOGINS));
  writes.mock.restore();
});

test('past logins that cannot be read are kept, and what could be theirs is not known', async () => {
  const good = { ...was, folder: '.claude-old', gone: addDays(from, 3) };
  const later = noon(addDays(today, 12));
  const next = { from: addDays(today, 1), to: addDays(today, 10) };
  for (const broken of ['broken', 7, { account: 1 }, [good, { ...was, gone: 'soon' }, null]]) {
    await mem.db.query('delete from egress');
    await mem.setSetting(FEES, []);
    await ran(noon(addDays(from, -1)));
    await mem.setSetting(LOGINS, broken);
    // A request still goes out, and a save and a restore still work.
    await asked(main.profileDir);
    await save(30);
    await restoreFees([], now);
    const never = () => assert.fail('guessed whose requests these are');
    const [fee] = (await subscriptionReport(never, now)).fees;
    assert.deepEqual([fee.unread, fee.estimate, fee.shared], [today, null, false]);
    assert.equal(multipleWords(fee), 'Not known');
    assert.match(
      notice(fee, today)!,
      /couldn’t read some past logins on .* can’t compare this period/
    );

    const list = (await mem.getSetting<Record<string, unknown>[]>(LOGINS))!;
    const bad = Array.isArray(broken) ? broken.slice(1) : [broken];
    assert.deepEqual(
      list.filter((l) => l.unread),
      [{ unread: today, saved: bad }]
    );
    if (Array.isArray(broken))
      assert.deepEqual(
        list.filter((l) => l.gone),
        [good]
      );

    // It starts again by itself: a period after that day is compared, the older one never is.
    await saveFee({ account: idOf(main), usd: 30, ...next }, later);
    // That day itself may hold requests from before the list was found unreadable.
    await saveFee({ account: idOf(main), usd: 30, from: today, to: today }, later);
    const fees = (await subscriptionReport(async () => flat(60), later)).fees;
    assert.deepEqual(
      fees.map((f) => [f.unread, multipleWords(f)]),
      [
        [null, '2×'],
        [today, 'Not known'],
        [today, 'Not known']
      ]
    );
  }
});

test('the fee of a login lost from the list hides only the days it could have used', async () => {
  await ran(noon(addDays(from, -1)));
  await save(30);
  const [mine] = (await mem.getSetting<object[]>(FEES))!;
  const id = '00000000-0000-4000-8000-000000000006';
  await mem.setSetting(FEES, [mine, { ...mine, id, account: was.account, usd: 90 }]);
  await mem.setSetting(LOGINS, 'broken');
  assert.deepEqual(await shown(), [
    [30, 'Not known'],
    [90, 'Not known']
  ]);
  const later = noon(addDays(today, 12));
  const next = { from: addDays(today, 1), to: addDays(today, 10) };
  await saveFee({ account: idOf(main), usd: 20, ...next }, later);
  const { fees } = await subscriptionReport(async () => flat(60), later);
  assert.equal(multipleWords(fees.find((f) => f.usd === 20)!), '3×');
});

test('a restored fee with no login here says how to settle it', async () => {
  await ran(noon(addDays(from, -1)));
  await save(30);
  const [mine] = (await mem.getSetting<object[]>(FEES))!;
  const id = '00000000-0000-4000-8000-000000000007';
  await mem.setSetting(FEES, []);
  const theirs = { ...mine, id, account: was.account, folder: '.claude-old' };
  await restoreFees([theirs], now);
  const only = async () => (await subscriptionReport(async () => flat(60), now)).fees[0];
  const note = notice(await only(), today)!;
  assert.match(note, /^This restored fee has no matching login here/);
  assert.match(note, /Choose Change to pick its account, or connect it first/);
  // Picking the connected account is all it takes.
  await save(30, { id });
  assert.deepEqual([(await only()).restored, multipleWords(await only())], [false, '2×']);
  // With no day to compare, its login is not what is missing.
  const none = coverage({ from: '2026-03-01', to: '2026-03-31' }, DAY, null);
  assert.match(notice(value({ restored: true, coverage: none }), DAY)!, /keeps 90 days/);
});

test('a kept change with a failed refresh is not a failed change', async (t) => {
  const route: typeof fetch = async (_, init) => {
    try {
      return await POST({ request: new Request('http://localhost/', init) });
    } catch (e) {
      const { status, body } = e as { status: number; body: object };
      return Response.json(body, { status });
    }
  };
  const fee = { account: idOf(main), usd: 30, from, to };
  const change = (body: FeeDraft) => changeFee('/', { action: 'save', fee: body }, route);
  const query = mem.db.query.bind(mem.db);
  const broken = t.mock.method(mem.db, 'query', (sql: string, ...rest: unknown[]) =>
    sql.includes('min(at)') ? Promise.reject(new Error(home)) : query(sql, ...(rest as []))
  );
  assert.deepEqual(await change(fee), { kept: true, report: null });
  broken.mock.restore();
  const [saved] = (await subscriptionReport(null, now)).fees;
  assert.equal(saved.usd, 30);

  // A refusal gives its own reason, and a save that fails gives none of its error.
  const why = async (body: FeeDraft) => {
    const outcome = await change(body);
    assert.ok(!outcome.kept);
    return outcome.problem;
  };
  assert.match(await why(fee), /already has a fee .* Change that one/);
  assert.match(await why({ ...fee, id: saved.id.replace(/^./, 'x') }), /amount and the dates/);
  assert.match(await why({ ...fee, account: 'nobody', from: today, to: today }), /not connected/);
  const unknown = { ...fee, id: '00000000-0000-4000-8000-000000000008' };
  assert.match(await why(unknown), /already removed/);
  const failing = t.mock.method(mem.db, 'query', (sql: string, ...rest: unknown[]) =>
    sql.startsWith('insert into settings')
      ? Promise.reject(new Error(home))
      : query(sql, ...(rest as []))
  );
  assert.equal(
    await why({ ...fee, from: today, to: today }),
    'Uuli couldn’t save this fee. Try again.'
  );
  failing.mock.restore();
  assert.equal((await subscriptionReport(null, now)).fees.length, 1);
  const list = Array.from({ length: 200 }, (_, n) => ({
    ...fee,
    id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
    account: 'past-' + n,
    cli: 'codex',
    folder: '.past',
    label: 'Past'
  }));
  await mem.setSetting(FEES, list);
  assert.match(await why(fee), /up to 200 fees\. Remove an old one/);

  // With no answer at all, nobody can say, so it never says the change failed.
  const lost = await changeFee('/', { action: 'remove', id: saved.id }, () =>
    Promise.reject(new TypeError('offline'))
  );
  assert.ok(!lost.kept);
  assert.match(lost.problem, /may already be removed\. Check the list/);
  // Words from anything but a refusal are never shown.
  const odd = await changeFee('/', { action: 'remove', id: saved.id }, async () =>
    Response.json({ message: home }, { status: 500 })
  );
  assert.deepEqual(odd, { kept: false, problem: 'Uuli couldn’t remove this fee. Try again.' });
});
