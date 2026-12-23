// Page titles are contents, so the browser scanner reads them only with the Searches and pages
// switch on, in Chrome and in Safari. Site counts are read either way. The databases are built
// here in a temp home, from public news sites and made-up headlines.
import '../../platform/test/mac-fixtures.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
const { browserScanner } = await import('../src/scanners/browser.ts');
import { ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const recent = new Date(NOW.getTime() - 2 * 86_400_000);
const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;
const safariTime = (d: Date) => d.getTime() / 1000 - 978_307_200;

let home: string;
let cleanup: () => void;

before(() => {
  ({ home, cleanup } = tempHome());
  // The scanner's temp copies land in this file's own folder, never in the shared temp
  // folder another browser test counts copies in.
  const scratch = join(home, 'tmp');
  mkdirSync(scratch);
  process.env.TMPDIR = scratch;

  // One Chrome profile with no Bookmarks file, so every page item comes from history.
  const profile = join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
  mkdirSync(profile, { recursive: true });
  execFileSync('/usr/bin/sqlite3', [
    join(profile, 'History'),
    [
      'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
      'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
      'create table keyword_search_terms (keyword_id integer, url_id integer, term text, normalized_term text);',
      `insert into urls (id, url, title) values (1, 'https://www.nytimes.com/2026/11/16/world/story.html', 'Harbor Town Votes on New Ferry Line - The New York Times');`,
      `insert into visits (url, visit_time) values (1, ${chromiumTime(recent)});`
    ].join('\n')
  ]);

  const safari = join(home, 'Library', 'Safari');
  mkdirSync(safari, { recursive: true });
  execFileSync('/usr/bin/sqlite3', [
    join(safari, 'History.db'),
    [
      'create table history_items (id integer primary key, url text, visit_count integer);',
      'create table history_visits (id integer primary key, history_item integer, visit_time real, title text);',
      `insert into history_items (id, url) values (1, 'https://www.bbc.com/news/articles/x1');`,
      `insert into history_visits (history_item, visit_time, title) values (1, ${safariTime(recent)}, 'Mountain Rail Line Reopens - BBC News');`
    ].join('\n')
  ]);
});

after(() => cleanup());

const byKind = (items: RawItem[], kind: string) => items.filter((i) => i.kind === kind);

test('page titles are read only with the Searches and pages switch, in Chrome and Safari', async () => {
  // Every switch off: sites are counted in both browsers, and no title or search is read.
  const off = await browserScanner.run(ctxFor(home, [], NOW));
  assert.deepEqual(byKind(off, 'page'), []);
  assert.deepEqual(byKind(off, 'search'), []);
  const domains = byKind(off, 'domain').map((d) => d.key);
  assert.ok(
    domains.some((host) => host === 'nytimes.com'),
    'Chrome sites still count'
  );
  assert.ok(
    domains.some((host) => host === 'bbc.com'),
    'Safari sites still count'
  );

  // Full Disk Access alone does not read Safari's titles.
  const fullDisk = await browserScanner.run(ctxFor(home, [], NOW, { fullDisk: true }));
  assert.ok(!byKind(fullDisk, 'page').some((p) => p.facts?.site === 'bbc.com'));

  // With the switch on, and Full Disk Access for Safari, both browsers' titles are read.
  const on = await browserScanner.run(ctxFor(home, [], NOW, { searches: true, fullDisk: true }));
  assert.deepEqual(
    byKind(on, 'page')
      .map((p) => p.label)
      .sort(),
    [
      'Harbor Town Votes on New Ferry Line - The New York Times',
      'Mountain Rail Line Reopens - BBC News'
    ]
  );
});
