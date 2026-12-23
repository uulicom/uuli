// A chat searches the browsers' own history for any day (search_history,
// docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md): every visit with its time and
// browser, a page's address by the scan's rules (no key, no profile, no address for a search), the
// user's never-store rules and forgotten pages dropped first, a refused Safari named with what to
// turn on, and each call its own row in What left this Mac. Every page, address and name is made up.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

const dir = useThrowawayHome('live-history', { scan: true, closeMemory: true });
const home = join(dir, 'home');

const { memory } = await import('@uuli/memory');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { searchHistory, SAFARI_REFUSED } = await import('../src/lib/server/live/history.ts');
const { purposeLabel } = await import('../src/lib/server/ai/purposes.ts');
const { toolWords } = await import('../src/lib/server/chat-progress.ts');
const { sectionOf } = await import('../src/lib/server/recall/prompt.ts');

const ACCESS: AccessChoice = {
  aiReadsText: true,
  sources: {},
  deep: { documents: false, searches: true, aiPrompts: false, fullDisk: false },
  folders: [],
  agent: { cli: 'claude' as const },
  liveReads: true
};

const DAY = 86_400_000;
const NOW = new Date();
/** A day long before Uuli was noting, past the scan's 180 days and inside the year a search reads. */
const LONG_AGO = new Date(NOW.getTime() - 300 * DAY);
const LAST_WEEK = new Date(NOW.getTime() - 6 * DAY);
const chrome = (d: Date) =>
  (BigInt(Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000n).toString();
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

before(() => {
  const file = join(home, 'Library/Application Support/Google/Chrome/Default/History');
  mkdirSync(join(file, '..'), { recursive: true });
  const db = new DatabaseSync(file);
  // Chrome marks a visit that ends its own redirect chain; only those count, as in the scan.
  const whole = 0x10000000 | 0x20000000;
  db.exec(`create table urls (id integer primary key, url text, title text);
    create table visits (id integer primary key, url integer, visit_time integer, transition integer not null default ${whole});`);
  const rows: [string, string, Date][] = [
    ['https://chat.openai.com/c/kiln?utm_source=canary#canary', 'Wheel build', LAST_WEEK],
    ['https://wheel.example/archive', 'Tandem archive', new Date(NOW.getTime() - 730 * DAY)],
    [
      'https://spokeshed.example/seized-cotter-pins',
      'Seized cotter pins: getting them out without wrecking the crank',
      LONG_AGO
    ],
    [
      'https://www.google.com/search?q=seized+cotter+pin',
      'seized cotter pin - Google Search',
      LONG_AGO
    ],
    [
      'https://parts.example/cotter-pins?session=9f8e7d6c5b4a39281706f5e4d3c2b1a0&size=9mm',
      'Cotter pins, 9.5mm, pair | Parts',
      LAST_WEEK
    ],
    ['https://www.instagram.com/wendell.brackwater/', 'Wendell (@wendell.brackwater)', LAST_WEEK],
    ['https://loans.example/pawnbroker-cotter', 'Pawnbroker cotter pin loans', LAST_WEEK]
  ];
  rows.forEach(([url, title, at], i) => {
    db.exec(`insert into urls values (${i + 1}, '${url}', '${title.replace(/'/g, "''")}');
      insert into visits (id, url, visit_time) values (${i + 1}, ${i + 1}, ${chrome(at)});`);
  });
  db.close();
  // A Safari history this process may not read: as on a Mac without Full Disk Access.
  const safari = join(home, 'Library/Safari/History.db');
  mkdirSync(join(safari, '..'), { recursive: true });
  writeFileSync(safari, 'not readable');
  chmodSync(safari, 0o000);
});

describe('search_history', () => {
  test('names the AI on old ChatGPT URLs and explains missing switches without reading', async () => {
    const r = await searchHistory({ words: 'ChatGPT wheel' }, ACCESS, NOW);
    assert.equal(r.lines.length, 1);
    assert.match(r.lines[0].passage!.head!, /ChatGPT/);
    assert.doesNotMatch(r.lines[0].passage!.passage, /canary/);
    assert.match(r.notes.join(' '), /What you ask your AI/);
    const off = await searchHistory(
      { words: 'wheel' },
      { ...ACCESS, deep: { ...ACCESS.deep!, searches: false } },
      NOW
    );
    assert.deepEqual(off.lines, []);
    assert.match(off.notes.join(' '), /Searches and pages/);
    const limited = await searchHistory({ words: 'wheel' }, { ...ACCESS, aiReadsText: false }, NOW);
    assert.deepEqual(limited.lines, []);
    assert.match(limited.notes.join(' '), /Let my AI read the full text/);
  });

  test('finds a page on a day long before Uuli noted anything, with its time and browser', async () => {
    const r = await searchHistory({ words: 'cotter' }, ACCESS, NOW);
    const said = r.lines.map((l) => `${l.passage?.head} | ${l.passage?.passage}`);
    assert.ok(
      said.some(
        (s) =>
          /Seized cotter pins/.test(s) && /https:\/\/spokeshed\.example\/seized-cotter-pins/.test(s)
      ),
      said.join('\n')
    );
    // A search keeps its words, never its address, and counts as the user's own words.
    const search = r.lines.find((l) => /search they typed/.test(l.passage?.head ?? ''));
    assert.equal(search?.passage?.passage, 'seized cotter pin');
    assert.equal(search?.mine, true);
    assert.ok(!said.some((s) => /google\.com/.test(s)));
    assert.ok(
      said.some((s) => /parts\.example\/cotter-pins\?session=.*&size=9mm/.test(s)),
      said.join('\n')
    );
    assert.ok(!said.some((s) => /wendell/i.test(s)));
    // Newest first.
    assert.ok(r.lines[0].at! > r.lines.at(-1)!.at!);
  });

  test('the reported window can be widened to find an older visit', async () => {
    const first = await searchHistory({ words: 'tandem' }, ACCESS, NOW);
    assert.equal(first.lines.length, 0);
    assert.ok(first.notes.some((n) => n.includes(ymd(new Date(NOW.getTime() - 365 * DAY)))));
    const old = ymd(new Date(NOW.getTime() - 730 * DAY));
    const wider = await searchHistory({ words: 'tandem', from: old, to: ymd(NOW) }, ACCESS, NOW);
    assert.equal(wider.lines.length, 1);
    assert.match(wider.lines[0].passage!.passage, /Tandem archive/);
  });

  test('a day range lists that day only; no words needs a short range', async () => {
    const day = ymd(LONG_AGO);
    const r = await searchHistory({ from: day }, ACCESS, NOW);
    assert.ok(r.lines.length >= 2);
    assert.ok(r.lines.every((l) => l.at!.slice(0, 4) === String(LONG_AGO.getFullYear())));
    const long = await searchHistory({ from: ymd(LONG_AGO), to: ymd(NOW) }, ACCESS, NOW);
    assert.equal(long.lines.length, 0);
    assert.match(long.notes[0], /at most 14 days/);
  });

  test('a row the scan never shows is counted by kind, and never called nothing', async () => {
    const r = await searchHistory({ words: 'wendell' }, ACCESS, NOW);
    assert.equal(r.lines.length, 0);
    assert.ok(
      r.notes.some((n) => /held back by Uuli's own rules and never shown: 1 profile\./.test(n)),
      r.notes.join('\n')
    );
    assert.ok(!r.notes.some((n) => /^Nothing in the history/.test(n)), r.notes.join('\n'));
    assert.ok(!r.notes.some((n) => /wendell/i.test(n)));
  });

  test('a refused Safari history says what to turn on', async () => {
    const r = await searchHistory({ words: 'cotter' }, ACCESS, NOW);
    assert.ok(r.notes.includes(SAFARI_REFUSED), r.notes.join('\n'));
  });

  test('a chat offers it only with Searches and pages on, and each call is its own row', async () => {
    const mem = await memory();
    await mem.setSetting('access', ACCESS);
    await mem.db.query('delete from egress');
    const turn = openTurn({ agent: ACCESS.agent!, access: ACCESS, firstLine: 1, now: NOW })!;
    assert.equal(turn.tools.history, true);
    const res = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${turn.token}`,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'search_history', arguments: { words: 'cotter' } }
        })
      })
    );
    closeTurn(turn);
    const body = (await res.json()) as { result?: { content: { text: string }[] } };
    const text = body.result!.content.map((c) => c.text).join('\n');
    // A page title is web text: fenced.
    assert.match(text, /<their_words_[0-9a-f]{24}>[^<]*Seized cotter pins/);
    const rows = await mem.egress({ limit: 3 });
    assert.equal(rows[0].purpose, 'live:search_history');
    assert.equal(purposeLabel('live:search_history'), 'Your chat searched your browser history');
    assert.match(
      toolWords('mcp__uuli-local__search_history', { words: 'cotter' }, () => null).text,
      /Searching your browser history/
    );
    const off = openTurn({
      agent: ACCESS.agent!,
      access: { ...ACCESS, deep: { ...ACCESS.deep!, searches: false } },
      firstLine: 1,
      now: NOW
    })!;
    assert.equal(off.tools.history, undefined);
    closeTurn(off);
  });
});

// A history line has a section and a source of its own, so the chat check reads it and a re-ask
// sends it again (docs/decisions/2026-12-08_every-live-line-has-a-section.md).
describe('a chat that cites browser history', () => {
  before(async () => (await import('@uuli/models')).useEmbedder(ownAxes()));
  after(async () => {
    (await import('@uuli/models')).useEmbedder(null);
  });

  test('every live cite has a section; an unknown one is read as opened, never thrown', () => {
    for (const c of [
      'history:2026-12-03T21:14:00.000Z',
      'change:~/a.md',
      'offer:~/code/a',
      'checks:~/code/a',
      'check:npm test',
      'command:ls',
      'commit:~/code/a',
      'install:ripgrep',
      'rule:user:abc',
      'repo:~/code/a#status'
    ])
      assert.equal(sectionOf(c), 'opened', c);
    assert.equal(sectionOf('somethingnew:1'), 'opened');
  });
});
