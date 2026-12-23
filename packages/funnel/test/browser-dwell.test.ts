// A page weighs its active minutes: the minutes it was visited in, or in Chromium browsers, which
// record how long each visit stayed, the minutes on it when that is more (2026-12-08). Safari keeps
// no such time, so its pages weigh the minutes they were visited in. The databases
// are built here in temp homes, from public news sites and made-up headlines.
import '../../platform/test/mac-fixtures.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
const { PAGE_CAP, browserScanner } = await import('../src/scanners/browser.ts');
import { ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;
const safariTime = (d: Date) => d.getTime() / 1000 - 978_307_200;
/** The nth visit, an hour apart, ending a day before the scan. */
const visitAt = (n: number) => new Date(NOW.getTime() - 86_400_000 - n * 3_600_000);

/** Page A is opened often and left; page B is read long. */
const PAGES = [
  {
    id: 1,
    url: 'https://www.nytimes.com/2026/11/16/world/ferry.html',
    title: 'Harbor Town Votes on New Ferry Line - The New York Times',
    label: 'Harbor Town Votes on New Ferry Line - The New York Times',
    visits: 20,
    seconds: 5
  },
  {
    id: 2,
    url: 'https://www.bbc.com/news/articles/rail1',
    title: 'Mountain Rail Line Reopens - BBC News',
    label: 'Mountain Rail Line Reopens - BBC News',
    visits: 4,
    seconds: 600
  }
];

const homes: { home: string; cleanup: () => void }[] = [];

function chromeHome(): string {
  const h = tempHome();
  homes.push(h);
  const profile = join(h.home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
  mkdirSync(profile, { recursive: true });
  const sql = [
    'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
    'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
    'create table keyword_search_terms (keyword_id integer, url_id integer, term text, normalized_term text);'
  ];
  let n = 0;
  for (const p of PAGES) {
    sql.push(`insert into urls (id, url, title) values (${p.id}, '${p.url}', '${p.title}');`);
    for (let i = 0; i < p.visits; i++) {
      sql.push(
        `insert into visits (url, visit_time, visit_duration) values (${p.id}, ${chromiumTime(visitAt(n++))}, ${p.seconds * 1_000_000});`
      );
    }
  }
  execFileSync('/usr/bin/sqlite3', [join(profile, 'History'), sql.join('\n')]);
  return h.home;
}

function safariHome(): string {
  const h = tempHome();
  homes.push(h);
  const safari = join(h.home, 'Library', 'Safari');
  mkdirSync(safari, { recursive: true });
  const sql = [
    'create table history_items (id integer primary key, url text, visit_count integer);',
    'create table history_visits (id integer primary key, history_item integer, visit_time real, title text);'
  ];
  let n = 0;
  for (const p of PAGES) {
    sql.push(`insert into history_items (id, url) values (${p.id}, '${p.url}');`);
    for (let i = 0; i < p.visits; i++) {
      sql.push(
        `insert into history_visits (history_item, visit_time, title) values (${p.id}, ${safariTime(visitAt(n++))}, '${p.title}');`
      );
    }
  }
  execFileSync('/usr/bin/sqlite3', [join(safari, 'History.db'), sql.join('\n')]);
  return h.home;
}

/**
 * More pages than the cap, each opened twice and left, and one page read for an hour on a
 * single visit.
 */
function crowdedChromeHome(): string {
  const h = tempHome();
  homes.push(h);
  const profile = join(h.home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
  mkdirSync(profile, { recursive: true });
  const quick = PAGE_CAP + 1;
  const at = (n: number) => chromiumTime(visitAt(n));
  const sql = [
    'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
    'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
    'create table keyword_search_terms (keyword_id integer, url_id integer, term text, normalized_term text);',
    'begin;',
    `with recursive n(i) as (select 1 union all select i + 1 from n where i < ${quick}) insert into urls (id, url, title) select i, 'https://www.nytimes.com/2026/11/16/world/report-' || i || '.html', 'Harbor Report Number ' || i || ' - The New York Times' from n;`,
    `insert into visits (url, visit_time, visit_duration) select id, ${at(1)}, 2000000 from urls;`,
    `insert into visits (url, visit_time, visit_duration) select id, ${at(2)}, 2000000 from urls;`,
    `insert into urls (id, url, title) values (${quick + 1}, '${PAGES[1].url}', '${PAGES[1].title}');`,
    `insert into visits (url, visit_time, visit_duration) values (${quick + 1}, ${at(3)}, ${3_600 * 1_000_000});`,
    'commit;'
  ];
  execFileSync('/usr/bin/sqlite3', [join(profile, 'History'), sql.join('\n')]);
  return h.home;
}

let chrome: RawItem[];
let safari: RawItem[];

before(async () => {
  const scratch = tempHome();
  homes.push(scratch);
  // The scanner's temp copies land in this file's own folder, never in the shared temp
  // folder another browser test counts copies in.
  process.env.TMPDIR = scratch.home;
  const deep = { searches: true, fullDisk: true };
  chrome = await browserScanner.run(ctxFor(chromeHome(), [], NOW, deep));
  safari = await browserScanner.run(ctxFor(safariHome(), [], NOW, deep));
});

after(() => {
  for (const h of homes) h.cleanup();
});

const page = (items: RawItem[], label: string) => {
  const item = items.find((i) => i.kind === 'page' && i.label === label);
  assert.ok(item, `a page item for ${label}`);
  return item;
};

test('time on a page outweighs quick visits in Chrome', () => {
  // 20 visits of 5 s, an hour apart: 20 minutes visited, 1 timed. 4 visits of 600 s: 4 visited,
  // 40 timed. The larger of the two, never both.
  const quick = page(chrome, PAGES[0].label);
  const long = page(chrome, PAGES[1].label);
  assert.equal(quick.weight, 20);
  assert.equal(long.weight, 40);
  assert.equal(quick.facts?.dwellMinutes, 1);
  assert.equal(long.facts?.dwellMinutes, 40);
  assert.equal(long.facts?.minutes, 4);
});

test('a page read long but visited once survives the page cap', async () => {
  const items = await browserScanner.run(
    ctxFor(crowdedChromeHome(), [], NOW, { searches: true, fullDisk: true })
  );
  const pages = items.filter((i) => i.kind === 'page');
  assert.equal(pages.length, PAGE_CAP);
  // One visit, 60 minutes on it.
  assert.equal(page(items, PAGES[1].label).weight, 60);
});

test('Safari pages weigh the minutes they were visited in', () => {
  const quick = page(safari, PAGES[0].label);
  const long = page(safari, PAGES[1].label);
  assert.equal(quick.weight, 20);
  assert.equal(long.weight, 4);
  assert.equal(quick.facts?.dwellMinutes, undefined);
  assert.equal(long.facts?.dwellMinutes, undefined);
});
