// Organize against a made-up home folder in the temp directory: the plan's
// groups, the guardrails on names, and a full move, Trash and undo cycle.
// Run from apps/core: node --test test/organize.test.ts
// Trash batches and their crashes use a stand-in Trash in the temp folder. One test goes
// through the real Trash (Finder on the Mac, the Recycle Bin on Windows), on temp files only,
// so it runs only with UULI_FINDER_TEST=1. Linux uses a private Trash in this
// worker's throwaway home. Symlinks are skipped where the system refuses them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  type Stats,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, win32 } from 'node:path';
import { after, before, describe, it, test } from 'node:test';
import { unavailable } from '@uuli/platform';
import type { Approval } from '#lib/organize/types.ts';
import {
  applyGroup,
  freeName,
  readJournal,
  undoBatch,
  writeDraftFile
} from '#lib/server/organize/apply.ts';
import {
  appFor,
  buildPlan,
  copyOf,
  HIDDEN_MARK,
  type Plan,
  type PlanFile,
  type PlanGroup,
  planView,
  rememberPlan,
  versionOf,
  visibleName
} from '#lib/server/organize/plan.ts';
import {
  cloudOnlyFiles,
  everydayRoots,
  homeRelative,
  scanFolders
} from '#lib/server/organize/scan.ts';
import { POST } from '../src/routes/api/organize/apply/+server.ts';

const DAY = 86_400_000;
// Linux records the fixture's real birth time and cannot backdate it.
// Advance the simulated planning day and date the files relative to it.
const trashName = process.platform === 'win32' ? 'Recycle Bin' : 'Trash';
const NOW = Date.now() + (process.platform === 'linux' ? 430 * DAY : 0);

let home: string;
let journal: string;
/** False where the system refuses to make a symlink (Windows without Developer Mode). */
let symlinks = true;

/** Every file made, with the date it was given. */
const dated: [string, Date][] = [];

function file(rel: string, bytes: number, age: number | Date): string {
  const path = join(home, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.alloc(bytes, 7));
  const t = typeof age === 'number' ? new Date(NOW - age * DAY) : age;
  utimesSync(path, t, t);
  dated.push([path, t]);
  return path;
}

/**
 * Organize counts a file's age from the newer of its change and creation dates. macOS moves the
 * creation date back with an older change date; Windows keeps it at the moment the file was
 * made, and Node cannot set it, so PowerShell sets it here, in one call.
 */
function backdateCreationOnWindows() {
  if (process.platform !== 'win32') return;
  const lines = dated.map(
    ([p, t]) =>
      `(Get-Item -LiteralPath '${p.replace(/'/g, "''")}' -Force).CreationTimeUtc = [DateTimeOffset]::FromUnixTimeMilliseconds(${t.getTime()}).UtcDateTime`
  );
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', lines.join('; ')], {
    windowsHide: true
  });
}

/** No meaning matches: every text gets its own direction, so only exact words file things. */
async function noMeaning(texts: string[]): Promise<number[][]> {
  return texts.map((_, i) => {
    const v = new Array(texts.length + 1).fill(0);
    v[i] = 1;
    return v;
  });
}

const folders = () => ['Downloads', 'Desktop', 'Documents', 'Pictures'].map((f) => join(home, f));
const roots = () => everydayRoots(folders(), { home });

/** The yes the card sends: the plan it was drawn from and every file still picked. */
function approve(
  p: Plan,
  g: PlanGroup,
  action: Approval['action'],
  files: PlanFile[] = g.files
): Approval {
  return { planId: p.id, groupId: g.id, action, fileIds: files.map((f) => f.id) };
}

/**
 * A Trash in the temp folder in Finder's place, so no test touches the real one. It can stop
 * the way a crash would: before it moves anything, or after it moved the files and before
 * Organize heard where they landed. Or the first file can vanish just before Finder reaches it,
 * so Finder refuses it. `landed` keeps each move and `vanished` where that file went, so a test
 * can put files back.
 */
function fakeTrash(how?: 'before the move' | 'after the move' | 'the first file vanishes') {
  const linux = process.platform === 'linux';
  const base = join(home, 'uuli', 'Trash');
  const dir = linux ? join(base, 'files') : join(home, 'Trash');
  if (linux) mkdirSync(join(base, 'info'), { recursive: true, mode: 0o700 });
  mkdirSync(dir, { recursive: true });
  const landed: { from: string; to: string }[] = [];
  const vanished: { from: string; to: string }[] = [];
  const move = async (paths: string[]) => {
    if (how === 'before the move') throw new Error('stopped before the Trash call');
    const to = paths.map((from, i) => {
      if (how === 'the first file vanishes' && i === 0) {
        const away = join(home, 'Elsewhere', basename(from));
        mkdirSync(dirname(away), { recursive: true });
        renameSync(from, away);
        vanished.push({ from, to: away });
        return null;
      }
      const there = freeName(dir, basename(from));
      if (linux)
        writeFileSync(
          join(base, 'info', basename(there) + '.trashinfo'),
          '[Trash Info]\nPath=' + encodeURIComponent(from) + '\nDeletionDate=2026-12-01T13:00:00\n'
        );
      renameSync(from, there);
      landed.push({ from, to: there });
      return there;
    });
    if (how === 'after the move') throw new Error('stopped before the file lines');
    return to;
  };
  return { dir, move, landed, vanished };
}

type JournalLine = { type: string; id?: string; batch?: string; from?: string; to?: string };

function journalLines(): JournalLine[] {
  return readFileSync(journal, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as JournalLine);
}

/** The newest batch's id and its lines, for a batch whose apply never returned. */
function lastBatch(): { id: string; lines: JournalLine[] } {
  const all = journalLines();
  const id = all.findLast((l) => l.type === 'batch')!.id!;
  return { id, lines: all.filter((l) => l.batch === id) };
}

async function plan(): Promise<Plan> {
  return buildPlan({
    folders: folders(),
    home,
    now: NOW,
    apps: ['Slack', 'zoom.us'],
    known: [
      { id: 'e:tidewick', label: 'tidewick', type: 'entity' },
      { id: 'e:github', label: 'github', type: 'entity' }
    ],
    embed: noMeaning,
    bigMediaBytes: 4096
  });
}

before(() => {
  home = mkdtempSync(join(tmpdir(), 'uuli-organize-'));
  // The apply route acts on the default journal: keep it in the temp folder too.
  process.env.UULI_HOME = join(home, 'uuli');
  journal = join(home, 'uuli', 'organize', 'journal.jsonl');
  for (const f of ['Downloads', 'Desktop', 'Documents', 'Pictures', 'Movies'])
    mkdirSync(join(home, f));
  // Second copies.
  file('Downloads/Screen Recording 2025-01-01 at 10.00.00.mov', 3000, 90);
  file('Downloads/Screen Recording 2025-01-01 at 10.00.00-lowres.mov', 1000, 90);
  file('Downloads/Report.pdf', 100, 2);
  file('Downloads/Report (1).pdf', 100, 1);
  file('Documents/Taxes/tax return 2024.pdf', 120, 200);
  file('Downloads/tax return 2024.pdf', 120, 40);
  // Installers and builds.
  file('Downloads/Slack-4.41.105-macOS.dmg', 500, 60);
  file('Downloads/Ringer-1.4.2.dmg', 400, 70);
  file('Downloads/Ringer-1.5.0.dmg', 410, 50);
  // Screenshots, old and new.
  file('Desktop/Screenshot 2025-03-04 at 09.10.11.png', 50, new Date(2025, 2, 4, 9));
  file('Desktop/Screenshot 2025-03-05 at 09.10.11.png', 60, new Date(2025, 2, 5, 9));
  file('Desktop/Screenshot 2026-11-18 at 09.10.11.png', 70, 1);
  // A big video nobody has opened.
  file('Downloads/holiday.mov', 5000, 400);
  // A project Uuli knows.
  file('Downloads/tidewick pitch deck.pdf', 30, 45);
  file('Desktop/Tidewick level notes.txt', 20, 45);
  file('Documents/tidewick_budget.xlsx', 25, 45);
  // Things that stay.
  file('Downloads/new-thing.zip', 80, 3);
  file('Downloads/.hidden', 10, 300);
  file('Documents/app/.git/HEAD', 10, 300);
  file('Documents/app/index.ts', 10, 300);
  backdateCreationOnWindows();
  try {
    symlinkSync(join(home, 'Downloads/holiday.mov'), join(home, 'Desktop/holiday link.mov'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
    symlinks = false;
  }
});

after(() => rmSync(home, { recursive: true, force: true }));

describe('name helpers', () => {
  it('finds copies, versions and installers', () => {
    assert.equal(copyOf('Report (1).pdf', 'pdf'), 'Report.pdf');
    assert.equal(copyOf('Report copy.pdf', 'pdf'), 'Report.pdf');
    assert.equal(copyOf('Report.pdf', 'pdf'), null);
    assert.deepEqual(versionOf('Ringer-1.4.2.dmg'), { key: 'ringer-*.dmg', version: [1, 4, 2] });
    assert.equal(versionOf('Ringer-1.5.0.dmg')?.key, 'ringer-*.dmg');
    assert.equal(versionOf('IMG_4410.png'), null);
    assert.equal(appFor('Slack-4.41.105-macOS-arm64.dmg', ['Slack']), 'Slack');
    assert.equal(appFor('Zoom.pkg', ['zoom.us']), 'zoom.us');
    assert.equal(appFor('Tidewick-notes.zip', ['Slack']), null);
  });

  it('reads no blocks on disk as cloud-only on the Mac, and the online-only mark on Windows', async () => {
    const files = [
      { path: 'small', st: { size: 100, blocks: 0 } as Stats },
      { path: 'here', st: { size: 100, blocks: 8 } as Stats },
      { path: 'online', st: { size: 100, blocks: 8 } as Stats }
    ];
    // Stands in for Windows' attribute check, which no test can make a real placeholder for.
    const marked = async (paths: string[]) => new Set(paths.filter((p) => p === 'online'));
    assert.deepEqual([...(await cloudOnlyFiles(files, 'darwin', marked))], ['small']);
    assert.deepEqual(
      [...(await cloudOnlyFiles(files, 'win32', marked))],
      ['online'],
      'NTFS reports 0 blocks for small files, so Windows asks for the mark instead'
    );
  });

  it('writes a folder under home with / on every system', () => {
    assert.equal(homeRelative(join('/h', 'Documents', 'Taxes'), '/h'), 'Documents/Taxes');
  });
});

describe('the plan', () => {
  it('proposes the expected groups, largest savings first', async () => {
    const p = await plan();
    const v = planView(p);
    const byTitle = new Map(v.groups.map((g) => [g.title, g]));
    const names = (title: string) =>
      p.groups
        .find((g) => g.title === title)!
        .files.map((f) => f.name)
        .sort();

    assert.deepEqual(names('Screen recordings saved twice'), [
      'Screen Recording 2025-01-01 at 10.00.00-lowres.mov'
    ]);
    // A new second copy counts; the filed copy in Documents is the one kept.
    assert.deepEqual(names('Files saved twice'), ['Report (1).pdf', 'tax return 2024.pdf']);
    assert.deepEqual(names('Installers for apps you already have'), ['Slack-4.41.105-macOS.dmg']);
    assert.deepEqual(names('Older versions of the same download'), ['Ringer-1.4.2.dmg']);
    assert.deepEqual(names('Screenshots older than a month'), [
      'Screenshot 2025-03-04 at 09.10.11.png',
      'Screenshot 2025-03-05 at 09.10.11.png'
    ]);
    assert.deepEqual(names('Big videos you have not opened in six months'), ['holiday.mov']);
    assert.deepEqual(names('Files about Tidewick'), [
      'Tidewick level notes.txt',
      'tidewick pitch deck.pdf',
      'tidewick_budget.xlsx'
    ]);
    assert.equal(
      byTitle.get('Files about Tidewick')!.actions[0].label,
      'Move to Documents/Tidewick'
    );
    assert.equal(
      byTitle.get('Screenshots older than a month')!.actions[0].label,
      'Move to Pictures/Screenshots'
    );

    const all = p.groups.flatMap((g) => g.files.map((f) => f.name));
    for (const stays of ['new-thing.zip', '.hidden', 'index.ts', 'Report.pdf'])
      assert.ok(!all.includes(stays), `${stays} stays`);
    assert.ok(!all.includes('Screenshot 2026-11-18 at 09.10.11.png'), 'a new screenshot stays');

    // Savings order: groups with a Trash action, biggest first.
    assert.equal(v.groups[0].title, 'Big videos you have not opened in six months');
    assert.ok(v.freeable > 0);
  });

  it('leaves a symlink out of every group', async (t) => {
    if (!symlinks) return t.skip('this system refuses symlinks (EPERM)');
    const all = (await plan()).groups.flatMap((g) => g.files.map((f) => f.name));
    assert.ok(!all.includes('holiday link.mov'));
  });

  it('shows folders with / on every system, as its labels do', async () => {
    const v = planView(await plan());
    const shot = v.groups.find((g) => g.kind === 'screenshots')!;
    assert.ok(shot.files.every((f) => f.folder === 'Desktop'));
    const taxes = v.groups.flatMap((g) => g.files).filter((f) => f.folder.includes('Taxes'));
    for (const f of taxes) assert.equal(f.folder, 'Documents/Taxes');
    assert.deepEqual(v.folders, ['Downloads', 'Desktop', 'Documents', 'Pictures']);
    const topic = v.groups.find((g) => g.kind === 'topic')!;
    assert.equal(topic.actions[0].dest, 'Documents/Tidewick');
  });

  it('shows ordinary filenames without exposing parent paths', async () => {
    const solo = mkdtempSync(join(tmpdir(), 'uuli-organize-private-'));
    try {
      for (const n of ['Report', 'wifi passwords'])
        for (const copy of ['', ' (1)']) {
          const path = join(solo, 'Downloads', `${n}${copy}.pdf`);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, 'x');
        }
      const v = planView(await buildPlan({ folders: [join(solo, 'Downloads')], home: solo }));
      const text = JSON.stringify(v);
      assert.match(text, /password/i);
      const twice = v.groups.find((g) => g.title === 'Files saved twice')!;
      assert.equal(twice.privateCount, 0);
      assert.ok(twice.files.every((f) => f.name));
      // No paths reach the page.
      assert.ok(!text.includes(solo));
    } finally {
      rmSync(solo, { recursive: true, force: true });
    }
  });

  it('groups files with credential words like other duplicates', async () => {
    const solo = mkdtempSync(join(tmpdir(), 'uuli-organize-private-'));
    try {
      for (const n of ['bank passwords', 'backup codes', 'api token'])
        for (const copy of ['', ' (1)']) {
          const path = join(solo, 'Downloads', `${n}${copy}.pdf`);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, 'x');
        }
      const v = planView(await buildPlan({ folders: [join(solo, 'Downloads')], home: solo }));
      assert.equal(v.groups.length, 1);
      assert.equal(v.groups[0].title, 'Files saved twice');
      assert.match(JSON.stringify(v), /password/i);
    } finally {
      rmSync(solo, { recursive: true, force: true });
    }
  });
});

describe('files kept only in the cloud', () => {
  const report = () => join(home, 'Downloads', 'Report.pdf');
  const marked = async (files: { path: string }[]) =>
    new Set(files.map((f) => f.path).filter((p) => p === report()));

  it('are left out of the scan and counted', async () => {
    const all = await scanFolders(await roots());
    const some = await scanFolders(await roots(), marked);
    assert.ok(all.files.some((f) => f.path === report()));
    assert.ok(!some.files.some((f) => f.path === report()));
    assert.equal(some.files.length, all.files.length - 1);
    assert.equal(some.cloud, all.cloud + 1);
  });

  it('are never moved, even when the plan holds them', async () => {
    const p = await plan();
    const shots = p.groups.find((g) => g.kind === 'screenshots')!;
    const everyFile = async (files: { path: string }[]) => new Set(files.map((f) => f.path));
    const r = await applyGroup(approve(p, shots, 'move'), {
      plan: p,
      journal,
      cloudOnly: everyFile
    });
    assert.deepEqual(r, {
      ok: true,
      done: 0,
      bytes: 0,
      skipped: shots.files.map((f) => ({ id: f.id, name: f.name, reason: 'cloud' }))
    });
    for (const f of shots.files) assert.ok(existsSync(f.path), 'still where it was');
  });
});

describe('which picked folders are everyday folders', () => {
  it('on the Mac, by name as before: Movies counts, and so does a Downloads folder anywhere', async () => {
    const ada = '/Users/ada';
    const picked = ['Movies', 'Projects/Downloads', 'Videos', 'Music'].map((f) =>
      posix.join(ada, f)
    );
    const r = await everydayRoots(picked, { os: 'darwin', home: ada });
    assert.deepEqual(
      [...r],
      [
        [posix.join(ada, 'Movies'), 'videos'],
        [posix.join(ada, 'Projects/Downloads'), 'downloads']
      ]
    );
  });

  it('on Windows, the known folders count, Videos included, whatever the case of the path', async () => {
    const ada = 'C:\Users\Ada';
    const picked = ['Videos', 'downloads', 'Projects\Downloads', 'Movies'].map((f) =>
      win32.join(ada, f)
    );
    const r = await everydayRoots(picked, { os: 'win32', home: ada });
    assert.deepEqual(
      [...r],
      [
        [win32.join(ada, 'Videos'), 'videos'],
        [win32.join(ada, 'downloads'), 'downloads']
      ]
    );
  });

  it(
    'on Linux, a folder the system names in another language counts',
    // user-dirs.dirs holds posix paths, which a Windows temp folder is not.
    { skip: process.platform === 'win32' ? 'needs a posix home folder' : false },
    async () => {
      const solo = mkdtempSync(join(tmpdir(), 'uuli-organize-names-'));
      try {
        mkdirSync(join(solo, '.config'));
        writeFileSync(join(solo, '.config', 'user-dirs.dirs'), 'XDG_VIDEOS_DIR="$HOME/Vidéos"\n');
        const videos = posix.join(solo, 'Vidéos');
        const r = await everydayRoots([videos, posix.join(solo, 'Videos')], {
          os: 'linux',
          home: solo
        });
        assert.deepEqual([...r], [[videos, 'videos']]);
      } finally {
        rmSync(solo, { recursive: true, force: true });
      }
    }
  );

  it(
    'off the Mac, a plan looks in the Videos folder',
    { skip: process.platform === 'darwin' ? 'the Mac knows the videos folder as Movies' : false },
    async () => {
      const solo = mkdtempSync(join(tmpdir(), 'uuli-organize-videos-'));
      try {
        for (const n of ['Walk.mp4', 'Walk (1).mp4']) {
          mkdirSync(join(solo, 'Videos'), { recursive: true });
          writeFileSync(join(solo, 'Videos', n), 'x');
        }
        const p = await buildPlan({ folders: [join(solo, 'Videos')], home: solo });
        assert.deepEqual(p.roots, [join(solo, 'Videos')]);
        assert.deepEqual(
          p.groups.flatMap((g) => g.files.map((f) => f.name)),
          ['Walk (1).mp4']
        );
      } finally {
        rmSync(solo, { recursive: true, force: true });
      }
    }
  );
});

describe('when the check for cloud-only files cannot run', () => {
  const fails = async (files: { path: string }[]) =>
    Object.assign(new Set(files.map((f) => f.path)), { failed: true });

  it('every file is left out and counted as not checked, never as cloud', async () => {
    const all = await scanFolders(await roots());
    const r = await scanFolders(await roots(), fails);
    assert.deepEqual(r.files, []);
    assert.equal(r.cloud, all.cloud);
    assert.equal(r.unchecked, all.files.length);
    assert.equal(all.unchecked, 0);
  });

  it('nothing is moved, and each file is skipped as not checked', async () => {
    const p = await plan();
    const shots = p.groups.find((g) => g.kind === 'screenshots')!;
    const r = await applyGroup(approve(p, shots, 'move'), { plan: p, journal, cloudOnly: fails });
    assert.deepEqual(r, {
      ok: true,
      done: 0,
      bytes: 0,
      skipped: shots.files.map((f) => ({ id: f.id, name: f.name, reason: 'unchecked' }))
    });
  });
});

describe('apply and undo', () => {
  it('refuses anything not in the plan', async () => {
    const p = await plan();
    const shots = p.groups.find((g) => g.kind === 'screenshots')!;
    assert.equal(
      (
        await applyGroup(
          { planId: p.id, groupId: 'nope', action: 'move', fileIds: ['x'] },
          { plan: p, journal }
        )
      ).ok,
      false
    );
    const installers = p.groups.find((g) => g.kind === 'installers')!;
    assert.equal(
      (await applyGroup(approve(p, installers, 'move'), { plan: p, journal })).ok,
      false,
      'installers can only go to the Trash'
    );
    assert.equal(
      (
        await applyGroup(
          { planId: p.id, groupId: shots.id, action: 'move', fileIds: ['x'] },
          { plan: p, journal }
        )
      ).ok,
      false
    );
    assert.equal((await applyGroup(approve(p, shots, 'move'), { plan: null })).ok, false);
  });

  it('moves a group into dated folders, never over a file, and undoes it', async () => {
    const taken = file('Pictures/Screenshots/2025-03/Screenshot 2025-03-04 at 09.10.11.png', 5, 10);
    const p = await plan();
    const shots = p.groups.find((g) => g.kind === 'screenshots')!;
    const r = await applyGroup(approve(p, shots, 'move'), { plan: p, journal });
    assert.equal(r.ok, true);
    assert.equal(r.done, 2);
    const month = join(home, 'Pictures/Screenshots/2025-03');
    assert.deepEqual(readdirSync(month).sort(), [
      'Screenshot 2025-03-04 at 09.10.11 2.png',
      'Screenshot 2025-03-04 at 09.10.11.png',
      'Screenshot 2025-03-05 at 09.10.11.png'
    ]);
    assert.equal(readFileSync(taken).length, 5, 'the file already there is untouched');
    assert.ok(!existsSync(join(home, 'Desktop/Screenshot 2025-03-04 at 09.10.11.png')));

    const [batch] = readJournal(journal);
    assert.equal(batch.id, r.batchId);
    assert.equal(batch.count, 2);
    assert.equal(batch.where, 'Pictures/Screenshots');
    assert.equal(batch.undone, false);

    const u = await undoBatch(r.batchId!, journal);
    assert.deepEqual(u, { ok: true, restored: 2, refused: [] });
    assert.ok(existsSync(join(home, 'Desktop/Screenshot 2025-03-04 at 09.10.11.png')));
    assert.ok(existsSync(join(home, 'Desktop/Screenshot 2025-03-05 at 09.10.11.png')));
    assert.equal(readJournal(journal)[0].undone, true);
    rmSync(join(home, 'Pictures/Screenshots'), { recursive: true });
  });

  it('removes folders it made when undoing, and refuses to undo onto a taken name', async () => {
    const p = await plan();
    const topic = p.groups.find((g) => g.kind === 'topic')!;
    const r = await applyGroup(approve(p, topic, 'move'), { plan: p, journal });
    assert.equal(r.done, 3);
    assert.ok(existsSync(join(home, 'Documents/Tidewick/tidewick pitch deck.pdf')));
    // Something new now sits where one file used to be.
    file('Downloads/tidewick pitch deck.pdf', 1, 0);
    const u = await undoBatch(r.batchId!, journal);
    assert.equal(u.ok, false);
    assert.equal(u.restored, 2);
    assert.deepEqual(u.refused, [{ name: 'tidewick pitch deck.pdf', reason: 'taken' }]);
    assert.equal(readJournal(journal)[0].undoneCount, 2);
    assert.ok(existsSync(join(home, 'Documents/Tidewick')), 'a folder still holding a file stays');
    // Once the spot is free, undo finishes the job and the empty folder goes.
    rmSync(join(home, 'Downloads/tidewick pitch deck.pdf'));
    const again = await undoBatch(r.batchId!, journal);
    assert.deepEqual(again, { ok: true, restored: 1, refused: [] });
    assert.ok(!existsSync(join(home, 'Documents/Tidewick')));
  });

  it(
    'skips a file that changed since the plan',
    { skip: unavailable('organize-trash')?.reason ?? false },
    async () => {
      const p = await plan();
      const versions = p.groups.find((g) => g.kind === 'old-versions')!;
      writeFileSync(versions.files[0].path, 'changed');
      const r = await applyGroup(approve(p, versions, 'trash'), { plan: p, journal });
      assert.equal(r.done, 0);
      assert.deepEqual(
        r.skipped.map((s) => s.reason),
        ['changed']
      );
    }
  );

  it(
    'refuses the Trash where it does not work yet, and says why',
    { skip: unavailable('organize-trash') ? false : 'the Trash works on this system' },
    async () => {
      const p = await plan();
      const versions = p.groups.find((g) => g.kind === 'old-versions')!;
      const batches = readJournal(journal).length;
      const r = await applyGroup(approve(p, versions, 'trash'), { plan: p, journal });
      assert.equal(r.ok, false);
      assert.equal(r.message, unavailable('organize-trash')!.reason);
      assert.equal(r.done, 0);
      assert.ok(existsSync(versions.files[0].path), 'the file stays where it is');
      assert.equal(readJournal(journal).length, batches, 'nothing new in the journal');
    }
  );

  it('skips a locked file', { skip: unavailable('organize-in-use')?.reason ?? false }, async () => {
    const p = await plan();
    const media = p.groups.find((g) => g.kind === 'old-media')!;
    // Windows has no Locked flag; Uuli counts a read-only file as locked there.
    if (process.platform !== 'darwin') chmodSync(media.files[0].path, 0o444);
    else execFileSync('/usr/bin/chflags', ['uchg', media.files[0].path]);
    try {
      const l = await applyGroup(approve(p, media, 'move'), { plan: p, journal });
      assert.deepEqual(
        l.skipped.map((s) => s.reason),
        ['locked']
      );
      assert.ok(existsSync(media.files[0].path));
    } finally {
      if (process.platform !== 'darwin') chmodSync(media.files[0].path, 0o666);
      else execFileSync('/usr/bin/chflags', ['nouchg', media.files[0].path]);
    }
  });

  it('refuses an approval made on a plan rebuilt since, and moves nothing', async () => {
    const seen = await plan();
    rememberPlan(await plan());
    try {
      const topic = seen.groups.find((g) => g.kind === 'topic')!;
      const r = await applyGroup(approve(seen, topic, 'move'), { journal });
      assert.equal(r.ok, false);
      assert.equal(r.message, 'This plan changed since you looked. Look at it again.');
      for (const f of topic.files) assert.ok(existsSync(f.path), `${f.name} stays where it was`);
    } finally {
      rememberPlan(null);
    }
  });

  it('an approval moves exactly the files it names, and one naming none is refused', async () => {
    const p = await plan();
    const topic = p.groups.find((g) => g.kind === 'topic')!;
    const send = async (body: unknown) =>
      POST({
        request: new Request('http://127.0.0.1:4600/api/organize/apply', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
      } as Parameters<typeof POST>[0]);
    const { fileIds, ...noFiles } = approve(p, topic, 'move');
    assert.equal((await send(noFiles)).status, 400, 'no file list');
    assert.equal((await send({ ...noFiles, fileIds: [] })).status, 400, 'an empty file list');
    assert.equal((await send({ ...noFiles, fileIds, planId: undefined })).status, 400, 'no plan');

    assert.equal(topic.files.length, 3);
    const [left, ...picked] = topic.files;
    const r = await applyGroup(approve(p, topic, 'move', picked), { plan: p, journal });
    assert.equal(r.done, 2);
    assert.ok(existsSync(left.path), 'the file taken out of the group stays');
    for (const f of picked) assert.ok(!existsSync(f.path), `${f.name} moved`);
    assert.equal((await undoBatch(r.batchId!, journal)).restored, 2);
  });

  it('a move cut off before its journal line is still undone', async () => {
    const p = await plan();
    const topic = p.groups.find((g) => g.kind === 'topic')!;
    const [one] = topic.files;
    const r = await applyGroup(approve(p, topic, 'move', [one]), { plan: p, journal });
    assert.equal(r.done, 1);
    assert.ok(!existsSync(one.path));
    // The crash: the move happened, but its `file` line never reached the journal.
    const lines = readFileSync(journal, 'utf8').trim().split('\n');
    const cut = lines.filter((l) => {
      const line = JSON.parse(l) as { type: string; batch?: string };
      return !(line.type === 'file' && line.batch === r.batchId);
    });
    assert.equal(cut.length, lines.length - 1);
    writeFileSync(journal, cut.join('\n') + '\n');

    const u = await undoBatch(r.batchId!, journal);
    assert.deepEqual(u, { ok: true, restored: 1, refused: [] });
    assert.ok(existsSync(one.path), 'the file is back where it was');
    assert.ok(!existsSync(join(home, 'Documents/Tidewick')), 'the folder made for it goes');
    const listed = readJournal(journal).find((b) => b.id === r.batchId);
    assert.deepEqual(
      [listed?.count, listed?.undone],
      [1, true],
      'History lists the move, and as undone'
    );
  });

  it('ignores a move that was written down but never made', async () => {
    const p = await plan();
    const topic = p.groups.find((g) => g.kind === 'topic')!;
    const [one] = topic.files;
    const batch = 'b-never-moved';
    const to = join(home, 'Documents/Tidewick', one.name);
    mkdirSync(dirname(journal), { recursive: true });
    writeFileSync(
      journal,
      [
        {
          type: 'batch',
          id: batch,
          at: new Date().toISOString(),
          title: 'x',
          action: 'move',
          where: 'Documents/Tidewick'
        },
        { type: 'intent', batch, from: one.path, to, bytes: one.bytes, private: false }
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join(''),
      { flag: 'a' }
    );
    assert.ok(!readJournal(journal).some((b) => b.id === batch), 'History leaves it out');
    assert.deepEqual(await undoBatch(batch, journal), { ok: true, restored: 0, refused: [] });
    assert.ok(existsSync(one.path), 'the file stays where it is');
  });

  it('writes an intent line for every file before the Trash move, then a file line for each, and undoes the batch', async () => {
    const p = await plan();
    const dupes = p.groups.find((g) => g.title === 'Files saved twice')!;
    const paths = dupes.files.map((f) => f.path);
    assert.ok(paths.length >= 2, 'the batch moves more than one file');
    const trash = fakeTrash();
    const r = await applyGroup(approve(p, dupes, 'trash'), { plan: p, journal, trash });
    assert.equal(r.done, paths.length);
    for (const f of paths) assert.ok(!existsSync(f), `${basename(f)} left its place`);

    const { lines } = lastBatch();
    assert.deepEqual(
      lines.map((l) => l.type),
      [...paths.map(() => 'intent'), ...paths.map(() => 'file'), 'complete'],
      'every intent line comes before the first file line, and the batch ends complete'
    );
    assert.deepEqual(
      lines.filter((l) => l.type === 'intent').map((l) => [l.from, l.to]),
      paths.map((f) => [f, trash.dir])
    );
    assert.deepEqual(
      lines.filter((l) => l.type === 'file').map((l) => [l.from, l.to]),
      trash.landed.map((m) => [m.from, m.to])
    );
    const listed = readJournal(journal).find((b) => b.id === r.batchId);
    assert.deepEqual([listed?.where, listed?.count], [trashName, paths.length]);

    const u = await undoBatch(r.batchId!, journal);
    assert.deepEqual(u, { ok: true, restored: paths.length, refused: [] });
    for (const f of paths) assert.ok(existsSync(f), `${basename(f)} is back`);
  });

  it('a Trash batch cut off before the Trash call leaves every file in place and nothing to undo', async () => {
    const p = await plan();
    const dupes = p.groups.find((g) => g.title === 'Files saved twice')!;
    const paths = dupes.files.map((f) => f.path);
    const trash = fakeTrash('before the move');
    await assert.rejects(applyGroup(approve(p, dupes, 'trash'), { plan: p, journal, trash }));

    const { id, lines } = lastBatch();
    assert.deepEqual(
      lines.map((l) => [l.type, l.from]),
      paths.map((f) => ['intent', f]),
      'the intent lines were written before the call'
    );
    for (const f of paths) assert.ok(existsSync(f), `${basename(f)} stays where it was`);
    assert.ok(!readJournal(journal).some((b) => b.id === id), 'History leaves it out');
    assert.deepEqual(await undoBatch(id, journal), { ok: true, restored: 0, refused: [] });
    for (const f of paths) assert.ok(existsSync(f), `${basename(f)} still stays where it was`);
  });

  it('a Trash batch cut off after the Trash call, before its file lines, is still in History', async () => {
    const p = await plan();
    const dupes = p.groups.find((g) => g.title === 'Files saved twice')!;
    const paths = dupes.files.map((f) => f.path);
    const trash = fakeTrash('after the move');
    await assert.rejects(applyGroup(approve(p, dupes, 'trash'), { plan: p, journal, trash }));
    try {
      const { id, lines } = lastBatch();
      assert.ok(!lines.some((l) => l.type === 'file'), 'the crash came before any file line');
      for (const f of paths) assert.ok(!existsSync(f), `${basename(f)} went to the Trash`);
      const listed = readJournal(journal).find((b) => b.id === id);
      assert.deepEqual(
        [listed?.where, listed?.count, listed?.undone],
        [trashName, paths.length, false],
        'History lists every file that went'
      );
      // Finder named each file's place in the Trash, but the crash came before it was written
      // down, so Undo moves nothing back and Finder's Put Back is the way.
      const u = await undoBatch(id, journal);
      assert.deepEqual(
        [u.ok, u.restored, u.refused.map((x) => x.reason)],
        [false, 0, paths.map(() => 'gone')]
      );
      for (const m of trash.landed) assert.ok(existsSync(m.to), 'it stays in the Trash');
    } finally {
      for (const m of trash.landed) if (existsSync(m.to)) renameSync(m.to, m.from);
    }
  });

  it('a file Finder refused because it had just vanished is not in History as moved, once the batch completed', async () => {
    const p = await plan();
    const dupes = p.groups.find((g) => g.title === 'Files saved twice')!;
    const paths = dupes.files.map((f) => f.path);
    assert.ok(paths.length >= 2, 'one file vanishes and at least one goes');
    const trash = fakeTrash('the first file vanishes');
    try {
      const r = await applyGroup(approve(p, dupes, 'trash'), { plan: p, journal, trash });
      assert.deepEqual(
        [r.done, r.skipped.map((s) => s.reason)],
        [paths.length - 1, ['failed']],
        'apply counts the vanished file as skipped'
      );
      assert.equal(lastBatch().lines.at(-1)?.type, 'complete', 'the batch ran to its end');
      const listed = readJournal(journal).find((b) => b.id === r.batchId);
      assert.equal(listed?.count, r.done, 'History counts what apply counted');
      const u = await undoBatch(r.batchId!, journal);
      assert.deepEqual(u, { ok: true, restored: r.done, refused: [] });
      assert.equal(readJournal(journal).find((b) => b.id === r.batchId)?.undone, true);
    } finally {
      for (const m of [...trash.landed, ...trash.vanished])
        if (existsSync(m.to)) renameSync(m.to, m.from);
    }
  });

  it('an Undo a crash cut off partway is finished by the next Undo, and History says undone', async (t) => {
    const p = await plan();
    const topic = p.groups.find((g) => g.kind === 'topic')!;
    const r = await applyGroup(approve(p, topic, 'move'), { plan: p, journal });
    assert.equal(r.done, 3);

    // The real Undo, stopped at its second rename: the journal as it stood at that moment is
    // what a crash there leaves, with the first file back and the others not. Every rename after
    // the first fails, so nothing more moves before the journal is put back to that moment.
    const real = fs.renameSync;
    let renames = 0;
    let atCrash: string | undefined;
    const rename = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (++renames === 1) return real(from, to);
      atCrash ??= readFileSync(journal, 'utf8');
      throw new Error('the crash');
    });
    syncBuiltinESMExports();
    try {
      await undoBatch(r.batchId!, journal);
    } finally {
      rename.mock.restore();
      syncBuiltinESMExports();
    }
    assert.ok(atCrash, 'Undo reached its second rename');
    writeFileSync(journal, atCrash);
    assert.equal(
      topic.files.filter((f) => existsSync(f.path)).length,
      1,
      'the crash came after one file was back'
    );
    assert.ok(existsSync(join(home, 'Documents/Tidewick')), 'the folder still holds the others');

    const cut = readJournal(journal).find((b) => b.id === r.batchId);
    const u = await undoBatch(r.batchId!, journal);
    assert.deepEqual(
      { history: [cut?.undone, cut?.undoneCount], undo: u },
      { history: [false, 1], undo: { ok: true, restored: 2, refused: [] } },
      'History counts the file already back, and the next Undo brings the rest'
    );
    for (const f of topic.files) assert.ok(existsSync(f.path), `${f.name} is back`);
    assert.equal(readJournal(journal).find((b) => b.id === r.batchId)?.undone, true);
    assert.ok(!existsSync(join(home, 'Documents/Tidewick')), 'the folder made for the batch goes');
  });

  it('Undo refuses a file that moved on from where Uuli put it, on every Undo', async () => {
    const p = await plan();
    const topic = p.groups.find((g) => g.kind === 'topic')!;
    const r = await applyGroup(approve(p, topic, 'move'), { plan: p, journal });
    assert.equal(r.done, 3);
    const [moved] = lastBatch().lines.filter((l) => l.type === 'file');
    const away = join(home, 'Elsewhere', basename(moved.to!));
    mkdirSync(dirname(away), { recursive: true });
    renameSync(moved.to!, away);
    try {
      const refused = [{ name: basename(moved.from!), reason: 'gone' }];
      assert.deepEqual(await undoBatch(r.batchId!, journal), { ok: false, restored: 2, refused });
      assert.equal(readJournal(journal).find((b) => b.id === r.batchId)?.undoneCount, 2);
      assert.deepEqual(await undoBatch(r.batchId!, journal), { ok: false, restored: 0, refused });
    } finally {
      renameSync(away, moved.from!);
      rmSync(join(home, 'Documents/Tidewick'), { recursive: true, force: true });
    }
  });

  it('a moved file is claimed only when its target is free and its source is a file, and each check alone refuses it', () => {
    // An Undo a crash cut off after its intent line: whether each file is back is read from the
    // disk. One batch per case, so each case's History line answers for that case alone.
    const place = join(home, 'Cut-off undo');
    const own = join(place, 'journal.jsonl');
    const cases = {
      'target taken': { source: 'file', target: 'taken' },
      'source not a file': { source: 'folder', target: 'free' },
      'both checks pass': { source: 'file', target: 'free' }
    } as const;
    const lines: object[] = [];
    for (const [name, c] of Object.entries(cases)) {
      const batch = `b-${name.replaceAll(' ', '-')}`;
      const from = join(place, name, 'notes.txt');
      const to = join(place, name, 'Moved', 'notes.txt');
      mkdirSync(dirname(to), { recursive: true });
      if (c.source === 'file') writeFileSync(from, 'notes');
      else mkdirSync(from);
      if (c.target === 'taken') writeFileSync(to, 'notes');
      lines.push(
        {
          type: 'batch',
          id: batch,
          at: new Date(NOW).toISOString(),
          title: name,
          action: 'move',
          where: 'Moved'
        },
        { type: 'file', batch, from, to, bytes: 5, private: false },
        { type: 'complete', batch },
        { type: 'undo-intent', batch, restoring: [from] }
      );
    }
    writeFileSync(own, lines.map((l) => JSON.stringify(l) + '\n').join(''));
    const undone = Object.fromEntries(readJournal(own).map((b) => [b.title, b.undone]));
    assert.deepEqual(undone, {
      'target taken': false,
      'source not a file': false,
      'both checks pass': true
    });
  });

  it('a draft whose write fails partway leaves no file in Uuli Drafts, and its next write leaves no hidden file', (t) => {
    const drafts = join(home, 'Uuli Drafts');
    const own = join(home, 'Drafts journal', 'journal.jsonl');
    mkdirSync(drafts, { recursive: true });
    const to = join(drafts, 'Reply to Sam.md');
    const draft = { title: 'Reply to Sam', to, text: 'Halden deck is late, sorry' };
    // The disk fills after a draft's first bytes. The journal's appends reach `writeFileSync`
    // too, so only a write inside Uuli Drafts fails.
    const real = fs.writeFileSync;
    const full = t.mock.method(
      fs,
      'writeFileSync',
      (path: fs.PathOrFileDescriptor, data: Buffer, opts?: fs.WriteFileOptions) => {
        if (typeof path !== 'string' || dirname(path) !== drafts) return real(path, data, opts);
        real(path, data.subarray(0, 4), opts);
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      }
    );
    syncBuiltinESMExports();
    try {
      assert.throws(() => writeDraftFile(draft, own), { code: 'ENOSPC' });
    } finally {
      full.mock.restore();
      syncBuiltinESMExports();
    }
    const visible = () => readdirSync(drafts).filter((n) => !n.startsWith('.'));
    assert.deepEqual(visible(), [], 'no partial draft in Uuli Drafts');
    assert.deepEqual(readJournal(own), [], 'nothing listed');

    writeDraftFile(draft, own);
    assert.deepEqual(readdirSync(drafts), ['Reply to Sam.md'], 'the draft, and no hidden file');
    assert.equal(readFileSync(to, 'utf8'), draft.text);
    assert.equal(readJournal(own).length, 1);
  });

  it(
    'puts files in the system Trash and brings them back',
    {
      skip:
        process.platform !== 'linux' && process.env.UULI_FINDER_TEST !== '1'
          ? 'uses the real Trash; set UULI_FINDER_TEST=1'
          : (unavailable('organize-trash')?.reason ?? false)
    },
    async () => {
      const p = await plan();
      const installers = p.groups.find((g) => g.kind === 'installers')!;
      const from = installers.files[0].path;
      const r = await applyGroup(approve(p, installers, 'trash'), { plan: p, journal });
      assert.equal(r.done, 1, JSON.stringify(r));
      assert.ok(!existsSync(from));
      const lines = readFileSync(journal, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      const moved = lines.find((l) => l.type === 'file' && l.batch === r.batchId);
      assert.match(
        moved.to,
        process.platform === 'win32'
          ? /\\\$Recycle\.Bin\\/i
          : process.platform === 'linux'
            ? /\/Trash\/files\//
            : /\/\.Trash\//
      );
      assert.ok(existsSync(moved.to), 'it sits in the Trash');
      assert.equal(readJournal(journal)[0].where, trashName);

      const u = await undoBatch(r.batchId!, journal);
      assert.deepEqual(u, { ok: true, restored: 1, refused: [] });
      assert.ok(existsSync(from));
      assert.ok(!existsSync(moved.to));
    }
  );
});

describe('names on screen', () => {
  it('a name with a hidden direction mark or a line break shows a mark on the card and in History, and an emoji name stays as it is', async () => {
    const odd = mkdtempSync(join(tmpdir(), 'uuli-organize-names-'));
    try {
      const docs = join(odd, 'Documents');
      const box = join(docs, 'in‮box');
      const names = [
        'invoice‮fdp.exe',
        process.platform === 'win32' ? 'notes\u2028rm.txt' : 'notes\nrm.txt',
        '\u{1F468}‍\u{1F469}‍\u{1F467} trip.jpg'
      ];
      mkdirSync(docs);
      const files: PlanFile[] = names.map((name, i) => {
        const path = join(docs, name);
        writeFileSync(path, 'x');
        // What the scan would read: apply checks the file is still this one.
        const at = lstatSync(path).mtimeMs;
        const ext = name.split('.').pop()!;
        return {
          id: `f${i}`,
          path,
          name,
          ext,
          root: docs,
          rootKind: 'documents',
          loose: true,
          bytes: 1,
          mtime: at,
          atime: at,
          birthtime: at,
          touched: at,
          private: false
        };
      });
      const p: Plan = {
        id: 'names',
        at: new Date().toISOString(),
        home: odd,
        roots: [docs],
        groups: [
          {
            id: 'g',
            kind: 'topic',
            title: 'Files about in‮box',
            reason: 'They belong in in‮box.',
            files,
            actions: [
              {
                kind: 'move',
                label: 'Move to Documents/in‮box',
                dest: 'Documents/in‮box',
                dirs: new Map(files.map((f) => [f.id, box]))
              }
            ]
          }
        ],
        skipped: { cloud: 0, unchecked: 0, recent: 0 }
      };

      const [card] = planView(p).groups;
      const shown = card.files.map((f) => f.name);
      assert.deepEqual(shown, [
        `invoice${HIDDEN_MARK}fdp.exe`,
        `notes${HIDDEN_MARK}rm.txt`,
        names[2]
      ]);
      assert.deepEqual(card.examples, shown);
      const text = JSON.stringify(card);
      assert.ok(!text.includes('‮') && !text.includes('\\n'), 'no hidden character on the card');

      const j = join(odd, 'journal.jsonl');
      const r = await applyGroup(approve(p, p.groups[0], 'move'), { plan: p, journal: j });
      assert.equal(r.done, 3, JSON.stringify(r));
      for (const name of names)
        assert.ok(existsSync(join(box, name)), 'the files move under their own names');
      const [batch] = readJournal(j);
      assert.equal(batch.where, `Documents/in${HIDDEN_MARK}box`);
      assert.ok(!batch.title.includes('‮'));
    } finally {
      rmSync(odd, { recursive: true, force: true });
    }
  });

  it('a line separator in a name shows a mark', () => {
    // NTFS through Win32 refuses a literal newline, so also test the unsaved name.
    assert.equal(visibleName('notes\nrm.txt'), `notes${HIDDEN_MARK}rm.txt`);
    assert.equal(visibleName('report\u2028final.pdf'), `report${HIDDEN_MARK}final.pdf`);
  });

  it('a paragraph separator in a name shows a mark', () => {
    assert.equal(visibleName('report\u2029final.pdf'), `report${HIDDEN_MARK}final.pdf`);
  });

  it('the England, Scotland and Wales flags stay as they are', () => {
    const flags = [
      '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}',
      '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}',
      '\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}'
    ];
    for (const flag of flags) assert.equal(visibleName(`${flag} trip.jpg`), `${flag} trip.jpg`);
  });

  it('tag characters with no black flag before them, or a flag with no cancel tag, show marks', () => {
    // The tag letters for "exe", which draw nothing on their own.
    const exe = '\u{E0065}\u{E0078}\u{E0065}';
    assert.equal(visibleName(`notes${exe}\u{E007F}.txt`), `notes${HIDDEN_MARK.repeat(4)}.txt`);
    assert.equal(
      visibleName(`notes\u{1F3F4}${exe}.txt`),
      `notes\u{1F3F4}${HIDDEN_MARK.repeat(3)}.txt`
    );
  });
});

describe('a name hidden by the words inside it', () => {
  // Organize hides a file name by the words inside it, not only by the name as written. Every
  // file below is made up, in a temp folder.
  test('digits next to words do not hide filenames', async () => {
    const home = mkdtempSync(join(tmpdir(), 'uuli-organize-names-'));
    try {
      const downloads = join(home, 'Downloads');
      mkdirSync(downloads, { recursive: true });
      // A second copy of each, so the copy lands in the "saved twice" group and the plan shows it.
      for (const name of ['old2passwords', 'Q3token', 'holiday'])
        for (const copy of ['', ' (1)']) writeFileSync(join(downloads, `${name}${copy}.pdf`), 'x');

      const plan = await buildPlan({ folders: [downloads], home });
      const files = plan.groups.flatMap((g) => g.files);
      const privacy = (stem: string) => {
        const named = files.filter((f) => f.name.startsWith(stem));
        assert.equal(named.length, 1, `${stem}: its second copy is in the plan`);
        return named[0].private;
      };
      assert.equal(privacy('old2passwords'), false);
      assert.equal(privacy('Q3token'), false);
      assert.equal(privacy('holiday'), false, 'an ordinary name is shown');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
