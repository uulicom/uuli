// The watcher's pages and files readers on Windows: pages from the profiles the browser scanner
// reads, copied only when they changed; files from the system's change notices, or a bounded walk
// of the picked folders where notices do not cover the stretch. Then its chat app alerts and its
// window titles on Windows, and your AI's icon read from a browser's saved site icons. The
// platform is swapped for one that says Windows, so the Windows branch runs on every system. Every
// page, file, folder, person and message here is invented, and the icons are stand-in bytes (hard
// rule 7).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, mock, test } from 'node:test';
import * as platform from '@uuli/platform';
import type { Notices } from '../src/lib/server/watch/file-events.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('watch-win');
// The watcher never notes the home folder's AppData, and on Windows the temp folder is inside
// it: this file's home folder is one of its own.
process.env.USERPROFILE = process.env.HOME;

/** Every database copied to read, every database queried, and every program started. */
const copied: string[] = [];
const opened: string[] = [];
const started: string[] = [];
/** What the watcher passed to the title reader, while the window titles block runs. */
const passed: { allowedOnWindows: boolean }[] = [];
let titlesBlock = false;
let idle = 0;
let onTitle: (() => Promise<void>) | undefined;

mock.module('@uuli/platform', {
  exports: {
    ...platform,
    os: 'win32',
    available: (id: platform.FeatureId, o: platform.Os = 'win32') => platform.available(id, o),
    withCopy: <T>(source: string, read: (copy: string) => Promise<T>) => {
      copied.push(source);
      return platform.withCopy(source, read);
    },
    queryText: (path: string, ...rest: [string, platform.QueryOptions?]) => {
      opened.push(path);
      return platform.queryText(path, ...rest);
    },
    run: (file: string, ...rest: [string[], platform.RunOptions?]) => {
      started.push(file);
      return platform.run(file, ...rest);
    },
    // The window titles block stands in for Windows' window manager, the one place that reads a
    // title; every other block reaches the platform's own readers, as before the merge.
    windowsIdleMs: async () => idle,
    frontApp: async () => (titlesBlock ? 'Notepad' : platform.frontApp()),
    frontWindowTitle: async (yes: { allowedOnWindows: boolean }) => {
      if (!titlesBlock) return platform.frontWindowTitle(yes);
      passed.push(yes);
      await onTitle?.();
      return null;
    }
  }
});
const { BROWSERS, WINDOWS_NOTIFICATIONS_DB } = await import('@uuli/funnel');
const { Memory, memory } = await import('@uuli/memory');
type Memory = (typeof Memory)['prototype'];
const { checkInboxes, setWatch, sweepNow, watchState } =
  await import('../src/lib/server/watch/sweep.ts');
const { sampleFront, currentFront, IDLE_AWAY_MS } =
  await import('../src/lib/server/sources/front.ts');
const { GET, POST } = await import('../src/routes/api/window-titles/+server.ts');
const { agentIcon } = await import('../src/lib/server/agent-icon.ts');
const { readVisits } = await import('../src/lib/server/sources/visits.ts');
const { WALK_LIMITS, neverNoted, skippedPath, walkChanged, within } =
  await import('../src/lib/server/watch/changed.ts');
const { MAX_NOTICED, changedOffMac, notice, plan, stopFileNotices } =
  await import('../src/lib/server/watch/file-events.ts');
after(stopFileNotices);

const NOW = Date.now();
const SINCE = new Date(NOW - 60_000);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19);

/** A Chromium History database with the given visits, as the browser keeps it. */
function history(profileDir: string, visits: { url: string; title: string; at: number }[]) {
  mkdirSync(profileDir, { recursive: true });
  const db = new DatabaseSync(join(profileDir, 'History'));
  db.exec(`create table urls (id integer primary key, url text, title text);
           create table visits (id integer primary key, url integer, visit_time integer);`);
  visits.forEach((v, i) => {
    db.prepare('insert into urls (id, url, title) values (?, ?, ?)').run(i + 1, v.url, v.title);
    // Chromium counts microseconds from 1601-01-01.
    const t = (BigInt(v.at) + 11_644_473_600_000n) * 1000n;
    db.prepare('insert into visits (url, visit_time) values (?, ?)').run(i + 1, t);
  });
  db.close();
}

test('Windows history respects the instant a breather ends within a second', async () => {
  const home = join(dir, 'breather');
  const edge = BROWSERS.find((b) => b.label === 'Microsoft Edge');
  assert.ok(edge?.chromium);
  const resume = Math.floor(NOW / 1000) * 1000 - 1500;
  history(
    join(home, edge.chromium, 'Default'),
    [-1, 0, 1].map((ms) => ({
      url: `https://example.org/page/${ms}`,
      title: String(ms),
      at: resume + ms
    }))
  );
  const { visits } = await readVisits(home, new Date(resume), { titles: true });
  assert.deepEqual(
    visits.map((v) => v.title),
    ['1']
  );
});

test('on Windows, pages since the cursor come from every profile the browser scanner reads', async () => {
  const home = join(dir, 'home');
  const browser = BROWSERS[0];
  assert.ok(browser.chromium, 'the first browser on Windows is a Chromium one');
  const userData = join(home, browser.chromium);
  history(join(userData, 'Default'), [
    { url: 'https://example.com/before', title: 'Read before the cursor', at: NOW - 120_000 },
    { url: 'https://example.com/recipes', title: 'Lentil soup', at: NOW - 30_000 },
    { url: 'file:///C:/notes.txt', title: 'A local file', at: NOW - 20_000 }
  ]);
  history(join(userData, 'Profile 1'), [
    { url: 'https://example.org/trains', title: 'Timetable', at: NOW - 10_000 }
  ]);
  // Not a person's profile: the scanner never reads it, and neither does the watcher.
  history(join(userData, 'System Profile'), [
    { url: 'https://example.net/internal', title: 'Internal', at: NOW - 5_000 }
  ]);

  const { visits } = await readVisits(home, SINCE, { titles: true });
  assert.deepEqual(
    visits.map((v) => ({ url: v.url, title: v.title, at: v.at.slice(0, 19), b: v.browser })),
    [
      {
        url: 'https://example.com/recipes',
        title: 'Lentil soup',
        at: iso(NOW - 30_000),
        b: browser.label
      },
      {
        url: 'https://example.org/trains',
        title: 'Timetable',
        at: iso(NOW - 10_000),
        b: browser.label
      }
    ]
  );
});

/** A file with the given modification time. */
function file(path: string, mtime: number) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'invented');
  utimesSync(path, new Date(mtime), new Date(mtime));
}

test('on Windows, files changed since the cursor are found by walking the picked folders', async () => {
  const docs = join(dir, 'Documents');
  const fresh = NOW - 30_000;
  file(join(docs, 'plan.txt'), fresh);
  file(join(docs, 'old.txt'), NOW - 3_600_000);
  file(join(docs, 'trip', 'packing.md'), fresh);
  // Not the person's own work, or not theirs to note.
  file(join(docs, 'node_modules', 'lib', 'index.js'), fresh);
  file(join(docs, '.cache', 'state.json'), fresh);
  file(join(docs, '~$plan.docx'), fresh);
  file(join(docs, 'desktop.ini'), fresh);
  file(join(docs, 'AppData', 'Local', 'Browser', 'state.json'), fresh);
  // A junction leads out of the picked folder: never followed.
  file(join(dir, 'elsewhere', 'other.txt'), fresh);
  symlinkSync(join(dir, 'elsewhere'), join(docs, 'link'), 'junction');

  const changed = await changedOffMac([docs], SINCE);
  assert.deepEqual(changed, [
    { path: join(docs, 'plan.txt'), at: new Date(fresh).toISOString() },
    { path: join(docs, 'trip', 'packing.md'), at: new Date(fresh).toISOString() }
  ]);
});

test('the walk reads each folder top level first and stops at its caps', async () => {
  const root = join(dir, 'caps');
  const a = join(root, 'Downloads');
  const b = join(root, 'Desktop');
  const fresh = NOW - 30_000;
  for (const n of ['1', '2', '3']) file(join(a, `top-${n}.txt`), fresh);
  file(join(a, 'deep', 'below.txt'), fresh);
  file(join(b, 'note.txt'), fresh);
  file(join(b, 'sub', 'inner.txt'), fresh);
  const names = (r: { path: string }[]) => r.map((x) => relative(root, x.path)).sort();

  // Two kept per folder, whichever two the system lists first: the other folder still gets its own.
  const two = names(await walkChanged([a, b], SINCE, { entries: 100, ms: 10_000, perFolder: 2 }));
  assert.deepEqual(
    two.map((p) => p.split(/[\\/]/)[0]),
    ['Desktop', 'Desktop', 'Downloads', 'Downloads']
  );
  assert.ok(!two.includes(join('Downloads', 'deep', 'below.txt')));
  // Six entries, the two top levels: both are read before anything deeper.
  assert.deepEqual(
    names(await walkChanged([a, b], SINCE, { entries: 6, ms: 10_000, perFolder: 80 })),
    [
      join('Desktop', 'note.txt'),
      join('Downloads', 'top-1.txt'),
      join('Downloads', 'top-2.txt'),
      join('Downloads', 'top-3.txt')
    ]
  );
  // No time left: nothing is read.
  assert.deepEqual(await walkChanged([a, b], SINCE, { entries: 100, ms: 0, perFolder: 80 }), []);
});

test('on Windows, a History not written since the cursor is not copied; a newer one is', async () => {
  const home = join(dir, 'home-quiet');
  const browser = BROWSERS[0];
  assert.ok(browser.chromium);
  const profile = join(home, browser.chromium, 'Default');
  history(profile, [{ url: 'https://example.com/soup', title: 'Soup', at: NOW - 10_000 }]);
  const db = join(profile, 'History');
  const age = (path: string, ms: number) => utimesSync(path, new Date(ms), new Date(ms));
  const read = async () =>
    (await readVisits(home, SINCE, { titles: true })).visits.map((v) => v.title);

  // The visit inside is after the cursor, but the file says nothing was written: not copied.
  age(db, NOW - 600_000);
  assert.deepEqual(await read(), []);
  // A newer journal or WAL means the browser wrote there: copied and read.
  for (const suffix of ['-journal', '-wal']) {
    writeFileSync(db + suffix, '');
    age(db + suffix, NOW - 600_000);
    assert.deepEqual(await read(), [], `an old ${suffix} changes nothing`);
    age(db + suffix, NOW);
    assert.deepEqual(await read(), ['Soup'], `a new ${suffix}`);
    rmSync(db + suffix);
  }
  age(db, NOW);
  assert.deepEqual(await read(), ['Soup'], 'a new History');
});

test('a notice is kept only for a path the walk would keep', () => {
  for (const kept of [join('trip', 'packing.md'), 'plan.txt', join('trip', 'build')])
    assert.equal(skippedPath(kept), false, kept);
  for (const skipped of [
    join('node_modules', 'lib', 'index.js'),
    join('site', 'dist', 'app.js'),
    join('.git', 'HEAD'),
    join('AppData', 'Local', 'Browser', 'state.json'),
    join('trip', '~$plan.docx'),
    'desktop.ini',
    join('$RECYCLE.BIN', 'x')
  ])
    assert.equal(skippedPath(skipped), true, skipped);
});

const notices = () => ({
  watchers: new Map(),
  noticed: new Map<string, Set<string>>(),
  lost: new Set<string>(),
  dropped: 0
});

test('a notice without a name, or one past the cap, sends its folder to the walk, counted', () => {
  const n = notices();
  notice(n, 'Docs', join('trip', 'packing.md'));
  notice(n, 'Docs', join('trip', 'packing.md'));
  notice(n, 'Docs', join('node_modules', 'x.js'));
  assert.deepEqual([...(n.noticed.get('Docs') ?? [])], [join('trip', 'packing.md')]);
  notice(n, 'Desk', null);
  assert.deepEqual([...n.lost], ['Desk']);

  for (let i = 1; i < MAX_NOTICED; i++) notice(n, 'Docs', `file-${i}.txt`);
  assert.equal(n.dropped, 0);
  notice(n, 'Down', 'one-too-many.txt');
  assert.equal(n.dropped, 1);
  assert.deepEqual([...n.lost].sort(), ['Desk', 'Down']);
  assert.equal(n.noticed.has('Down'), false);
});

test('a folder is read from notices only when its watcher covers the whole stretch', () => {
  const n = notices();
  const since = new Date(NOW);
  const watcher = (at: number) => ({ watcher: null as never, since: at });
  n.watchers.set('Before', watcher(NOW - 1));
  n.watchers.set('After', watcher(NOW + 1));
  n.watchers.set('Lost', watcher(NOW - 1));
  n.lost.add('Lost');
  assert.deepEqual(plan(n, ['Before', 'After', 'Lost', 'None'], since), {
    fromNotices: ['Before'],
    walk: ['After', 'Lost', 'None']
  });
});

/** The watchers and notices the sweep keeps between runs. */
const held = () => (globalThis as unknown as { uuliFileNotices: Notices }).uuliFileNotices;

/**
 * Resolves once a notice for `name` inside `folder` is held: at once if it already is, else on the
 * notice that adds it. A notice comes when the system sends it, so a fixed poll could give up
 * early and let a test go on as if the folder were quiet; this fails at `bound`, naming what was
 * noticed instead.
 */
function untilNoticed(folder: string, name: string, bound = 30_000): Promise<void> {
  const n = held();
  const has = () => n.noticed.get(folder)?.has(name) ?? false;
  if (has()) return Promise.resolve();
  const record = n.record;
  if (!record) throw new Error('the file notices module has not loaded');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      n.record = record;
      const got = [...(n.noticed.get(folder) ?? [])].join(', ') || 'nothing';
      reject(new Error(`no notice for ${name} within ${bound} ms; noticed: ${got}`));
    }, bound);
    n.record = (f, path) => {
      record(f, path);
      if (!has()) return;
      clearTimeout(timer);
      n.record = record;
      resolve();
    };
  });
}

/**
 * Waits until the watcher on `folder` is live: the system starts sending notices a moment after
 * the watcher opens. The probe is dated a minute back, so no sweep counts it as a change.
 */
async function watching(folder: string) {
  // A single write can land before the OS starts delivering notices. Repeat only the
  // backdated readiness probe. The changes tested below still happen exactly once.
  const probe = () => file(join(folder, 'probe.txt'), NOW - 60_000);
  probe();
  const again = setInterval(probe, 250);
  try {
    await untilNoticed(folder, 'probe.txt');
  } finally {
    clearInterval(again);
  }
}

test(
  'a file written deep in a watched folder is noticed and found without a walk',
  { timeout: 60_000 },
  async () => {
    const root = join(dir, 'Watched');
    // Changed before the watcher started: the walk sees it. Its time is before the second sweep's
    // stretch, so it stays out of that sweep even where the system reports a change made just before
    // the watcher started (macOS's FSEvents does; Windows does not).
    file(join(root, 'quiet.txt'), NOW - 30_000);
    const first = await changedOffMac([root], new Date(NOW - 60_000));
    assert.ok(
      first.some((f) => f.path.endsWith('quiet.txt')),
      'the first sweep walks'
    );

    await watching(root);
    const since = new Date();
    assert.deepEqual(plan(held(), [root], since).fromNotices, [root]);
    const deep = join(root, 'a', 'b', 'c', 'd', 'e', 'notes.txt');
    file(deep, Date.now());
    file(join(root, 'node_modules', 'pkg', 'index.js'), Date.now());
    await untilNoticed(root, relative(root, deep));

    const found = await changedOffMac([root], since);
    assert.deepEqual(
      found.map((f) => f.path),
      [deep]
    );

    // A folder no longer picked is no longer watched; stopping closes every watcher.
    await changedOffMac([], since);
    assert.equal(held().watchers.size, 0);
    await changedOffMac([root], since);
    assert.equal(held().watchers.size, 1);
    stopFileNotices();
    assert.equal(held().watchers.size, 0);
    file(join(root, 'after-stop.txt'), Date.now());
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(held().noticed.size, 0);
  }
);

test('a breather or turning the watcher off closes every folder watcher', async () => {
  const root = join(dir, 'Paused');
  mkdirSync(root, { recursive: true });
  for (const action of ['pause', 'off'] as const) {
    await changedOffMac([root], new Date());
    assert.equal(held().watchers.size, 1);
    await setWatch(action, 30);
    assert.equal(held().watchers.size, 0, action);
  }
});

/** Runs `fn` with these environment variables set, then puts back what was there. */
async function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const before = Object.keys(vars).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('a picked AppData is neither watched nor walked', async () => {
  const profile = join(dir, 'profile');
  const appData = join(profile, 'AppData');
  file(join(appData, 'Local', 'Browser', 'state.json'), NOW - 30_000);
  // The home the watcher reads (`readHome`): in a test, only a made-up one named here.
  await withEnv({ UULI_SCAN_HOME: profile }, async () => {
    assert.deepEqual(await changedOffMac([appData], SINCE), []);
    assert.equal(held().watchers.has(appData), false);
  });
  stopFileNotices();
});

// Node's path module follows the system it runs on, and only Windows paths carry a drive.
test(
  'a picked folder on another drive is noted, though every folder never noted is on this one',
  { skip: process.platform !== 'win32' && 'only Windows paths carry a drive' },
  () =>
    withEnv(
      {
        UULI_SCAN_HOME: join(dir, 'profile'),
        LOCALAPPDATA: join(dir, 'profile', 'AppData', 'Local')
      },
      async () => {
        const never = neverNoted();
        assert.ok(never.includes(join(dir, 'profile', 'AppData')));
        const here = parse(never[0]).root.toUpperCase();
        const other = here === 'D:\\' ? 'E:\\' : 'D:\\';
        assert.ok(
          never.every((root) => parse(root).root.toUpperCase() === here),
          'the folders never noted share one drive'
        );
        assert.equal(within(join(never[0], 'db'), never), true, 'inside one of them');
        assert.equal(within(join(other, 'code', 'garden'), never), false, 'on another drive');
      }
    )
);

test(
  "Uuli's own data and logs are never noted, even inside a picked folder",
  { timeout: 60_000 },
  async () => {
    const picked = join(dir, 'Everything');
    const data = join(picked, 'uuli-data');
    // Each system's logs folder lands inside the picked folder: Windows' under LOCALAPPDATA,
    // the Mac's under the home folder, Linux's under XDG_STATE_HOME.
    const env = {
      UULI_HOME: data,
      HOME: picked,
      USERPROFILE: picked,
      LOCALAPPDATA: join(picked, 'local'),
      XDG_STATE_HOME: join(picked, 'state')
    };
    await withEnv(env, async () => {
      const logs = platform.logsDir();
      assert.equal(relative(picked, logs).startsWith('..'), false, 'the logs are in the folder');
      const fresh = NOW - 30_000;
      file(join(data, 'db', 'memory.wal'), fresh);
      file(join(logs, 'core.log'), fresh);
      file(join(picked, 'notes.txt'), fresh);
      const walked = await changedOffMac([picked], SINCE);
      assert.deepEqual(
        walked.map((f) => f.path),
        [join(picked, 'notes.txt')],
        'the walk'
      );

      await watching(picked);
      const since = new Date();
      file(join(data, 'db', 'memory.wal'), Date.now());
      file(join(logs, 'core.log'), Date.now());
      file(join(picked, 'later.txt'), Date.now());
      await untilNoticed(picked, 'later.txt');
      const noticed = await changedOffMac([picked], since);
      assert.deepEqual(
        noticed.map((f) => f.path),
        [join(picked, 'later.txt')],
        'the notices'
      );
    });
    stopFileNotices();
  }
);

test('a picked folder deleted and made again is walked and watched afresh; a gone one is not watched', async () => {
  const root = join(dir, 'Replaced');
  mkdirSync(root, { recursive: true });
  await changedOffMac([root], new Date());
  const before = held().watchers.get(root)?.watcher;
  assert.ok(before, 'watched');
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  const since = new Date();
  file(join(root, 'after.txt'), Date.now());

  const found = await changedOffMac([root], since);
  assert.deepEqual(
    found.map((f) => f.path),
    [join(root, 'after.txt')]
  );
  const after = held().watchers.get(root)?.watcher;
  assert.ok(after && after !== before, 'a new watcher for the new folder');

  rmSync(root, { recursive: true, force: true });
  await changedOffMac([root], new Date());
  assert.equal(held().watchers.has(root), false);
  stopFileNotices();
});

test('the notices keep at most 80 changed files per picked folder, each folder its own', async () => {
  const a = join(dir, 'ManyA');
  const b = join(dir, 'ManyB');
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  await changedOffMac([a, b], new Date());
  const since = new Date();
  const count = WALK_LIMITS.perFolder + 5;
  for (const folder of [a, b]) {
    const names = Array.from({ length: count }, (_, i) => `file-${i}.txt`);
    for (const n of names) file(join(folder, n), Date.now());
    // Held as the notices would hold them, so the count does not wait on the system.
    held().noticed.set(folder, new Set(names));
  }
  const found = await changedOffMac([a, b], since);
  for (const folder of [a, b])
    assert.equal(
      found.filter((f) => f.path.startsWith(folder + sep)).length,
      WALK_LIMITS.perFolder,
      folder
    );
  stopFileNotices();
});

/** Sets what was picked and the watcher's state, then runs one sweep. */
async function sweepWith(files: boolean, folders: string[], watch: Record<string, unknown> = {}) {
  const mem = await memory();
  await mem.setSetting('access', { sources: { files, browser: false, agents: false }, folders });
  await mem.setSetting('watch', {
    on: true,
    pausedUntil: null,
    aiSort: false,
    backfilled: true,
    cursors: {},
    ...watch
  });
  return sweepNow();
}

test('a sweep with files turned off closes the folder watchers', async () => {
  const root = join(dir, 'FilesOff');
  mkdirSync(root, { recursive: true });
  await changedOffMac([root], new Date());
  assert.equal(held().watchers.size, 1);
  assert.ok(await sweepWith(false, [root]), 'the sweep ran');
  assert.equal(held().watchers.size, 0);
});

test('a sweep that finds noting off or in a breather closes the folder watchers', async () => {
  const root = join(dir, 'Stopped');
  mkdirSync(root, { recursive: true });
  for (const watch of [{ on: false }, { pausedUntil: '9999-12-31T00:00:00.000Z' }]) {
    await changedOffMac([root], new Date());
    assert.equal(held().watchers.size, 1);
    assert.equal(await sweepWith(true, [root], watch), null, 'nothing read');
    assert.equal(held().watchers.size, 0, JSON.stringify(watch));
  }
});

test('a breather taken while a sweep runs closes the watchers that sweep opened', async (t) => {
  const root = join(dir, 'PausedMidway');
  mkdirSync(root, { recursive: true });
  stopFileNotices();
  // `memory()` hands out a new wrapper each call, so the setting is read through the class.
  const read = Memory.prototype.getSetting;
  // Once the sweep has opened its watchers, the person takes a breather.
  t.mock.method(Memory.prototype, 'getSetting', async function (this: Memory, key: string) {
    const value = await read.call(this, key);
    return key === 'watch' && held().watchers.size > 0
      ? { ...(value as object), pausedUntil: '9999-12-31T00:00:00.000Z' }
      : value;
  });
  assert.ok(await sweepWith(true, [root]), 'the sweep ran');
  assert.equal(held().watchers.size, 0);
});

test('a changed file becomes a moment titled with its name alone, never its whole path', async () => {
  const root = join(dir, 'Titles');
  file(join(root, 'budget.txt'), Date.now());
  stopFileNotices();
  assert.ok(await sweepWith(true, [root]), 'the sweep ran');
  const mem = await memory();
  const rows = await mem.db.query<{ title: string }>(
    "select title from moments where source = 'files' and detail like $1",
    ['%Titles%']
  );
  assert.deepEqual(
    rows.rows.map((r) => r.title),
    ['budget.txt']
  );
  stopFileNotices();
});

describe('chat app alerts on Windows', () => {
  // The watcher's chat app alerts on Windows: read only with the messages switch on, and on a
  // resume, or when a timed breather ends, the messages source's alert row jumps to the newest
  // toast in Windows' own notification store, so the gap is never read. With the switch off the
  // store is never copied: the file's platform records every database it copies.
  before(emptyMemory);

  // Its own scan home holds Windows' notification store, set for this block only.
  const alertsDir = mkdtempSync(join(tmpdir(), 'uuli-alerts-win-'));
  const home = join(alertsDir, 'home');
  const keptScanHome = process.env.UULI_SCAN_HOME;
  before(() => {
    process.env.UULI_SCAN_HOME = home;
  });
  after(() => {
    if (keptScanHome === undefined) delete process.env.UULI_SCAN_HOME;
    else process.env.UULI_SCAN_HOME = keptScanHome;
    rmSync(alertsDir, { recursive: true, force: true });
  });

  /** The messages source's place in Windows' store: the last toast id it read, if any. */
  async function alertRow(): Promise<number | undefined> {
    const all = await (await memory()).getSetting<Record<string, { cursor?: string }>>('sources');
    const cursor = all?.messages?.cursor;
    return cursor === undefined ? undefined : (JSON.parse(cursor) as { alert?: number }).alert;
  }

  /** Windows counts time in 100-nanosecond ticks from 1601-01-01. */
  const fileTime = (ms: number) => BigInt(ms) * 10_000n + 116_444_736_000_000_000n;

  // Two Slack toasts, ids 7 and 9: ids are Windows' own counter, so they need not be consecutive.
  {
    const path = join(home, WINDOWS_NOTIFICATIONS_DB);
    mkdirSync(join(path, '..'), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(`create table NotificationHandler (RecordId integer primary key, PrimaryId text);
             create table Notification (Id integer, HandlerId integer, Type text, Payload blob, ArrivalTime integer);
             insert into NotificationHandler values (1, 'com.tinyspeck.slackdesktop_8yrtsj140pw4g!Slack');`);
    const toast = (id: number, title: string, body: string) =>
      db
        .prepare('insert into Notification values (?, 1, ?, ?, ?)')
        .run(
          id,
          'toast',
          Buffer.from(
            `<toast><visual><binding template="ToastGeneric"><text>${title}</text><text>${body}</text></binding></visual></toast>`
          ),
          fileTime(Date.now() - 60_000)
        );
    toast(7, 'Mara Quill', 'The seed catalogue came in');
    toast(9, '#allotment', 'Shed key is under the blue pot');
    db.close();
  }

  /**
   * Sets the messages switch, the watcher's state and, when given, the messages source's place in
   * the alert store; nothing else is read.
   */
  async function set(messages: boolean, watch: Record<string, unknown>, alert?: number) {
    const mem = await memory();
    await mem.setSetting('access', {
      sources: { browser: false, files: false, agents: false, calendar: false },
      folders: [],
      deep: { messages }
    });
    await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false, ...watch });
    const all = (await mem.getSetting<Record<string, { cursor?: string }>>('sources')) ?? {};
    const { messages: _, ...rest } = all;
    await mem.setSetting(
      'sources',
      alert === undefined ? rest : { ...rest, messages: { cursor: JSON.stringify({ alert }) } }
    );
  }

  test('on Windows a sweep reads no chat alert while the messages switch is off, and reads them once it is on', async () => {
    await set(false, {});
    assert.equal((await sweepNow())?.messages, 0);
    assert.equal(await alertRow(), undefined, 'the store was not read');
    await set(true, {}, 0);
    assert.equal((await sweepNow())?.messages, 2);
    assert.equal(await alertRow(), 9);
  });

  test("on Windows a resume moves the alert row to the newest toast in Windows' store", async () => {
    await set(true, { pausedUntil: '9999-12-31T00:00:00.000Z' }, 0);
    await setWatch('resume');
    await sweepEnded();
    assert.equal(await alertRow(), 9);
  });

  test("with the messages switch off, neither a resume nor a sweep copies Windows' store", async () => {
    const store = join(home, WINDOWS_NOTIFICATIONS_DB);
    await set(false, { pausedUntil: '9999-12-31T00:00:00.000Z' }, 3);
    copied.length = 0;
    await setWatch('resume');
    await sweepEnded();
    assert.equal(await alertRow(), 3, 'the row stays where it was');
    assert.equal((await sweepNow())?.messages, 0);
    assert.ok(!copied.includes(store), 'the notification store was never copied');
  });

  test('a timed breather that ends on its own skips its gap, as a resume does', async () => {
    const ended = new Date(Date.now() - 60_000).toISOString();
    await set(true, { pausedUntil: ended }, 0);
    assert.equal((await sweepNow())?.messages, 0, 'nothing that came during the breather is read');
    assert.equal(await alertRow(), 9);
    assert.equal((await watchState()).pausedUntil, null);
    await sweepEnded();
  });

  test('new Windows chat previews are read between sweeps, only while allowed and once per change', async () => {
    const store = join(home, WINDOWS_NOTIFICATIONS_DB);
    const db = new DatabaseSync(store);
    try {
      db.exec('pragma journal_mode=wal;');
      const add = (id: number) =>
        db
          .prepare('insert into Notification values (?, 1, ?, ?, ?)')
          .run(
            id,
            'toast',
            Buffer.from(
              '<toast><visual><binding><text>Mara Quill</text><text>Bring seeds for the garden.</text></binding></visual></toast>'
            ),
            fileTime(Date.now() - 1000)
          );
      await set(true, {}, 9);
      await sweepNow();
      copied.length = 0;
      await checkInboxes();
      assert.ok(!copied.includes(store), 'no copy for an unchanged database');
      add(11);
      await checkInboxes();
      assert.equal(await alertRow(), 11);
      const copies = copied.length;
      assert.ok(copied.includes(store));
      await checkInboxes();
      assert.equal(copied.length, copies);
      await set(false, {}, 11);
      add(12);
      await checkInboxes();
      assert.equal(await alertRow(), 11);
      assert.equal(copied.length, copies, 'nothing read with alerts disabled');
      await set(true, { pausedUntil: '9999-12-31T00:00:00.000Z' }, 11);
      await sweepNow();
      add(13);
      await checkInboxes();
      assert.equal(await alertRow(), 11);
      assert.equal(copied.length, copies, 'nothing read while paused');
    } finally {
      db.close();
    }
  });

  /** A resume starts a sweep of its own; it ends before the next test, and this folder, go. */
  async function sweepEnded() {
    const g = globalThis as { uuliWatch?: { running?: boolean } };
    while (g.uuliWatch?.running) await new Promise((r) => setTimeout(r, 20));
  }
});

describe('Note window titles', () => {
  // "Note window titles": Your day asks once, either answer is kept, and the watcher passes the
  // answer to the platform's title reader, the one place that reads a title off the Mac. While this
  // block runs, the file's platform records what the watcher passes.
  before(emptyMemory);
  before(() => {
    titlesBlock = true;
  });
  after(() => {
    titlesBlock = false;
  });

  const post = (body: unknown) =>
    POST({
      request: new Request('http://127.0.0.1/api/window-titles', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
  const answer = async () => (await GET()).json();
  /** What the watcher passes to the title reader on its next look at the app in front. */
  const nextLook = async () => {
    passed.length = 0;
    await sampleFront();
    assert.equal(passed.length, 1);
    return passed[0];
  };

  test('until the person answers, Your day asks and the watcher passes no yes', async () => {
    await (await memory()).setSetting('watch', { on: true, pausedUntil: null, cursors: {} });
    assert.deepEqual(await answer(), { answered: false, on: false });
    assert.deepEqual(await nextLook(), {
      allowedOnWindows: false,
      expectedApp: 'Notepad',
      pages: false
    });
  });

  test('Turn on is kept, the offer does not come back, and the watcher passes the yes', async () => {
    assert.equal((await post({ on: true })).status, 200);
    assert.deepEqual(await answer(), { answered: true, on: true });
    assert.deepEqual(await nextLook(), {
      allowedOnWindows: true,
      expectedApp: 'Notepad',
      pages: false
    });
  });

  test('Not now is kept too, and the watcher passes no yes', async () => {
    assert.equal((await post({ on: false })).status, 200);
    assert.deepEqual(await answer(), { answered: true, on: false });
    assert.deepEqual(await nextLook(), {
      allowedOnWindows: false,
      expectedApp: 'Notepad',
      pages: false
    });
  });

  test('idle time and an explicit no to apps stop sampling before looking at a title', async () => {
    passed.length = 0;
    assert.equal(currentFront()?.app, 'Notepad');
    idle = IDLE_AWAY_MS;
    await sampleFront();
    idle = 0;
    assert.equal(currentFront(), null);
    await (await memory()).setSetting('access', { sources: { apps: false } });
    await sampleFront();
    assert.equal(currentFront(), null);
    assert.deepEqual(passed, []);
  });

  test('an answer that is not true or false is refused and changes nothing', async () => {
    assert.equal((await post({ on: 'yes' })).status, 400);
    assert.deepEqual(await answer(), { answered: true, on: false });
  });

  test('a breather or off ends the current app immediately, even between looks', async () => {
    for (const action of ['pause', 'off'] as const) {
      await (await memory()).setSetting('access', { sources: { apps: true } });
      await (await memory()).setSetting('watch', { on: true, pausedUntil: null });
      await sampleFront();
      assert.equal(currentFront()?.app, 'Notepad');
      await setWatch(action);
      assert.equal(currentFront(), null);
    }
  });

  test('a look still waiting for a window cannot restart app time during a breather', async () => {
    await (await memory()).setSetting('access', { sources: { apps: true } });
    await (await memory()).setSetting('watch', { on: false, pausedUntil: null });
    await sampleFront();
    await (await memory()).setSetting('watch', { on: true, titles: true, pausedUntil: null });
    onTitle = async () => {
      await setWatch('pause');
    };
    try {
      await sampleFront();
      assert.equal(currentFront(), null);
    } finally {
      onTitle = undefined;
    }
  });
});

describe("your AI's icon on Windows", () => {
  // Your AI's icon on Windows: the site icon a browser saved, read from a copy of the browser's
  // Favicons, never the app's own icon. The file's platform records what its query and process
  // runners were asked to open and start. The reader looks in the home folder (on Windows Node
  // takes it from USERPROFILE, elsewhere HOME) and a sandbox reads only its scan home, so all three
  // point at this block's folder while it runs.
  const iconDir = mkdtempSync(join(tmpdir(), 'uuli-icon-win-'));
  const homes = ['HOME', 'USERPROFILE', 'UULI_SCAN_HOME'] as const;
  const kept = homes.map((key) => process.env[key]);
  before(() => {
    for (const key of homes) process.env[key] = iconDir;
  });
  after(() => {
    homes.forEach((key, i) => {
      if (kept[i] === undefined) delete process.env[key];
      else process.env[key] = kept[i];
    });
    rmSync(iconDir, { recursive: true, force: true });
  });

  const SMALL = Buffer.from('a 16 pixel stand-in icon');
  const LARGE = Buffer.from('a 32 pixel stand-in icon');
  const OTHER = Buffer.from('an icon for another site');

  /** A Favicons database as Chromium keeps it: icons by id, and the pages that use each. */
  function favicons(profileDir: string, icons: { page: string; width: number; image: Buffer }[]) {
    mkdirSync(profileDir, { recursive: true });
    const db = new DatabaseSync(join(profileDir, 'Favicons'));
    db.exec(`create table favicon_bitmaps (id integer primary key, icon_id integer, width integer, image_data blob);
             create table icon_mapping (id integer primary key, page_url text, icon_id integer);`);
    icons.forEach((icon, i) => {
      db.prepare('insert into favicon_bitmaps (icon_id, width, image_data) values (?, ?, ?)').run(
        i + 1,
        icon.width,
        icon.image
      );
      db.prepare('insert into icon_mapping (page_url, icon_id) values (?, ?)').run(
        icon.page,
        i + 1
      );
    });
    db.close();
  }

  // The second browser's second profile: the reader walks every browser and profile to find it.
  const [first, second] = BROWSERS;
  assert.ok(first.chromium && second.chromium, 'Windows reads Chromium browsers first');
  favicons(join(iconDir, first.chromium, 'Default'), [
    { page: 'https://example.com/', width: 32, image: OTHER }
  ]);
  const live = join(iconDir, second.chromium, 'Profile 1', 'Favicons');
  favicons(join(iconDir, second.chromium, 'Profile 1'), [
    { page: 'https://claude.ai/new', width: 16, image: SMALL },
    { page: 'https://www.claude.ai/chats', width: 32, image: LARGE },
    { page: 'https://example.org/claude.ai/', width: 64, image: OTHER }
  ]);

  test("on Windows your AI's icon is the largest one a browser saved for its site", async () => {
    opened.length = 0;
    started.length = 0;
    assert.deepEqual(await agentIcon('claude'), LARGE);
    assert.ok(opened.length > 0, 'a Favicons database was read');
    for (const path of opened) assert.notEqual(path, live, 'read from a copy, never in place');
    assert.deepEqual(
      started,
      [],
      "no program was started: never the Mac's defaults, sips or sqlite3"
    );
  });

  test('on Windows a provider whose site no browser saved gets no icon, and the page draws a letter', async () => {
    assert.equal(await agentIcon('codex'), null);
  });
});
