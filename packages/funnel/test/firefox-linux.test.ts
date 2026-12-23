// Linux profile fixtures on every host. Only the platform id changes.
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import * as platform from '@uuli/platform';
import { ctxFor, sqlite, tempHome } from './helpers.ts';

mock.module('@uuli/platform', { exports: { ...platform, os: 'linux' } });
const { browserScanner, firefoxHistories, firefoxVisitSql, BROWSERS } =
  await import('../src/scanners/browser.ts');

test('Firefox Places in a Linux profile shows local active minutes. The title needs the deep switch', async (t) => {
  const { home, cleanup } = tempHome();
  t.after(cleanup);
  const now = new Date('2026-11-02T20:30:00Z');
  const start = now.getTime() * 1000 - 120_000_000;
  const root = join(home, 'snap/firefox/common/.mozilla/firefox');
  const profile = join(root, 'orchard1.default-release');
  mkdirSync(profile, { recursive: true });
  const db = join(profile, 'places.sqlite');
  sqlite(
    db,
    [
      'create table moz_places (id integer primary key,url text,title text);',
      'create table moz_historyvisits (id integer primary key,from_visit integer,place_id integer,visit_date integer,visit_type integer,source integer);',
      "insert into moz_places values (1,'https://orchard.test/trees','Orchard notebook'),(2,'https://other.test/foo','Hidden title');",
      'insert into moz_historyvisits values (1,0,1,' +
        (start + 33) +
        ',1,3), (2,0,1,' +
        (start + 99) +
        ',2,0),' +
        '(3,0,2,' +
        (start + 1000) +
        ',1,0), (4,0,2,' +
        (start + 1234) +
        ',7,0),' +
        '(5,0,2,' +
        (start + 2001) +
        ',1,0),(6,5,1,' +
        (start + 60_000_011) +
        ',5,0),(7,0,2,' +
        (start + 300_000_071) +
        ',3,0);'
    ].join('\n')
  );
  assert.ok(BROWSERS.some((b) => b.id === 'chromium'));
  assert.ok(BROWSERS.some((b) => b.id === 'firefox'));
  assert.deepEqual(await firefoxHistories(home), [db]);
  const off = await browserScanner.run(ctxFor(home, [], now));
  assert.equal(off.find((i) => i.key === 'firefox')?.weight, 2);
  assert.doesNotMatch(JSON.stringify(off), /Orchard notebook|other\.test|Hidden title|trees/);
  const on = await browserScanner.run(ctxFor(home, [], now, { searches: true }));
  assert.equal(on.find((i) => i.kind === 'page')?.label, 'Orchard notebook');
  assert.doesNotMatch(JSON.stringify(on), /other\.test|Hidden title/);
  const sql = await firefoxVisitSql(db, new Date(start / 1000), false, 500);
  assert.doesNotMatch(sql, /u\.title/);
  const rows = await platform.queryRows(db, sql);
  assert.ok(rows.ok);
  assert.equal(rows.rows.length, 4); // Three local visits and one after the scan's end, filtered by the watcher.
  assert.ok(rows.rows.every((r) => r.title === ''));
  if (process.platform !== 'win32') {
    const other = join(root, 'fixture2.default-release');
    mkdirSync(other);
    symlinkSync(db, join(other, 'places.sqlite'));
    assert.deepEqual(await firefoxHistories(home), [db]);
    writeFileSync(join(home, 'not-a-journal'), '');
    symlinkSync(join(home, 'not-a-journal'), db + '-wal');
    assert.deepEqual(await firefoxHistories(home), []);
  }
});

test('Flatpak Chromium history participates in a scan and linked roots stay out', async (t) => {
  const { home, cleanup } = tempHome();
  t.after(cleanup);
  const profile = join(home, '.var/app/org.chromium.Chromium/config/chromium/Default');
  mkdirSync(profile, { recursive: true });
  const now = new Date('2026-12-21T14:00:00Z');
  const micro = (Math.floor(now.getTime() / 1000) + 11644473600 - 60) * 1000000;
  sqlite(
    join(profile, 'History'),
    `create table urls (id integer primary key,url text,title text,visit_count integer,last_visit_time integer);
 create table visits(id integer primary key,url integer,visit_time integer,visit_duration integer,transition integer);
 create table keyword_search_terms(keyword_id integer,url_id integer,term text,normalized_term text);
 insert into urls values(1,'https://orchard.test/fruit','Winter pears',1,${micro});
 insert into visits values(1,1,${micro},12000000,536870913);`
  );
  const data = await browserScanner.run(ctxFor(home, [], now, { searches: true }));
  assert.ok(data.some((x) => x.kind === 'page' && x.label === 'Winter pears'));
  if (process.platform !== 'win32') {
    const parent = join(home, 'snap/chromium/common');
    mkdirSync(parent, { recursive: true });
    symlinkSync(join(profile, '..'), join(parent, 'chromium'));
    const { chromiumRoots } = await import('../src/scanners/browser.ts');
    assert.deepEqual(await chromiumRoots(home, '.config/chromium'), [join(profile, '..')]);
  }
});
