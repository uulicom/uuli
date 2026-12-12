// A page is kept with its whole title, as the browser showed it
// (docs/decisions/2026-12-09_a-page-is-never-dropped-for-its-title.md). No code reads a title
// for what it means: for any wording, on any address, at the site's root or on a path of its
// own, the page is kept with that title and its address. What holds a row is exact: a key or a
// sign-in code in the title (the detectors every exit runs, here before anything is stored), a
// profile, a message, mail or meeting site, a search, or no title at all. Every site, path and
// title here is made up or a public site's name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { historyRow, readPage } from '../src/scanners/browser.ts';
import { anyWording, noiseText, rng, type Rng } from '../../../apps/core/test/property/gen.ts';

/** Sites by host and the name their titles carry; short names and platform names among them. */
const SITES: [string, string][] = [
  ['www.ebay.co.uk', 'eBay'],
  ['www.etsy.com', 'Etsy'],
  ['www.theperfectloaf.com', 'The Perfect Loaf'],
  ['lathe-tools.example', 'Lathe Tools'],
  ['www.bbc.co.uk', 'BBC'],
  ['www.netflix.com', 'Netflix'],
  ['www.allotment-hub.example', 'Allotment Hub']
];
const PATHS = ['/', '/sch/bench-grinder', '/listing/48213/quince', '/guides/tide-tables/', '/p/a'];
const SEPARATORS = [': ', ' | ', ' - ', ' · '];

/** Any title: the site's name alone, any wording alone, or the two either way round. */
function anyTitle(r: Rng, name: string): string {
  const words = r.chance(0.5) ? anyWording(r) : noiseText(r);
  const sep = r.pick(SEPARATORS);
  return r.pick([name, words, `${name}${sep}${words}`, `${words}${sep}${name}`]);
}

test('for any title on any address, the page is kept with that title and its address', () => {
  const r = rng(20261209);
  for (let i = 0; i < 1000; i++) {
    const [host, name] = r.pick(SITES);
    const title = anyTitle(r, name);
    const url = `https://${host}${r.pick(PATHS)}`;
    const row = historyRow(url, title);
    const why = `case ${i}: ${url} ${JSON.stringify(title)} -> ${JSON.stringify(row)}`;
    assert.equal(row.kind, 'page', why);
    if (row.kind !== 'page') continue;
    assert.equal(row.title, title.trim(), why);
    assert.equal(row.address, url, why);
  }
});

/** Key shapes the detector knows, generated fresh (as `secrets-hold.property.test.ts`). */
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const run = (r: Rng, chars: string, n: number) =>
  Array.from({ length: n }, () => chars[r.int(0, chars.length - 1)]).join('');
const mixed = (r: Rng, n: number) => {
  for (;;) {
    const s = run(r, ALNUM, n);
    if (/[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s)) return s;
  }
};
const KEYS: ((r: Rng) => string)[] = [
  (r) => `sk-${r.pick(['live', 'test', 'ant'])}-${mixed(r, 24)}`,
  (r) => `ghp_${mixed(r, 36)}`,
  (r) => `AKIA${run(r, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 16)}`,
  (r) => `xoxb-${run(r, '0123456789', 12)}-${mixed(r, 14)}`
];
const CODES: ((r: Rng, n: string) => string)[] = [
  (r, n) => `Your ${r.pick(['verification', 'security', 'login', 'sign-in'])} code is ${n}`,
  (r, n) => `${n} is your ${r.pick(['Tidewell', 'Parcelo', 'Brightbank'])} code`,
  (_r, n) => `Your one-time passcode is ${n}`
];

test('a key or a sign-in code in any title is held before anything is kept, with its reason', () => {
  const r = rng(91209);
  for (let i = 0; i < 1000; i++) {
    const [host, name] = r.pick(SITES);
    const secret = r.chance(0.5)
      ? r.pick(KEYS)(r)
      : r.pick(CODES)(r, run(r, '0123456789', r.int(4, 8)));
    const title = r.pick([
      `${anyWording(r)} ${secret}`,
      `${secret} | ${name}`,
      `${name}: ${secret} ${noiseText(r, 2)}`
    ]);
    const url = `https://${host}${r.pick(PATHS)}`;
    const why = `case ${i}: ${JSON.stringify(title)}`;
    assert.deepEqual(historyRow(url, title), { kind: 'held', why: 'sign-in' }, why);
    assert.equal(readPage(url, title).kind, 'skip', why);
  }
});

test('a row the scan never keeps is held with why, never shown', () => {
  const held = (url: string, title: string) => {
    const row = historyRow(url, title);
    return row.kind === 'held' ? row.why : row.kind;
  };
  assert.equal(
    held('https://www.instagram.com/someone.made.up/', 'Someone (@someone.made.up)'),
    'profile'
  );
  assert.equal(held('https://mail.google.com/mail/u/0/#inbox', 'Inbox (3)'), 'private');
  // No title of its own: none at all, or the address the browser showed in its place.
  assert.equal(held('https://shop.example/', ''), 'untitled');
  assert.equal(held('https://shop.example/a', 'https://shop.example/a'), 'untitled');
  // A search is still a search, never a page with its address.
  assert.equal(
    held('https://www.google.com/search?q=bench+grinder', 'bench grinder - Google Search'),
    'search'
  );
});
