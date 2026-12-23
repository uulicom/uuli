import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Msg } from '@uuli/funnel';
import { candidates, overlap, subjectWords } from '../src/lib/server/watch/extract.ts';
import type { AccessChoice } from '@uuli/contract';
import type { WatchState } from '../src/lib/server/watch/state.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

// Thursday 19 November 2026, 10:00 local.
const THU = new Date(2026, 10, 19, 10, 0, 0);

// A throwaway memory for keep(), which reads and writes real rows.
useThrowawayHome('watch');

const msg = (text: string, extra: Partial<Msg> = {}): Msg => ({
  app: 'Messages',
  id: `imessage:${Math.random()}`,
  at: THU.toISOString(),
  fromMe: false,
  conversation: 'c1',
  group: false,
  sender: 'Pat',
  text,
  ...extra
});

test('subjects', () => {
  const a = subjectWords('Dinner at Mia’s on Friday at 7');
  const b = subjectWords('dinner at Mia’s moved to Saturday');
  assert.ok(overlap(a, b) >= 0.4);
});

test("with no reader, a line is a candidate only as a scam: a known firm's name in someone else's link", () => {
  const stranger = { sender: undefined, conversationName: undefined };
  const kinds = (t: string, x: Partial<Msg> = {}) => candidates(msg(t, x)).map((c) => c.kind);
  assert.deepEqual(kinds('Unusual sign-in. Verify now at https://paypal-secure-login.com/verify'), [
    'scam'
  ]);
  // Wording alone is never read for a scam, an ask or a promise.
  assert.deepEqual(kinds("Don't worry, just send me the code", stranger), []);
  assert.deepEqual(kinds('Can you pick up the cake on Friday?'), []);
  assert.deepEqual(kinds("I'll have it to you by 5", { fromMe: true }), []);
  // A firm's own link is not a scam.
  assert.deepEqual(kinds('Confirm you can make it? Details at https://paypal.com/pools/xyz'), []);
});

test('an AI session folder reads as its project', async () => {
  const { projectName } = await import('../src/lib/server/sources/agents.ts');
  assert.equal(projectName('-Users-pat-gitroot-uuli-repositories-platform'), 'uuli/platform');
  assert.equal(projectName('-Users-pat-Documents-novel'), 'novel');
});

describe('page and window titles the watcher reads', () => {
  // The watcher reads page titles only with "Searches and pages" on: from history,
  // and from a browser's window in front. The two pages are the fixture's public
  // sites with made-up stories.
  before(emptyMemory);

  // A made-up home, and this block's own temp folder for the history copies, set for this block
  // only.
  const titlesDir = mkdtempSync(join(tmpdir(), 'uuli-watch-titles-'));
  const home = join(titlesDir, 'home');
  const kept = { UULI_SCAN_HOME: process.env.UULI_SCAN_HOME, TMPDIR: process.env.TMPDIR };
  before(() => {
    process.env.UULI_SCAN_HOME = home;
    process.env.TMPDIR = join(titlesDir, 'tmp');
    mkdirSync(process.env.TMPDIR, { recursive: true });
  });
  after(() => {
    for (const [key, value] of Object.entries(kept)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(titlesDir, { recursive: true, force: true });
  });

  const HOUR = 3_600_000;
  // An undated path: the watcher skips a visit whose web address looks like a secret, and a dated
  // path such as /2026/11/16/ does, so it would never be noted at all.
  const NYT_URL = 'https://www.nytimes.com/world/harbor-town-ferry.html';
  const NYT_TITLE = 'Harbor Town Votes on New Ferry Line - The New York Times';
  const BBC_TITLE = 'Mountain Rail Line Reopens - BBC News';
  const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;
  const safariTime = (d: Date) => d.getTime() / 1000 - 978_307_200;

  const off: AccessChoice = {
    sources: { browser: true },
    folders: [],
    deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false }
  };
  const on: AccessChoice = { ...off, deep: { ...off.deep!, searches: true } };

  const SITES_ONLY = [
    { title: 'bbc.com', detail: 'bbc.com' },
    { title: 'nytimes.com', detail: 'nytimes.com' }
  ];

  async function browserMoments() {
    const { memory } = await import('@uuli/memory');
    const r = await (
      await memory()
    ).db.query<{ title: string; detail: string }>(
      `select title, detail from moments where source = 'browser' order by detail`
    );
    return r.rows.map((m) => ({ title: m.title, detail: m.detail }));
  }

  before(() => {
    const visited = new Date(Date.now() - HOUR);
    const profile = join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
    mkdirSync(profile, { recursive: true });
    execFileSync('/usr/bin/sqlite3', [
      join(profile, 'History'),
      [
        'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
        'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
        `insert into urls (id, url, title) values (1, '${NYT_URL}', '${NYT_TITLE}');`,
        `insert into visits (url, visit_time) values (1, ${chromiumTime(visited)});`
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
        `insert into history_visits (history_item, visit_time, title) values (1, ${safariTime(visited)}, '${BBC_TITLE}');`
      ].join('\n')
    ]);
  });

  test("the watcher notes a visit's site, not its page title, with the Searches and pages switch off", async () => {
    const { memory } = await import('@uuli/memory');
    const { sweepNow } = await import('../src/lib/server/watch/sweep.ts');
    const { readVisits } = await import('../src/lib/server/sources/visits.ts');
    const mem = await memory();
    const since = new Date(Date.now() - 24 * HOUR);
    await mem.setSetting('access', off);
    await mem.setSetting('watch', {
      on: true,
      pausedUntil: null,
      aiSort: false
    } satisfies WatchState);

    const last = await sweepNow();
    assert.equal(last?.visits, 2);
    assert.deepEqual(await browserMoments(), SITES_ONLY);

    // With the switch on, both titles are read as before.
    const { visits } = await readVisits(home, since, { titles: true });
    assert.deepEqual(visits.map((v) => v.title).sort(), [NYT_TITLE, BBC_TITLE].sort());
  });

  test("the first sweep's catch-up also notes only each visit's site with the switch off", async () => {
    const { memory } = await import('@uuli/memory');
    const { sweepNow } = await import('../src/lib/server/watch/sweep.ts');
    const mem = await memory();
    await mem.db.query(`delete from moments where source = 'browser'`);
    await mem.setSetting('sources', {});
    await mem.setSetting('access', off);
    await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false, cursors: {} });

    assert.notEqual(await sweepNow(), null);
    assert.deepEqual(await browserMoments(), SITES_ONLY);
  });

  // The visits the browser scan counts as the user's own, and no others: a hop a redirect chain
  // passed through and a visit synced from the phone are not. Chrome marks the visit a chain ends at
  // with 0x20000000 and a synced visit with source 0; Safari marks a synced visit with origin 1 and a
  // hop with the visit it redirected to.
  const CHAIN_START = 0x10000000;
  const CHAIN_END = 0x20000000;
  const FERRY_URL = 'https://www.theguardian.com/travel/lake-ferry-timetable';
  const FERRY_TITLE = 'Lake Ferry Timetable Changes - The Guardian';
  const RAIL_URL = 'https://www.bbc.com/news/articles/mountain-rail';
  const RAIL_TITLE = 'Mountain Rail Line Reopens - BBC News';

  /**
   * A home with one Chrome and one Safari history, each holding a link shortener's hop, the page it
   * led to, and a page visited on the phone. With `columns` off, each is an older history that keeps
   * no redirect or sync record, so its three visits look alike.
   */
  function ownVisitsHome(name: string, { columns }: { columns: boolean }): string {
    const at = new Date(Date.now() - HOUR);
    const root = join(titlesDir, name);
    const profile = join(root, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
    mkdirSync(profile, { recursive: true });
    const chromeVisit = (id: number, transition: number) =>
      columns
        ? `insert into visits (id, url, visit_time, transition) values (${id}, ${id}, ${chromiumTime(at) + id}, ${transition});`
        : `insert into visits (id, url, visit_time) values (${id}, ${id}, ${chromiumTime(at) + id});`;
    execFileSync('/usr/bin/sqlite3', [
      join(profile, 'History'),
      [
        'create table urls (id integer primary key, url text, title text);',
        `create table visits (id integer primary key, url integer, visit_time integer${columns ? ', transition integer' : ''});`,
        columns ? 'create table visit_source (id integer primary key, source integer);' : '',
        `insert into urls values (1, 'https://t.co/ferry', 't.co'), (2, '${FERRY_URL}', '${FERRY_TITLE}'), (3, 'https://www.example.com/on-the-phone', 'Read on the phone');`,
        chromeVisit(1, CHAIN_START),
        chromeVisit(2, CHAIN_END),
        chromeVisit(3, CHAIN_START | CHAIN_END),
        columns ? 'insert into visit_source values (3, 0);' : ''
      ].join('\n')
    ]);
    const safari = join(root, 'Library', 'Safari');
    mkdirSync(safari, { recursive: true });
    const safariVisit = (id: number, title: string, origin: number, redirectTo: number | null) =>
      columns
        ? `insert into history_visits values (${id}, ${id}, ${safariTime(at) + id}, '${title}', ${origin}, ${redirectTo ?? 'null'});`
        : `insert into history_visits values (${id}, ${id}, ${safariTime(at) + id}, '${title}');`;
    execFileSync('/usr/bin/sqlite3', [
      join(safari, 'History.db'),
      [
        'create table history_items (id integer primary key, url text);',
        `create table history_visits (id integer primary key, history_item integer, visit_time real, title text${columns ? ', origin integer, redirect_destination integer' : ''});`,
        `insert into history_items values (1, 'https://bit.ly/rail'), (2, '${RAIL_URL}'), (3, 'https://www.example.net/on-the-phone');`,
        safariVisit(1, 'bit.ly', 0, 2),
        safariVisit(2, RAIL_TITLE, 0, null),
        safariVisit(3, 'Read on the phone', 1, null)
      ].join('\n')
    ]);
    return root;
  }

  test("a local visit, a synced one and a redirect's hop give one moment, the landing page's site and title", async () => {
    const { memory } = await import('@uuli/memory');
    const { sweepNow } = await import('../src/lib/server/watch/sweep.ts');
    const mem = await memory();
    await mem.db.query(`delete from moments where source = 'browser'`);
    await mem.setSetting('sources', {});
    await mem.setSetting('access', on);
    await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false, cursors: {} });
    process.env.UULI_SCAN_HOME = ownVisitsHome('home-own-visits', { columns: true });
    try {
      assert.notEqual(await sweepNow(), null);
    } finally {
      process.env.UULI_SCAN_HOME = home;
    }

    const r = await mem.db.query<{ title: string; detail: string; app: string }>(
      `select title, detail, app from moments where source = 'browser' order by detail`
    );
    assert.deepEqual(r.rows, [
      { title: RAIL_TITLE, detail: 'bbc.com', app: 'Safari' },
      { title: FERRY_TITLE, detail: 'theguardian.com', app: 'Google Chrome' }
    ]);
  });

  test('a history without the redirect and sync columns counts every visit', async () => {
    const { readVisits } = await import('../src/lib/server/sources/visits.ts');
    const older = ownVisitsHome('home-older-history', { columns: false });

    const { visits, missed } = await readVisits(older, new Date(Date.now() - 24 * HOUR), {
      titles: true
    });
    assert.deepEqual(missed, []);
    assert.deepEqual(visits.map((v) => `${v.browser} ${new URL(v.url).hostname}`).sort(), [
      'Google Chrome t.co',
      'Google Chrome www.example.com',
      'Google Chrome www.theguardian.com',
      'Safari bit.ly',
      'Safari www.bbc.com',
      'Safari www.example.net'
    ]);
  });

  // The app in front. The fake stands in for the process runner, so the tests see what each call
  // was given and the watcher parses each call's raw output as it would on a Mac. Nothing runs
  // lsappinfo or osascript here.

  /** An app as lsappinfo knows it. Warp's, Chrome's and a Safari web app's ids were measured. */
  interface App {
    name: string;
    bundle?: string;
    pid?: number;
    /**
     * What the title read prints, only ever one of the script's four forms. Default: an `ok` line with
     * the app's own bundle id and "<name> window".
     */
    titleRead?: string;
    /** The title read fails, as it does without Accessibility. */
    titleFails?: boolean;
  }

  const CHROME: App = { name: 'Google Chrome', bundle: 'com.google.Chrome', pid: 701 };
  const FIREFOX: App = { name: 'Firefox', bundle: 'org.mozilla.firefox', pid: 702 };
  const CHROME_BETA: App = {
    name: 'Google Chrome Beta',
    bundle: 'com.google.Chrome.beta',
    pid: 703
  };
  const CHROME_WEB_APP: App = {
    name: 'YouTube',
    bundle: 'com.google.Chrome.app.agimnkijcaahngcdmfeangaknmldooml',
    pid: 704
  };
  const SAFARI_WEB_APP: App = {
    name: 'Gmail',
    bundle: 'com.apple.Safari.WebApp.7B0CFF31-6B2B-41ED-BE63-384268CC025B',
    pid: 705
  };
  const VS_CODE: App = { name: 'Code', bundle: 'com.microsoft.VSCode', pid: 706 };
  const WARP: App = { name: 'Warp', bundle: 'dev.warp.Warp-Stable', pid: 844 };
  const ASN = 'ASN:0x0-0x25025:';

  /** A finished process run, as the runner reports it. */
  const ran = (ok: boolean, stdout: string) => ({
    ok,
    stdout,
    stderr: '',
    code: ok ? 0 : 1,
    timedOut: false
  });

  /**
   * Puts each app in front for two looks 20 s apart (as it comes to the front, then while it
   * stays), and returns the focus moments stored and the arguments of every title read.
   */
  async function inFront(
    t: import('node:test').TestContext,
    access: AccessChoice | null,
    apps: App[]
  ) {
    const { memory } = await import('@uuli/memory');
    const { FRONT_MS, sampleFront } = await import('../src/lib/server/sources/front.ts');
    const mem = await memory();
    await mem.db.query(`delete from moments where kind = 'focus'`);
    await mem.setSetting('access', access);
    await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false, cursors: {} });

    // A stretch becomes a moment when it ends, so the clock is ours, moved in 20 s looks: a longer
    // jump is a gap Uuli did not see. It runs five minutes behind: a clock that ended ahead of real
    // time kept this file's process from exiting.
    let clock = Date.now() - 300_000;
    const now = t.mock.method(Date, 'now', () => clock);
    let front: App | null = null;
    const titleReads: string[][] = [];
    const exec: NonNullable<Parameters<typeof sampleFront>[0]> = async (file, args) => {
      if (file === '/usr/bin/lsappinfo' && args[0] === 'front')
        return ran(true, front ? `${ASN}\n` : '');
      if (file === '/usr/bin/lsappinfo' && args[0] === 'info' && front && args.at(-1) === ASN) {
        // lsappinfo prints only the keys asked for after -only, in its own format (measured).
        const keys = args[1] === '-only' ? args[2].split(',') : ['name', 'bundleID', 'pid'];
        let out = keys.includes('name') ? `"LSDisplayName"="${front.name}"\n` : '';
        if (front.bundle && keys.includes('bundleID'))
          out += `"CFBundleIdentifier"="${front.bundle}"\n`;
        if (front.pid !== undefined && keys.includes('pid')) out += `"pid"=${front.pid}\n`;
        return ran(true, out);
      }
      if (file === '/usr/bin/osascript' && front) {
        titleReads.push(args);
        if (front.titleFails) return ran(false, '');
        return ran(true, front.titleRead ?? `ok\t${front.bundle}\t${front.name} window\n`);
      }
      return ran(false, '');
    };

    for (const app of apps) {
      front = app;
      await sampleFront(exec);
      clock += FRONT_MS;
      await sampleFront(exec);
      clock += FRONT_MS;
    }
    front = null;
    await sampleFront(exec);
    // Restored here, not at the test's end: a test that calls this twice would otherwise leave the
    // first fake clock in place.
    now.mock.restore();

    const r = await mem.db.query<{ app: string; detail: string | null }>(
      `select app, detail from moments where kind = 'focus' order by at`
    );
    return { moments: r.rows, titleReads };
  }

  test("with the Searches and pages switch off, the watcher reads no declared browser's window title, a channel's and a web app's included", async (t) => {
    for (const access of [off, null]) {
      const { moments, titleReads } = await inFront(t, access, [
        CHROME,
        FIREFOX,
        CHROME_BETA,
        CHROME_WEB_APP,
        SAFARI_WEB_APP
      ]);
      assert.deepEqual(titleReads, []);
      assert.deepEqual(moments, [
        { app: 'Google Chrome', detail: null },
        { app: 'Firefox', detail: null },
        { app: 'Google Chrome Beta', detail: null },
        { app: 'YouTube', detail: null },
        { app: 'Gmail', detail: null }
      ]);
    }
  });

  test("with the switch off, the watcher keeps another app's window title and name as before, Warp's included", async (t) => {
    const { moments, titleReads } = await inFront(t, off, [VS_CODE, WARP]);
    assert.equal(titleReads.length, 4);
    assert.deepEqual(moments, [
      { app: 'Code', detail: 'Code window (1 min)' },
      { app: 'Warp', detail: 'Warp window (1 min)' }
    ]);
  });

  test("with the Searches and pages switch on, the watcher keeps a browser's window title", async (t) => {
    const { moments } = await inFront(t, on, [CHROME, FIREFOX, CHROME_WEB_APP]);
    assert.deepEqual(moments, [
      { app: 'Google Chrome', detail: 'Google Chrome window (1 min)' },
      { app: 'Firefox', detail: 'Firefox window (1 min)' },
      { app: 'YouTube', detail: 'YouTube window (1 min)' }
    ]);
  });

  test('the title read is given the pid and bundle id lsappinfo named, as arguments, never inside the script', async (t) => {
    const { titleReads } = await inFront(t, off, [WARP]);
    assert.equal(titleReads.length, 2);
    const [flag, language, e, script, pid, bundle, ...rest] = titleReads[0];
    assert.deepEqual(
      [flag, language, e, pid, bundle, rest],
      ['-l', 'JavaScript', '-e', '844', WARP.bundle, []]
    );
    assert.ok(!script.includes(WARP.bundle!) && !script.includes('844'));
    assert.match(script, /^function run\(argv\)/);
    // The script is valid JavaScript, checked by parsing it here, never by running it.
    assert.doesNotThrow(() => new Function(script));
  });

  test('a window title is kept only from an ok line with the bundle id lsappinfo named', async (t) => {
    // Each app's title read prints one of the script's other forms, or an ok line with another
    // app's id, which only a bug in the script could print. Nothing is kept from any of them.
    const { moments, titleReads } = await inFront(t, off, [
      { ...WARP, titleRead: 'notfront\n' },
      { ...VS_CODE, titleRead: 'gone\n' },
      { name: 'Notes', bundle: 'com.apple.Notes', pid: 707, titleRead: 'nowindow\n' },
      {
        name: 'Terminal',
        bundle: 'com.apple.Terminal',
        pid: 708,
        titleRead: `ok\tcom.google.Chrome\t${NYT_TITLE}\n`
      }
    ]);
    assert.equal(titleReads.length, 8);
    assert.deepEqual(moments, [
      { app: 'Warp', detail: null },
      { app: 'Code', detail: null },
      { app: 'Notes', detail: null },
      { app: 'Terminal', detail: null }
    ]);
  });

  test('an app lsappinfo gives no bundle id or no pid is noted without its window title, with the switch on or off', async (t) => {
    for (const access of [off, on]) {
      const { moments, titleReads } = await inFront(t, access, [
        { name: 'Sketchpad', pid: 709 },
        { name: 'Drawboard', bundle: 'com.example.drawboard' }
      ]);
      assert.deepEqual(titleReads, []);
      assert.deepEqual(moments, [
        { app: 'Sketchpad', detail: null },
        { app: 'Drawboard', detail: null }
      ]);
    }
  });

  test('when the title read fails, as without Accessibility, the app is still noted', async (t) => {
    const { moments, titleReads } = await inFront(t, off, [{ ...VS_CODE, titleFails: true }]);
    assert.equal(titleReads.length, 2);
    assert.deepEqual(moments, [{ app: 'Code', detail: null }]);
  });
});
