// The price update switch: what it may ask for, when, and what it may keep. Every request here is
// answered by a stand-in, and every price, host and key is invented.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, beforeEach, mock, test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { useThrowawayHome } from './home.ts';

const home = useThrowawayHome('price-updates', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { PRICES } = await import('#lib/server/ai/price-catalog.ts');
const prices = await import('#lib/server/ai/price-updates.ts');
const { checkPrices, currentPrices, liveFeed, priceStatus, setPriceUpdates } = prices;
const { toLabel } = await import('#lib/server/ai/purposes.ts');
const { GET, POST } = await import('../src/routes/api/usage/prices/+server.ts');
const cost = await import('../src/routes/api/usage/cost/+server.ts');
const privateMode = await import('../src/routes/api/private-mode/+server.ts');
const { record, withHistory } = await import('#lib/server/diagnostics.ts');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { bundle } = await import('#lib/server/diagnostic-export.ts');
const { Reporter } = await import('#lib/server/telemetry.ts');
const { priceWords } = await import('#lib/usage/cost.ts');
const mem = await memory();
// `memory()` wraps the one database anew on each call, so a stand-in goes on what they share.
const ledger: typeof mem = Object.getPrototypeOf(mem);

const KEY = 'price-updates';
const pair = generateKeyPairSync('ed25519');
const feed = {
  url: 'https://prices.example/v1.json',
  keys: new Map<string, KeyObject>([['test', pair.publicKey]])
};
const catalog = (version: number, input = '7') => ({
  schema: 1,
  version,
  published: '2027-02-01',
  currency: 'USD',
  entries: [
    {
      provider: 'claude',
      name: 'Sample',
      models: ['sample-1'],
      basis: 'announced',
      from: '2027-01-15',
      tiers: [{ maxPrompt: null, input, output: '9' }],
      sources: [{ url: 'https://prices.example/models', checked: '2027-02-01' }]
    }
  ]
});
function signed(raw: object, { key = 'test', by = pair.privateKey } = {}) {
  const text = JSON.stringify(raw);
  const signature = sign(null, Buffer.from(text), by).toString('base64');
  return JSON.stringify({ schema: 1, key, signature, catalog: text });
}

type Reply = (init: RequestInit) => Response | Promise<Response>;
let reply: Reply;
const realFetch = globalThis.fetch;
const asked = mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit = {}) =>
  reply(init)
);
after(() => mock.restoreAll());
const count = () => asked.mock.callCount();
const answers =
  (body: string, status = 200): Reply =>
  () =>
    new Response(body, { status });
/** Waits for every check already started, such as the one turning the switch on begins. */
const settle = () => checkPrices(feed);
/** Moves the last request back, as if that much time had passed. */
const pass = (hours: number) =>
  mem.db.query(`update egress set at = at - $1 * interval '1 hour'`, [hours]);
const rows = async () =>
  (await mem.egress({ limit: 20 })).filter((r) => r.purpose === 'price-update');

beforeEach(async () => {
  await settle();
  await mem.db.query('delete from egress');
  await mem.db.query(`delete from settings where key in ('${KEY}', 'access')`);
  reply = () => assert.fail('asked the network');
  asked.mock.resetCalls();
});

test('nothing is asked before the switch is on, whatever runs', async () => {
  assert.equal((await priceStatus(feed)).on, false);
  for (let i = 0; i < 3; i++) assert.equal(await checkPrices(feed), null);
  prices.startPriceChecks(feed);
  await settle();
  await currentPrices(feed);
  await GET();
  await cost.GET({ url: new URL('http://localhost/?period=24h') } as Parameters<
    typeof cost.GET
  >[0]);
  await setPriceUpdates(false, feed);
  await settle();
  assert.equal(count(), 0);
  assert.deepEqual(await rows(), []);
});

test('the shipped app has no feed, so its switch cannot be turned on', async () => {
  assert.equal(liveFeed({}), null);
  const post = (body: string) =>
    POST({ request: new Request('http://localhost', { method: 'POST', body }) });
  assert.equal((await post('{"on":true}')).status, 403);
  for (const body of ['', '{}', '{"on":"yes"}', '{"on":true,"url":"https://other.example"}'])
    assert.equal((await post(body)).status, 400, body);
  const off = await post('{"on":false}');
  assert.equal(off.headers.get('cache-control'), 'no-store');
  const status = await off.json();
  assert.equal(status.available, false);
  assert.equal(status.on, false);
  // Consent saved by an earlier version still asks nothing without a feed.
  await mem.setSetting(KEY, { on: true });
  assert.equal(await checkPrices(null), null);
  assert.equal(count(), 0);
  // A scratch copy never has one.
  assert.equal(liveFeed({ UULI_HOME: '/scratch' }, feed), null);
  assert.equal(liveFeed({}, feed), feed);
});

test('turning it on asks once, straight away, and carries nothing', async () => {
  const response = Promise.withResolvers<Response>();
  reply = () => response.promise;
  try {
    assert.equal(await setPriceUpdates(true, feed), true);
    assert.equal((await priceStatus(feed)).checking, true);
  } finally {
    response.resolve(new Response(signed(catalog(5))));
  }
  await settle();
  assert.equal(count(), 1);
  const [url, init] = asked.mock.calls[0].arguments as [string, RequestInit];
  assert.equal(url, feed.url);
  assert.deepEqual(init.headers, { accept: 'application/json', 'user-agent': 'Uuli' });
  assert.equal(init.method ?? 'GET', 'GET');
  assert.equal(init.body, undefined);
  assert.equal(init.redirect, 'error');
  assert.equal(init.credentials, 'omit');
  const [row, ...more] = await rows();
  assert.equal(more.length, 0);
  assert.deepEqual([row.to, row.bytes, row.pieces, row.ok], ['prices:prices.example', 0, 0, true]);
  assert.equal(toLabel(row.to, null), 'To prices.example for public API prices');
  assert.equal((await currentPrices(feed)).version, 5);
  const status = await priceStatus(feed);
  assert.equal(status.checking, false);
  assert.equal(status.last?.result, 'updated');
  assert.deepEqual(status.prices, { published: '2027-02-01', downloaded: true });
});

test('one attempt in any 24 hours, through toggles, restarts, failures and resets', async () => {
  reply = answers('down', 503);
  await setPriceUpdates(true, feed);
  await settle();
  assert.equal(count(), 1);
  assert.equal((await priceStatus(feed)).last?.result, 'failed');
  for (let i = 0; i < 3; i++) {
    await setPriceUpdates(false, feed);
    await setPriceUpdates(true, feed);
    assert.equal((await priceStatus(feed)).checking, false, 'nothing is due');
  }
  await Promise.all([settle(), settle(), settle()]);
  assert.equal(count(), 1, 'toggles');
  // A second copy of the module has none of the first one's memory, as after a restart.
  const again: typeof prices = await import('#lib/server/ai/price-updates.ts' + '?restart');
  assert.equal(await again.checkPrices(feed), null);
  assert.equal(count(), 1, 'restart');
  // Forgetting keeps the choice. A full reset drops it, and the ledger still holds the clock.
  await mem.resetGathered();
  assert.equal((await priceStatus(feed)).on, true);
  await mem.resetGathered({ personal: true });
  assert.equal((await priceStatus(feed)).on, false);
  await setPriceUpdates(true, feed);
  await settle();
  assert.equal(count(), 1, 'reset');
  await pass(23.9);
  await settle();
  assert.equal(count(), 1, 'under a day');
  await pass(0.2);
  await settle();
  assert.equal(count(), 2, 'over a day');
});

test('a clock set back waits, and one that was days ahead does not wait for them', async () => {
  reply = answers(signed(catalog(5)));
  await setPriceUpdates(true, feed);
  await settle();
  await pass(-20);
  await settle();
  assert.equal(count(), 1);
  await pass(-200);
  await settle();
  assert.equal(count(), 2);
  await settle();
  assert.equal(count(), 2);
});

test('turning it off ends the request and keeps nothing from it', async () => {
  let started!: () => void;
  const inFlight = new Promise<void>((done) => (started = done));
  reply = (init) =>
    new Promise((_, fail) => {
      init.signal!.addEventListener('abort', () => fail(init.signal!.reason));
      started();
    });
  await setPriceUpdates(true, feed);
  await inFlight;
  await setPriceUpdates(false, feed);
  await settle();
  assert.equal((await rows())[0].ok, false);
  const saved = await mem.getSetting<object>(KEY);
  assert.deepEqual(saved, { on: false });

  // A host that answers all the same changes nothing either.
  await pass(25);
  let finish!: (r: Response) => void;
  const second = new Promise<void>((done) => {
    reply = () =>
      new Promise((ok) => {
        finish = ok;
        done();
      });
  });
  await setPriceUpdates(true, feed);
  await second;
  await setPriceUpdates(false, feed);
  finish(new Response(signed(catalog(9))));
  await settle();
  assert.deepEqual(await mem.getSetting(KEY), { on: false });
  assert.equal(await currentPrices(feed), PRICES);
});

test('a choice changed while the ledger row is written stops the request', async (t) => {
  const start = mem.startEgress;
  t.mock.method(ledger, 'startEgress', async (row: Parameters<typeof start>[0]) => {
    const id = await start.call(mem, row);
    await mem.mergeSetting(KEY, { on: false });
    return id;
  });
  await setPriceUpdates(true, feed);
  await settle();
  assert.equal(count(), 0);
});

test('no ledger row, no request', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(ledger, 'startEgress', async () => assert.fail('full'));
  await setPriceUpdates(true, feed);
  await settle();
  assert.equal(count(), 0);
  assert.equal((await priceStatus(feed)).next, null);
});

test('Private mode refuses the switch, pauses checks and ends one in flight', async () => {
  await mem.setSetting('access', { privateMode: true });
  assert.equal(await setPriceUpdates(true, feed), false);
  await mem.setSetting(KEY, { on: true });
  await settle();
  assert.equal(count(), 0);
  await mem.setSetting('access', { privateMode: false });
  let signal!: AbortSignal;
  const inFlight = new Promise<void>((done) => {
    reply = (init) =>
      new Promise((_, fail) => {
        signal = init.signal!;
        signal.addEventListener('abort', () => fail(signal.reason));
        done();
      });
  });
  const check = checkPrices(feed);
  await inFlight;
  const request = new Request('http://localhost', {
    method: 'POST',
    body: '{"enterPrivate":true}'
  });
  await privateMode.POST({ request } as Parameters<typeof privateMode.POST>[0]);
  assert.equal(await check, 'stopped');
  assert.ok(signal.aborted);
});

test('a file that fails any check changes nothing, and the last good one stays', async () => {
  reply = answers(signed(catalog(5)));
  await setPriceUpdates(true, feed);
  await settle();
  const other = generateKeyPairSync('ed25519').privateKey;
  const good = signed(catalog(9));
  const bad: Record<string, Reply> = {
    'another key': answers(signed(catalog(9), { by: other })),
    'an unknown key id': answers(signed(catalog(9), { key: 'other' })),
    'changed bytes': answers(good.replace('Sample', 'Simple')),
    'a bad catalog': answers(signed({ ...catalog(9), currency: 'EUR' })),
    'no signature': answers(JSON.stringify(catalog(9))),
    'a web page': answers('<html>'),
    'too big': answers(good + ' '.repeat(1024 * 1024)),
    missing: answers(good, 404),
    offline: () => Promise.reject(new TypeError('fetch failed'))
  };
  for (const [name, answer] of Object.entries(bad)) {
    await pass(25);
    reply = answer;
    assert.ok(['refused', 'failed'].includes(String(await checkPrices(feed))), name);
    assert.equal((await currentPrices(feed)).version, 5, name);
    assert.equal((await priceStatus(feed)).last?.result, 'failed', name);
  }
});

test('an older or equal version never replaces the prices in use', async () => {
  reply = answers(signed(catalog(5, '7')));
  await setPriceUpdates(true, feed);
  await settle();
  const input = async () => (await currentPrices(feed)).entries[0].tiers[0].input;
  for (const [version, outcome] of [
    [4, 'older'],
    [5, 'current'],
    [6, 'updated']
  ] as const) {
    await pass(25);
    reply = answers(signed(catalog(version, '8')));
    assert.equal(await checkPrices(feed), outcome);
    assert.equal(await input(), version === 6 ? '8' : '7');
  }
  // The app's own catalog counts too, so an old download never hides newer shipped prices.
  await mem.setSetting(KEY, { on: true, file: signed(catalog(PRICES.version)) });
  assert.equal(await currentPrices(feed), PRICES);
});

test('a saved file is checked again each time, and works offline with the switch off', async () => {
  reply = answers(signed(catalog(5)));
  await setPriceUpdates(true, feed);
  await settle();
  await setPriceUpdates(false, feed);
  assert.equal((await currentPrices(feed)).version, 5);
  // A key the app no longer trusts, a feed taken away, or a damaged file: the shipped prices.
  assert.equal(await currentPrices({ ...feed, keys: new Map() }), PRICES);
  assert.equal(await currentPrices(null), PRICES);
  await mem.mergeSetting(KEY, { file: signed(catalog(6)).slice(0, -20) });
  assert.equal(await currentPrices(feed), PRICES);
  assert.equal(count(), 1);
});

test('a real request sends no cookie back and follows no redirect', async (t) => {
  const seen: { path: string; headers: NodeJS.Dict<string | string[]> }[] = [];
  let move = false;
  const host = createServer((req, res) => {
    seen.push({ path: req.url!, headers: req.headers });
    if (move) res.writeHead(302, { location: '/elsewhere' }).end();
    else
      res
        .writeHead(200, { 'set-cookie': 'id=1', etag: '"unique"', 'last-modified': 'today' })
        .end(signed(catalog(5)));
  });
  await new Promise<void>((done) => host.listen(0, '127.0.0.1', done));
  t.after(() => host.close());
  const local = {
    ...feed,
    url: `http://127.0.0.1:${(host.address() as AddressInfo).port}/v1.json`
  };
  asked.mock.mockImplementation(realFetch as never);
  t.after(() =>
    asked.mock.mockImplementation((async (_: unknown, init = {}) => reply(init)) as never)
  );
  await setPriceUpdates(true, local);
  await settle();
  await pass(25);
  await checkPrices(local);
  await pass(25);
  move = true;
  assert.equal(await checkPrices(local), 'failed');
  assert.deepEqual(
    seen.map((s) => s.path),
    ['/v1.json', '/v1.json', '/v1.json']
  );
  assert.deepEqual(seen[1].headers, seen[0].headers, 'every request is the same');
  for (const name of ['cookie', 'if-none-match', 'if-modified-since', 'referer', 'authorization'])
    assert.ok(!(name in seen[1].headers), name);
  assert.equal(seen[0].headers['user-agent'], 'Uuli');
});

test('the line under the switch says what happened and which prices are in use', () => {
  const now = new Date(2027, 1, 2, 12);
  const base = {
    on: true,
    available: true,
    privateMode: false,
    checking: false,
    last: null,
    next: +new Date(2027, 1, 3, 9),
    prices: { published: '2027-02-01', downloaded: true }
  };
  const at = new Date(2027, 1, 2, 9).toISOString();
  const words = (over: object) => priceWords({ ...base, ...over }, now);
  const shipped = { published: '2027-01-01', downloaded: false };
  assert.equal(
    words({ on: false, available: false, prices: shipped }),
    'Price updates aren’t available yet. Uuli is using the prices that came with the app, from 1 Jan.'
  );
  assert.equal(words({ on: false }), 'Uuli is using the last prices it downloaded, from 1 Feb.');
  assert.match(words({ privateMode: true }), /^Paused while Private mode is on/);
  assert.equal(words({ checking: true }), 'Checking for new prices…');
  assert.equal(
    words({ last: { at, result: 'updated' } }),
    'Last checked 2 Feb, 9 AM. New prices saved. Next check after 3 Feb, 9 AM.'
  );
  assert.match(words({ last: { at, result: 'current' } }), /No newer prices/);
  assert.match(
    words({ last: { at, result: 'failed' } }),
    /^Couldn’t get new prices\. Last tried 2 Feb, 9 AM\. Uuli is using the last prices/
  );
});

test('a check leaves its outcome and time in local diagnostics, and nothing in shared reports', async (t) => {
  const secret = 'invented-host.example.invalid';
  const db = openHistory(join(home, 'price-events'));
  t.after(() => db.close());
  reply = () => Promise.reject(new TypeError('fetch failed for ' + secret));
  await withHistory(db, async () => {
    await setPriceUpdates(true, { ...feed, url: `https://${secret}/v1.json` });
    await settle();
    // @ts-expect-error no host beside the outcome
    record('prices.check', { outcome: 'failed', ms: 1, host: secret });
  });
  const rows = db.read(0).filter((r) => r.event === 'prices.check');
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0].data).sort(), ['ms', 'outcome']);
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"event":"prices.check"/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));

  const target = { endpoint: 'http://127.0.0.1:1', token: '', build: '', version: '' };
  const reporter = new Reporter(db, target as never, async () => true);
  reporter.apply({ enabled: true, performance: true, since: 0 });
  const kept = () => reporter.scheduled.size + reporter.state.queue.length + reporter.perf.length;
  // Even as an error with a reference, which another event's report would carry.
  const row = { ...rows[0], level: 'error', reference: 'UULI-SAMPLE' };
  reporter.observe(row as never);
  assert.equal(await reporter.enqueue(row as never), false);
  assert.equal(kept(), 0);
  reporter.observe({ ...row, event: 'usage.failed' } as never);
  assert.ok(kept() > 0);
});
