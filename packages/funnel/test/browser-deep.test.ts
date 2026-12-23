// The deeper browser read: page titles, searches, platforms, bookmarks, months
// and hours, all from databases built here in a temp home. Every name, post
// and handle below is made up.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dayOf, type RawItem } from '@uuli/contract';
import {
  BROWSERS,
  browserScanner,
  browsersOn,
  isBrowserBundle,
  normalizeTerm,
  readPage
} from '../src/scanners/browser.ts';
import { ctxFor, notMac, sqlite, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;
const safariTime = (d: Date) => d.getTime() / 1000 - 978_307_200;
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const month = (d: Date) => `m${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const hour = (d: Date) => `h${String(d.getHours()).padStart(2, '0')}`;

let home: string;
let cleanup: () => void;
const recent = new Date(NOW.getTime() - 2 * DAY);
const june = new Date('2026-06-15T15:00:00Z');
const ancient = new Date('2025-01-10T09:00:00Z');

/** [id, url, title, visit times]. */
const ROWS: [number, string, string, Date[]][] = [
  [
    1,
    'https://www.youtube.com/watch?v=abc123',
    'How to shape a sourdough loaf - YouTube',
    [recent, recent, june]
  ],
  [
    2,
    'https://www.youtube.com/results?search_query=sourdough+shaping',
    'sourdough shaping - YouTube',
    [recent]
  ],
  [
    3,
    'https://x.com/maple_fan/status/1',
    'Robin Fictional on X: "The Maple Hawks win again @someone" / X',
    [recent]
  ],
  [4, 'https://x.com/maple_fan', 'Robin Fictional (@maple_fan) / X', [recent, recent]],
  [
    5,
    'https://www.instagram.com/robin.fictional/',
    'Robin Fictional (@robin.fictional) • Instagram photos and videos',
    [recent]
  ],
  [
    6,
    'https://www.reddit.com/r/Sneakers/comments/xyz/my_new_runners/',
    'My new trail runners arrived : r/Sneakers',
    [recent]
  ],
  [
    7,
    'https://www.amazon.com/dp/B000/ref=x?tag=y',
    'Amazon.com: Cast Iron Dutch Oven, 5 Quart : Home & Kitchen',
    [recent]
  ],
  [
    8,
    'https://www.netflix.com/title/8000',
    'The Lighthouse Keepers | Netflix Official Site',
    [recent]
  ],
  [
    9,
    'https://www.nytimes.com/2026/11/16/world/story.html',
    'Harbor Town Votes on New Ferry Line - The New York Times',
    [recent]
  ],
  [10, 'https://accounts.example.com/signin?next=/x', 'Sign in - Example Accounts', [recent]],
  [
    11,
    'https://www.google.com/search?q=best+trail+runners&oq=x',
    'best trail runners - Google Search',
    [recent, june]
  ],
  [
    12,
    'https://mail.google.com/mail/u/0/#inbox',
    'Inbox (3) - someone@example.com - Gmail',
    [recent]
  ],
  [13, 'https://github.com/', 'GitHub', [recent]],
  [14, 'https://example.org/old', 'An old page from long ago', [ancient]],
  [
    15,
    'https://www.linkedin.com/in/robin-fictional/',
    'Robin Fictional - Example Corp | LinkedIn',
    [recent]
  ],
  [16, 'https://www.bing.com/search?q=https%3A%2F%2Fexample.com%2Fpath', 'Bing', [recent]],
  [17, 'https://duckduckgo.com/?q=kyoto+ryokan', 'kyoto ryokan at DuckDuckGo', [recent]]
];

let scratch: string;

before(() => {
  ({ home, cleanup } = tempHome());
  // The scanner's temp copies land in a folder of this file's own, so a test file running
  // beside this one, which counts copies in the shared temp folder, never sees them.
  scratch = join(home, 'tmp');
  mkdirSync(scratch);
  // macOS and Linux take the temp folder from TMPDIR, Windows from TEMP.
  process.env.TMPDIR = scratch;
  process.env.TEMP = scratch;
  const userData = BROWSERS.find((b) => b.id === 'chrome')?.chromium;
  assert.ok(userData, 'Chrome is read on this system');
  const profile = join(home, userData, 'Default');
  mkdirSync(profile, { recursive: true });
  const sql = [
    'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
    'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
    'create table keyword_search_terms (keyword_id integer, url_id integer, term text, normalized_term text);',
    ...ROWS.map(
      ([id, url, title]) =>
        `insert into urls (id, url, title) values (${id}, ${q(url)}, ${q(title)});`
    ),
    ...ROWS.flatMap(([id, , , times]) =>
      times.map((t) => `insert into visits (url, visit_time) values (${id}, ${chromiumTime(t)});`)
    ),
    // The browser's own record of the Google search on row 11.
    `insert into keyword_search_terms values (2, 11, 'Best Trail Runners', 'best trail runners');`
  ].join('\n');
  sqlite(join(profile, 'History'), sql);

  writeFileSync(
    join(profile, 'Bookmarks'),
    JSON.stringify({
      roots: {
        bookmark_bar: {
          type: 'folder',
          name: 'Bookmarks bar',
          children: [
            {
              type: 'folder',
              name: 'Weeknight dinners',
              children: [
                {
                  type: 'url',
                  name: 'One-Pan Lemon Chicken Recipe | Allrecipes',
                  url: 'https://www.allrecipes.com/recipe/123/one-pan-lemon-chicken/?utm=x',
                  date_added: String(chromiumTime(june))
                }
              ]
            },
            {
              type: 'url',
              name: 'How to shape a sourdough loaf - YouTube',
              url: 'https://www.youtube.com/watch?v=abc123',
              date_added: String(chromiumTime(june))
            }
          ]
        }
      }
    })
  );

  const safari = join(home, 'Library', 'Safari');
  mkdirSync(safari, { recursive: true });
  const safariSql = [
    'create table history_items (id integer primary key, url text, visit_count integer);',
    'create table history_visits (id integer primary key, history_item integer, visit_time real, title text);',
    `insert into history_items (id, url) values (1, 'https://www.bbc.com/news/articles/x1');`,
    `insert into history_visits (history_item, visit_time, title) values (1, ${safariTime(recent)}, 'Mountain Rail Line Reopens - BBC News');`
  ].join('\n');
  sqlite(join(safari, 'History.db'), safariSql);
});

/** The summary's browser count: Chrome, plus Safari where it is read (only the Mac). */
const FROM_BROWSERS = BROWSERS.some((b) => b.safari) ? 'from 2 browsers' : 'from 1 browser';

test('the Mac reads Chromium and Gecko browsers and Safari; Windows reads Edge, Chrome and Brave', () => {
  assert.deepEqual(browsersOn('darwin'), [
    {
      id: 'edge',
      label: 'Microsoft Edge',
      bundle: 'com.microsoft.edgemac',
      chromium: 'Library/Application Support/Microsoft Edge'
    },
    {
      id: 'chrome',
      label: 'Google Chrome',
      bundle: 'com.google.Chrome',
      chromium: 'Library/Application Support/Google/Chrome'
    },
    {
      id: 'brave',
      label: 'Brave',
      bundle: 'com.brave.Browser',
      chromium: 'Library/Application Support/BraveSoftware/Brave-Browser'
    },
    {
      id: 'firefox',
      label: 'Firefox',
      bundle: 'org.mozilla.firefox',
      firefox: 'Library/Application Support/Firefox/Profiles'
    },
    {
      id: 'zen',
      label: 'Zen',
      bundle: 'app.zen-browser.zen',
      firefox: 'Library/Application Support/zen/Profiles'
    },
    {
      id: 'vivaldi',
      label: 'Vivaldi',
      bundle: 'com.vivaldi.Vivaldi',
      chromium: 'Library/Application Support/Vivaldi'
    },
    {
      id: 'dia',
      label: 'Dia',
      bundle: 'company.thebrowser.dia',
      chromium: 'Library/Application Support/Dia/User Data'
    },
    {
      id: 'comet',
      label: 'Comet',
      bundle: 'ai.perplexity.comet',
      chromium: 'Library/Application Support/Comet'
    },
    {
      id: 'atlas',
      label: 'Atlas',
      bundle: 'com.openai.atlas',
      chromium: 'Library/Application Support/com.openai.atlas'
    },
    {
      id: 'arc',
      label: 'Arc',
      bundle: 'company.thebrowser.Browser',
      chromium: 'Library/Application Support/Arc/User Data'
    },
    {
      id: 'safari',
      label: 'Safari',
      bundle: 'com.apple.Safari',
      safari: 'Library/Safari/History.db'
    }
  ]);
  assert.deepEqual(browsersOn('win32'), [
    {
      id: 'edge',
      label: 'Microsoft Edge',
      bundle: 'com.microsoft.edgemac',
      chromium: 'AppData/Local/Microsoft/Edge/User Data'
    },
    {
      id: 'chrome',
      label: 'Google Chrome',
      bundle: 'com.google.Chrome',
      chromium: 'AppData/Local/Google/Chrome/User Data'
    },
    {
      id: 'brave',
      label: 'Brave',
      bundle: 'com.brave.Browser',
      chromium: 'AppData/Local/BraveSoftware/Brave-Browser/User Data'
    }
  ]);
});

test("on Windows the panel's app is a program's file name, and a browser's counts as a browser", () => {
  for (const exe of ['msedge.exe', 'chrome.exe', 'brave.exe', 'firefox.exe', 'MSEDGE.EXE'])
    assert.ok(isBrowserBundle(exe), exe);
  for (const exe of ['notepad.exe', 'code.exe', 'slack.exe']) assert.ok(!isBrowserBundle(exe), exe);
});

after(() => cleanup());

const byKind = (items: RawItem[], kind: string) => items.filter((i) => i.kind === kind);

test('readPage keeps the whole title; a post keeps its words; a profile is a count', () => {
  const page = (url: string, title: string) => {
    const r = readPage(url, title);
    return r.kind === 'page' ? r.content : r.kind;
  };
  assert.equal(
    page('https://www.youtube.com/watch?v=1', '(3) Knife skills 101 - YouTube'),
    'Knife skills 101 - YouTube'
  );
  assert.equal(
    page('https://x.com/someone/status/9', 'Some Name on X: "Great match tonight @pal" / X'),
    'Great match tonight'
  );
  // A playlist's maker may be a private person: Spotify's own "playlist by" part goes.
  assert.equal(
    page(
      'https://open.spotify.com/playlist/1',
      'Sunday Morning - playlist by somefriend | Spotify'
    ),
    'Sunday Morning | Spotify'
  );
  assert.equal(
    page(
      'https://www.tiktok.com/@someone/video/1',
      'Some Name (@someone) on TikTok | easy pasta night'
    ),
    'easy pasta night'
  );
  assert.equal(page('https://www.reddit.com/r/Cooking/', 'r/Cooking'), 'r/cooking');
  const reddit = readPage(
    'https://old.reddit.com/r/Cooking/comments/1/x/',
    'r/Cooking on Reddit: Best knife?'
  );
  assert.deepEqual(reddit.kind === 'page' && [reddit.content, reddit.community], [
    'Best knife?',
    'r/cooking'
  ]);

  // People: profiles become counts, never names.
  assert.deepEqual(readPage('https://www.tiktok.com/@someone', 'Some Name | TikTok'), {
    kind: 'profile',
    platform: 'tiktok'
  });
  assert.equal(page('https://www.facebook.com/some.person', 'Some Person | Facebook'), 'profile');
  assert.equal(page('https://www.reddit.com/user/someone/', 'u/someone'), 'profile');
  // No title of its own: the browser showed the address, or nothing.
  assert.equal(page('https://example.com/a', 'https://example.com/a?b=c'), 'skip');
  assert.equal(page('https://example.com/a', ''), 'skip');
  assert.equal(page('https://web.whatsapp.com/', 'WhatsApp'), 'skip');
  assert.equal(page('https://www.amazon.com/s?k=dutch+oven', 'Amazon.com : dutch oven'), 'search');
  assert.equal(page('chrome://settings', 'Settings'), 'skip');
});

test('search terms are tidied and an address typed into search is never kept', () => {
  assert.equal(normalizeTerm('  Best   Trail Runners '), 'best trail runners');
  assert.equal(normalizeTerm('https://example.com/a'), null);
  assert.equal(normalizeTerm('example.com/path'), null);
  assert.equal(normalizeTerm('12345'), null);
});

test('the browser scanner reads pages, platforms, bookmarks, months and hours, and only page addresses', async () => {
  const items = await browserScanner.run(ctxFor(home, [], NOW, { searches: true }));
  assert.equal(tmpdir(), scratch);
  assert.deepEqual(readdirSync(scratch), [], 'the temp copies are gone');

  // A page keeps its own address in facts.url, and nothing else holds one: no search, profile,
  // mail or sign-in address, and no tracking part.
  const urls = items.flatMap((i) => (typeof i.facts?.url === 'string' ? [i.facts.url] : []));
  assert.ok(items.every((i) => i.facts?.url === undefined || i.kind === 'page'));
  const all = JSON.stringify(items.map((i) => ({ ...i, facts: { ...i.facts, url: undefined } })));
  for (const bad of [
    'http',
    '://',
    '?v=',
    'utm',
    '/watch',
    '/status',
    '/comments',
    'search_query'
  ]) {
    assert.ok(!all.includes(bad), `no "${bad}" outside a page's address`);
  }
  for (const bad of ['search', 'mail.google', 'maple_fan', 'instagram', 'linkedin', 'utm'])
    assert.ok(!urls.some((u) => u.includes(bad)), `no "${bad}" in a page's address`);
  // Nor a profile's name or handle, nor a mail address.
  for (const bad of ['Robin', 'robin', 'maple_fan', '@someone', 'someone@example.com', 'Inbox']) {
    assert.ok(!all.includes(bad), `no "${bad}" in any item`);
  }

  const pages = byKind(items, 'page');
  const label = (l: string) => pages.find((p) => p.label === l);
  // Every title whole, as the browser showed it; a post keeps only its words.
  assert.deepEqual(pages.map((p) => p.label).sort(), [
    'Amazon.com: Cast Iron Dutch Oven, 5 Quart : Home & Kitchen',
    'GitHub',
    'Harbor Town Votes on New Ferry Line - The New York Times',
    'How to shape a sourdough loaf - YouTube',
    'My new trail runners arrived',
    'One-Pan Lemon Chicken Recipe | Allrecipes',
    'Sign in - Example Accounts',
    'The Lighthouse Keepers | Netflix Official Site',
    'The Maple Hawks win again'
  ]);

  // Three visits, two of them in the same minute: two active minutes.
  const video = label('How to shape a sourdough loaf - YouTube');
  assert.equal(video?.weight, 2);
  assert.equal(video?.body, 'How to shape a sourdough loaf - YouTube (YouTube)');
  // Its visits per month and hour depend on the zone the test runs in; browser-apps.test.ts
  // checks them. The other facts are pinned here.
  const facts = Object.entries(video?.facts ?? {}).filter(([k]) => !/^[mh]\d|^first$/.test(k));
  assert.deepEqual(Object.fromEntries(facts), {
    site: 'youtube.com',
    minutes: 2,
    youtube: true,
    // Read twice this week and once in June: two weeks, the first in June.
    weeks: 2,
    platform: 'youtube',
    bookmark: true,
    url: 'https://www.youtube.com/watch?v=abc123'
  });
  assert.equal(video?.at, new Date(recent.getTime()).toISOString());
  assert.equal(video?.facts?.first, dayOf(june));

  const post = label('My new trail runners arrived');
  assert.equal(post?.facts?.community, 'r/sneakers');
  assert.equal(post?.body, 'My new trail runners arrived (r/sneakers, Reddit)');
  const news = label('Harbor Town Votes on New Ferry Line - The New York Times');
  assert.equal(news?.facts?.platform, 'news');
  assert.equal(
    label('Amazon.com: Cast Iron Dutch Oven, 5 Quart : Home & Kitchen')?.facts?.platform,
    'amazon'
  );

  const recipe = label('One-Pan Lemon Chicken Recipe | Allrecipes');
  assert.equal(recipe?.facts?.bookmark, true);
  assert.equal(recipe?.facts?.folder, 'Weeknight dinners');
  assert.equal(recipe?.facts?.platform, 'recipes');
  assert.ok(recipe?.tokens?.includes('weeknight'), 'folder words reach the guardrails');
  assert.equal(
    recipe?.body,
    'One-Pan Lemon Chicken Recipe | Allrecipes (allrecipes, Weeknight dinners)'
  );
  assert.equal(recipe?.facts?.url, 'https://www.allrecipes.com/recipe/123/one-pan-lemon-chicken/');
  assert.equal(news?.facts?.url, 'https://www.nytimes.com/2026/11/16/world/story.html');

  // Platforms: active minutes over 180 days, months, hours and minutes on profiles. The three
  // YouTube visits two days back share one minute.
  const platform = (id: string) => byKind(items, 'platform').find((p) => p.key === id);
  const yt = platform('youtube');
  assert.equal(yt?.label, 'YouTube');
  assert.equal(yt?.facts?.minutes, 2);
  assert.equal(yt?.facts?.[month(june)], 1);
  assert.equal(yt?.facts?.[month(recent)], 1);
  assert.equal(platform('x')?.facts?.profileMinutes, 1);
  assert.equal(platform('instagram')?.facts?.profileMinutes, 1);
  assert.equal(platform('linkedin')?.facts?.profileMinutes, 1);
  assert.equal(platform('youtube')?.facts?.profileMinutes, undefined);
  const hoursSum = Object.entries(yt?.facts ?? {})
    .filter(([k]) => /^h\d\d$/.test(k))
    .reduce((s, [, v]) => s + Number(v), 0);
  assert.equal(hoursSum, 2);

  // Domains keep their 30-day minutes and gain months.
  const google = byKind(items, 'domain').find((d) => d.key === 'google.com');
  assert.equal(google?.facts?.minutes30d, 1);
  assert.equal(google?.facts?.[month(june)], 1);

  // Rhythm covers the whole history, the old visit included, in active minutes: each distinct
  // minute once. Safari adds none without Full Disk Access.
  const rhythm = byKind(items, 'rhythm')[0];
  const minutes = new Set(ROWS.flatMap((r) => r[3].map((t) => Math.floor(t.getTime() / 60_000))));
  assert.equal(rhythm?.weight, minutes.size);
  const expected: Record<string, number> = {};
  for (const m of minutes) {
    const h = hour(new Date(m * 60_000));
    expected[h] = (expected[h] ?? 0) + 1;
  }
  for (const [h, c] of Object.entries(rhythm?.facts ?? {})) assert.equal(c, expected[h] ?? 0, h);
  assert.equal(Object.keys(rhythm?.facts ?? {}).length, 24);

  assert.equal(
    browserScanner.summarize?.(items),
    `Read 9 page titles and 3 searches ${FROM_BROWSERS}`
  );
});

test('searches come from the browser record and from results URLs, only when allowed', async () => {
  const items = await browserScanner.run(ctxFor(home, [], NOW, { searches: true }));
  const searches = byKind(items, 'search');
  assert.deepEqual(searches.map((s) => [s.label, s.weight, s.body]).sort(), [
    ['best trail runners', 2, 'best trail runners'],
    ['kyoto ryokan', 1, 'kyoto ryokan'],
    ['sourdough shaping', 1, 'sourdough shaping']
  ]);
  assert.ok(!JSON.stringify(searches).includes('http'));
  // The browser's record keeps every time: two weeks apart, the first in June, by month.
  const trail = searches.find((s) => s.label === 'best trail runners');
  assert.equal(trail?.facts?.weeks, 2);
  assert.equal(trail?.facts?.first, dayOf(june));
  const months = Object.entries(trail?.facts ?? {}).filter(([k]) => /^m\d{4}-\d{2}$/.test(k));
  assert.equal(
    months.reduce((n, [, v]) => n + Number(v), 0),
    2
  );
  assert.equal(
    browserScanner.summarize?.(items),
    `Read 9 page titles and 3 searches ${FROM_BROWSERS}`
  );
});

test('Safari titles are read only with Full Disk Access', { skip: notMac('Safari') }, async () => {
  const without = await browserScanner.run(ctxFor(home, [], NOW));
  assert.ok(!byKind(without, 'page').some((p) => p.facts?.site === 'bbc.com'));
  assert.ok(
    byKind(without, 'domain').some((d) => d.key === 'bbc.com'),
    'its sites still count'
  );

  const withAccess = await browserScanner.run(
    ctxFor(home, [], NOW, { fullDisk: true, searches: true })
  );
  const bbc = byKind(withAccess, 'page').find((p) => p.facts?.site === 'bbc.com');
  assert.equal(bbc?.label, 'Mountain Rail Line Reopens - BBC News');
  assert.equal(bbc?.facts?.platform, 'news');
});
