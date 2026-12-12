// Browsing is weighed in active minutes, not visits (2026-12-08): a chess game that loads a new
// URL for every move is a few minutes of play, not dozens of visits. The history is built here
// in a temp home; the sites are made up.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { BROWSERS, browserScanner } from '../src/scanners/browser.ts';
import { ctxFor, sqlite, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const START = new Date('2026-11-16T20:00:00Z');
const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;
const at = (seconds: number) => new Date(START.getTime() + seconds * 1000);

let home: string;
let cleanup: () => void;

before(() => {
  ({ home, cleanup } = tempHome());
  const scratch = join(home, 'tmp');
  mkdirSync(scratch);
  process.env.TMPDIR = scratch;
  process.env.TEMP = scratch;
  const userData = BROWSERS.find((b) => b.id === 'chrome')?.chromium;
  assert.ok(userData, 'Chrome is read on this system');
  const profile = join(home, userData, 'Default');
  mkdirSync(profile, { recursive: true });

  const sql = [
    'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
    'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
    'create table keyword_search_terms (keyword_id integer, url_id integer, term text, normalized_term text);'
  ];
  // One chess game: 46 move URLs, all titled the same, every few seconds over three minutes. Chrome
  // times each visit (microseconds): about 3 minutes in all, so time on the page agrees.
  for (let i = 0; i < 46; i++) {
    const id = i + 1;
    sql.push(
      `insert into urls (id, url, title) values (${id}, 'https://chess.example/game/77?move=${id}', 'Live game vs Opponent - Chess Example');`,
      `insert into visits (url, visit_time, visit_duration) values (${id}, ${chromiumTime(at(i * 3.9))}, 3900000);`
    );
  }
  // A long read: one article, open in ten different minutes on ten days, an hour before the game.
  sql.push(
    `insert into urls (id, url, title) values (100, 'https://slowread.example/essays/tides', 'On Tides - Slow Read');`
  );
  for (let d = 0; d < 10; d++) {
    sql.push(
      `insert into visits (url, visit_time) values (100, ${chromiumTime(new Date(START.getTime() - 3_600_000 - d * 86_400_000))});`
    );
  }
  sqlite(join(profile, 'History'), sql.join('\n'));
});

after(() => cleanup());

const of = (items: RawItem[], kind: string, key: string) =>
  items.find((i) => i.kind === kind && i.key === key);

test('46 visits in three minutes weigh 3, and the site that took longer ranks first', async () => {
  const items = await browserScanner.run(ctxFor(home, [], NOW, { searches: true }));

  const chess = of(items, 'domain', 'chess.example');
  assert.equal(chess?.weight, 3);
  assert.equal(chess?.facts?.minutes30d, 3);
  assert.equal(chess?.text, 'On chess.example for 3 active minutes in the last 30 days.');

  const essay = of(items, 'domain', 'slowread.example');
  assert.equal(essay?.weight, 10);
  const domains = items.filter((i) => i.kind === 'domain').map((d) => d.key);
  assert.deepEqual(domains, ['slowread.example', 'chess.example']);

  // The game's 46 URLs share a title, so they are one page, and its minutes count once.
  const game = items.find((i) => i.kind === 'page' && i.facts?.site === 'chess.example');
  assert.equal(game?.weight, 3);
  assert.equal(game?.facts?.minutes, 3);

  // The browser's own total counts each minute once across both sites.
  const chrome = items.find((i) => i.kind === 'browser');
  assert.equal(chrome?.facts?.minutes30d, 13);

  // Rhythm: the game's three minutes, and one minute on each of ten days.
  const rhythm = items.find((i) => i.kind === 'rhythm');
  assert.equal(rhythm?.weight, 13);
});
