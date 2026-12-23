// Which apps in front are browsers, by bundle id: a browser's window title is the page it shows.
// Then which visits the browser scanner counts, read from histories built here in temp homes
// from made-up sites.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import type { Missed, RawItem } from '@uuli/contract';
import { BROWSERS, isBrowserBundle } from '../src/index.ts';
import { browserScanner } from '../src/scanners/browser.ts';
import { ctxFor, sqlite, tempHome } from './helpers.ts';

test('every browser whose history Uuli reads is a browser by its bundle id', () => {
  assert.equal(new Set(BROWSERS.map((b) => b.id)).size, BROWSERS.length);
  for (const b of BROWSERS) assert.equal(isBrowserBundle(b.bundle), true, b.id);
});

test("every declared browser family's base id is a browser", () => {
  for (const bundle of [
    'com.apple.SafariTechnologyPreview',
    'org.chromium.Chromium',
    'org.mozilla.firefox',
    'org.mozilla.nightly',
    'org.mozilla.firefoxdeveloperedition',
    'com.vivaldi.Vivaldi',
    'com.operasoftware.Opera',
    'com.operasoftware.OperaGX',
    'company.thebrowser.dia',
    'com.kagi.kagimacOS',
    'app.zen-browser.zen',
    'com.duckduckgo.macos.browser',
    'ai.perplexity.comet',
    'org.torproject.torbrowser',
    'com.openai.atlas',
    'net.waterfox.waterfox',
    'io.gitlab.librewolf-community'
  ])
    assert.equal(isBrowserBundle(bundle), true, bundle);
});

test("a family's release channels and web apps are browsers, whatever the case of the id", () => {
  for (const bundle of [
    'com.google.Chrome.beta',
    'com.google.Chrome.dev',
    'com.google.Chrome.canary',
    'com.google.chrome.for.testing',
    'com.microsoft.edgemac.Beta',
    'com.microsoft.edgemac.Canary',
    'com.microsoft.edgemac.Dev.app.abc',
    'com.brave.Browser.beta',
    'com.brave.Browser.nightly',
    'com.vivaldi.Vivaldi.snapshot',
    'com.google.Chrome.app.agimnkijcaahngcdmfeangaknmldooml',
    'com.brave.Browser.app.mjoklplbddabcmpepnokjaffbmgbkkgg',
    'com.apple.Safari.WebApp.7B0CFF31-6B2B-41ED-BE63-384268CC025B',
    'com.apple.Safari.WebApp'
  ])
    assert.equal(isBrowserBundle(bundle), true, bundle);
});

test("a family's helper processes count as the browser, so their titles stay gated", () => {
  for (const bundle of [
    'com.google.Chrome.helper',
    'com.google.Chrome.helper.Renderer',
    'com.google.Chrome.helper.GPU',
    'com.microsoft.edgemac.Helper'
  ])
    assert.equal(isBrowserBundle(bundle), true, bundle);
});

test('other apps and look-alike ids outside a family are not browsers', () => {
  for (const bundle of [
    'com.apple.SafariPlatformSupport.Helper',
    'com.microsoft.VSCode',
    'dev.warp.Warp-Stable',
    'com.google.ChromeRemoteDesktop',
    ''
  ])
    assert.equal(isBrowserBundle(bundle), false, bundle);
});

const NOW = new Date('2026-11-18T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;
const safariTime = (d: Date) => d.getTime() / 1000 - 978_307_200;

// Chrome's page transition qualifiers, kept in a signed 32-bit column.
const CHAIN_START = 0x10000000;
const CHAIN_END = 0x20000000;
const SERVER_REDIRECT = 0x80000000;
const WHOLE = CHAIN_START | CHAIN_END | 0;
const HOP = CHAIN_START | 0;
const LANDING = SERVER_REDIRECT | CHAIN_END | 0;

interface Visit {
  url: string;
  title?: string;
  at: Date;
  transition?: number;
  synced?: boolean;
}

const homes: (() => void)[] = [];
after(() => homes.forEach((cleanup) => cleanup()));

function newHome(): string {
  const { home, cleanup } = tempHome();
  homes.push(cleanup);
  return home;
}

function chromiumDir(home: string, id: string): string {
  const b = BROWSERS.find((x) => x.id === id);
  assert.ok(b?.chromium, `${id} is a Chromium browser here`);
  return join(home, b.chromium);
}

/** A Chromium History in `profile` of browser `id`, with Chrome's visit columns. */
function chromiumHistory(home: string, id: string, visits: Visit[], profile = 'Default') {
  const dir = join(chromiumDir(home, id), profile);
  mkdirSync(dir, { recursive: true });
  const sql = [
    'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
    'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer, transition integer);',
    'create table visit_source (id integer primary key, source integer not null);',
    'create table keyword_search_terms (keyword_id integer, url_id integer, term text, normalized_term text);'
  ];
  const ids = new Map<string, number>();
  visits.forEach((v, i) => {
    let url = ids.get(v.url);
    if (url === undefined) {
      url = ids.size + 1;
      ids.set(v.url, url);
      sql.push(
        `insert into urls (id, url, title) values (${url}, '${v.url}', '${v.title ?? ''}');`
      );
    }
    sql.push(
      `insert into visits values (${i + 1}, ${url}, ${chromiumTime(v.at)}, 0, ${v.transition ?? WHOLE});`
    );
    // Source 0 is a visit synced from another device.
    if (v.synced) sql.push(`insert into visit_source values (${i + 1}, 0);`);
  });
  sqlite(join(dir, 'History'), sql.join('\n'));
}

async function scan(home: string, deep: { searches?: boolean } = {}) {
  const missed: Missed[] = [];
  const items = await browserScanner.run({
    ...ctxFor(home, [], NOW, deep),
    missed: (part, why) => missed.push({ part, why })
  });
  return { items, missed };
}

const domains = (items: RawItem[]) =>
  items.filter((i) => i.kind === 'domain').map((i) => [i.key, i.weight]);

test('a visit synced from another device or a hop that redirected onward is not counted', async () => {
  const home = newHome();
  const ferry = 'https://news.example.com/harbor-ferry';
  chromiumHistory(home, 'chrome', [
    { url: ferry, at: daysAgo(2) },
    { url: ferry, at: daysAgo(3), synced: true },
    { url: 'https://t.co/abc', at: daysAgo(4), transition: HOP }
  ]);
  const safari = BROWSERS.find((b) => b.safari);
  if (safari?.safari) {
    const db = join(home, safari.safari);
    mkdirSync(dirname(db), { recursive: true });
    // origin 1 is a visit synced through iCloud; a visit with a redirect_destination redirected on.
    sqlite(
      db,
      [
        'create table history_items (id integer primary key, url text, visit_count integer);',
        'create table history_visits (id integer primary key, history_item integer, visit_time real, title text, origin integer, redirect_source integer, redirect_destination integer);',
        `insert into history_items values (1, '${ferry}', 3), (2, 'https://t.co/abc', 1);`,
        `insert into history_visits values (1, 1, ${safariTime(daysAgo(2))}, '', 0, null, null);`,
        `insert into history_visits values (2, 1, ${safariTime(daysAgo(3))}, '', 1, null, null);`,
        `insert into history_visits values (3, 2, ${safariTime(daysAgo(4))}, '', 0, null, 9);`
      ].join('\n')
    );
  }
  const { items } = await scan(home);
  const browsers = items.filter((i) => i.kind === 'browser');
  assert.deepEqual(
    browsers.map((b) => [b.key, b.facts?.minutes30d]),
    [['chrome', 1], ...(safari ? [['safari', 1]] : [])]
  );
  assert.deepEqual(domains(items), [['news.example.com', safari ? 2 : 1]]);
});

test("a hop through a link shortener counts the article it landed on, with the article's title", async () => {
  const home = newHome();
  chromiumHistory(home, 'chrome', [
    { url: 'https://t.co/abc', at: daysAgo(2), transition: HOP },
    {
      url: 'https://news.example.com/harbor-ferry',
      title: 'Harbor Ferry Line Opens',
      at: daysAgo(2),
      transition: LANDING
    }
  ]);
  const { items } = await scan(home, { searches: true });
  assert.deepEqual(domains(items), [['news.example.com', 1]]);
  const pages = items.filter((i) => i.kind === 'page');
  assert.deepEqual(
    pages.map((p) => [p.label, p.facts?.site, p.facts?.minutes]),
    [['Harbor Ferry Line Opens', 'example.com', 1]]
  );
});

test("a site's visits add up across browsers before the top sites are cut", async () => {
  const home = newHome();
  for (const id of ['chrome', 'edge']) {
    const visits: Visit[] = [];
    // Forty sites of this browser's own with 31 visits each, then a shared one with 30 here.
    for (let s = 0; s < 40; s++)
      for (let v = 0; v < 31; v++)
        visits.push({ url: `https://${id}-${s}.example.org/`, at: daysAgo(1 + v / 10) });
    for (let v = 0; v < 30; v++)
      visits.push({ url: 'https://shared.example.net/', at: daysAgo(1 + v / 10) });
    chromiumHistory(home, id, visits);
  }
  const { items } = await scan(home);
  const top = domains(items);
  assert.deepEqual(top[0], ['shared.example.net', 60]);
  assert.equal(top.length, 40);
});

test('a page carries its visits per month and per hour, from every visit', async () => {
  const home = newHome();
  const url = 'https://news.example.com/harbor-ferry';
  const title = 'Harbor Ferry Line Opens';
  const times = [
    new Date('2026-06-15T12:00:00Z'),
    new Date('2026-11-10T08:30:00Z'),
    new Date('2026-11-12T12:00:00Z')
  ];
  chromiumHistory(
    home,
    'chrome',
    times.map((at) => ({ url, title, at }))
  );
  const { items } = await scan(home, { searches: true });
  const page = items.find((i) => i.kind === 'page');
  assert.ok(page?.facts);
  // Noon in Greenwich is the 15th or 12th wherever the test runs, so the months are fixed.
  assert.equal(page.facts['m2026-06'], 1);
  assert.equal(page.facts['m2026-11'], 2);
  const hours = new Map<string, number>();
  for (const t of times) {
    const h = `h${String(t.getHours()).padStart(2, '0')}`;
    hours.set(h, (hours.get(h) ?? 0) + 1);
  }
  const hourFacts = Object.entries(page.facts).filter(([k]) => /^h\d\d$/.test(k));
  assert.deepEqual(Object.fromEntries(hourFacts), Object.fromEntries(hours));
  assert.equal(page.at, times[2].toISOString());
});

test('a browser profile whose history cannot be read is named as missed', async () => {
  const home = newHome();
  chromiumHistory(home, 'chrome', [{ url: 'https://news.example.com/', at: daysAgo(1) }]);
  const broken = join(chromiumDir(home, 'chrome'), 'Profile 1');
  mkdirSync(broken, { recursive: true });
  sqlite(join(broken, 'History'), 'create table stub (id integer);');
  const { items, missed } = await scan(home);
  const chrome = BROWSERS.find((b) => b.id === 'chrome');
  assert.deepEqual(missed, [{ part: `${chrome?.label} (Profile 1)`, why: 'unreadable' }]);
  assert.equal(items.find((i) => i.kind === 'browser')?.facts?.minutes30d, 1);
});

test('a Chromium history without the address-bar searches table reads whole, with no searches', async () => {
  const home = newHome();
  chromiumHistory(home, 'chrome', [
    { url: 'https://news.example.com/ferry', title: 'Harbor Ferry Timetable', at: daysAgo(1) }
  ]);
  // A Chromium fork or an old profile keeps no record of address-bar searches.
  sqlite(
    join(chromiumDir(home, 'chrome'), 'Default', 'History'),
    'drop table keyword_search_terms;'
  );
  const { items, missed } = await scan(home, { searches: true });
  assert.deepEqual(missed, []);
  assert.deepEqual(
    items.filter((i) => i.kind === 'search'),
    []
  );
  assert.deepEqual(
    items.filter((i) => i.kind === 'page').map((i) => i.label),
    ['Harbor Ferry Timetable']
  );
});

test('a history whose newest visits could not be copied is named as missed once, and still read', async () => {
  const home = newHome();
  chromiumHistory(home, 'chrome', [{ url: 'https://news.example.com/', at: daysAgo(1) }]);
  // A folder where the WAL file should be: it exists, and copying it fails.
  mkdirSync(join(chromiumDir(home, 'chrome'), 'Default', 'History-wal'));
  const { items, missed } = await scan(home, { searches: true });
  const chrome = BROWSERS.find((b) => b.id === 'chrome');
  assert.deepEqual(missed, [{ part: `${chrome?.label} (Default)`, why: 'unreadable' }]);
  assert.equal(items.find((i) => i.kind === 'browser')?.facts?.minutes30d, 1);
});

test('AI pages retain the service, title and clean address behind Searches and pages', async () => {
  const home = newHome();
  const pages = [
    ['chatgpt.com/c/tide', 'ChatGPT'],
    ['chat.openai.com/c/clay', 'ChatGPT'],
    ['claude.ai/chat/tiles', 'Claude'],
    ['gemini.google.com/app/kiln', 'Gemini'],
    ['www.perplexity.ai/search?q=ceramics', 'Perplexity'],
    ['grok.com/c/glaze', 'Grok'],
    ['grok.com/c/clay', 'Grok']
  ];
  chromiumHistory(
    home,
    'chrome',
    pages.map(([path]) => ({
      url: 'https://' + path + (path.includes('?') ? '&' : '?') + 'utm_source=canary#canary',
      title: 'Stoneware schedule',
      at: daysAgo(1)
    }))
  );
  const off = await scan(home);
  assert.ok(!off.items.some((i) => i.kind === 'page'));
  const on = await scan(home, { searches: true });
  for (const [path, service] of pages) {
    const item = on.items.find((i) => i.facts?.url === 'https://' + path);
    assert.equal(item?.body, `Stoneware schedule (${service})`);
    assert.equal(item?.facts?.platform, service.toLowerCase());
  }
});

test(
  'the Mac reads each new Chromium and Gecko profile exactly once',
  { skip: !BROWSERS.some((b) => b.safari) },
  async () => {
    const home = newHome();
    for (const id of ['vivaldi', 'dia', 'comet', 'atlas'])
      chromiumHistory(
        home,
        id,
        [{ url: 'https://chatgpt.com/c/' + id, title: 'Kiln ' + id, at: daysAgo(1) }],
        'Profile 2'
      );
    for (const b of BROWSERS.filter((b) => b.firefox)) {
      const dir = join(home, b.firefox!, '1234abcd.default');
      mkdirSync(dir, { recursive: true });
      sqlite(
        join(dir, 'places.sqlite'),
        `
      create table moz_places (id integer primary key,url text,title text);
      create table moz_historyvisits (id integer primary key,from_visit integer,place_id integer,visit_date integer,visit_type integer,is_local integer);
      insert into moz_places values (1,'https://claude.ai/chat/${b.id}','Kiln ${b.id}');
      insert into moz_historyvisits values (1,0,1,${daysAgo(1).getTime() * 1000},1,1);`
      );
    }
    const { items, missed } = await scan(home, { searches: true });
    assert.deepEqual(missed, []);
    assert.deepEqual(
      items
        .filter((i) => i.kind === 'browser')
        .map((i) => i.key)
        .sort(),
      ['atlas', 'comet', 'dia', 'firefox', 'vivaldi', 'zen']
    );
    assert.equal(items.filter((i) => i.kind === 'page').length, 6);
  }
);
