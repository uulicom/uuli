// Desktop, Documents and Downloads: Uuli reads one only once macOS allows it, asks only on the
// person's click or a run they started, and never lets an unanswered question hold a read. A
// stand-in plays macOS's answers, so no test opens a real folder. Every path here is invented.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('folder-access', { scan: true, closeMemory: true });
const home = join(dir, 'home');

const { memory } = await import('@uuli/memory');
const { askFolder, folderAccess, foldersForRun, readableNow, skipFolders, useFolderReader } =
  await import('#lib/server/folder-access.ts');
const { findCodeFolders } = await import('#lib/server/code-folders.ts');

const documents = join(home, 'Documents');
const desktop = join(home, 'Desktop');
const downloads = join(home, 'Downloads');
const code = join(home, 'code');

type Answer = 'allowed' | 'denied' | 'missing';

/** macOS as a test plays it: each folder's answer, after `ms`, or never. Counts every question. */
function macOS(answers: Record<string, Answer | 'never'>, ms = 0) {
  const asked: string[] = [];
  useFolderReader((path) => {
    asked.push(path);
    const a = answers[path] ?? 'allowed';
    return a === 'never' ? new Promise(() => {}) : new Promise((r) => setTimeout(() => r(a), ms));
  });
  return asked;
}

/** Runs `fn` as the Mac app outside a test, then puts the variables back. */
async function asTheApp<T>(fn: () => Promise<T>): Promise<T> {
  const was = { ctx: process.env.NODE_TEST_CONTEXT, app: process.env.UULI_APP };
  delete process.env.NODE_TEST_CONTEXT;
  process.env.UULI_APP = '1';
  try {
    return await fn();
  } finally {
    if (was.ctx === undefined) delete process.env.NODE_TEST_CONTEXT;
    else process.env.NODE_TEST_CONTEXT = was.ctx;
    if (was.app === undefined) delete process.env.UULI_APP;
    else process.env.UULI_APP = was.app;
  }
}

async function fresh() {
  await (await memory()).setSetting('folder-access', {});
}

const onMac =
  process.platform === 'darwin' ? false : 'macOS asks about these folders; elsewhere nothing does';

test('in a test, and off the Mac, every folder reads as allowed and nothing is asked', async () => {
  const asked = macOS({});
  assert.deepEqual(await readableNow([documents, code]), [documents, code]);
  assert.equal(await askFolder('documents'), 'allowed');
  assert.deepEqual(asked, []);
});

test(
  'a folder never asked is not read on its own, and nothing is asked',
  { skip: onMac },
  async () => {
    await memory();
    await fresh();
    const asked = macOS({});
    await asTheApp(async () => {
      const now = await folderAccess();
      assert.deepEqual(now, { desktop: 'unknown', documents: 'unknown', downloads: 'unknown' });
      assert.deepEqual(await readableNow([documents, join(desktop, 'notes'), code]), [code]);
    });
    assert.deepEqual(asked, [], 'a read on its own asks nothing');
  }
);

test(
  'Allow asks macOS once, says asking while the question is up, and keeps the answer',
  { skip: onMac },
  async () => {
    await memory();
    await fresh();
    const asked = macOS({ [documents]: 'allowed', [desktop]: 'denied' }, 50);
    await asTheApp(async () => {
      assert.equal(await askFolder('documents', 5), 'asking');
      assert.equal((await folderAccess()).documents, 'asking');
      assert.equal(await askFolder('documents', 5), 'asking', 'a second press joins the question');
      assert.equal(await askFolder('documents', 500), 'allowed');
      assert.equal(await askFolder('desktop', 500), 'denied');
      const now = await folderAccess();
      assert.equal(now.documents, 'allowed');
      assert.equal(now.desktop, 'denied');
      assert.deepEqual(await readableNow([documents, desktop]), [documents]);
    });
    assert.deepEqual(asked, [documents, desktop], 'one question per folder');
  }
);

test(
  'Skip leaves the folders not yet answered out, and a run never asks about them',
  { skip: onMac },
  async () => {
    await memory();
    await fresh();
    await (await memory()).setSetting('folder-access', { documents: 'allowed' });
    const asked = macOS({});
    await asTheApp(async () => {
      await skipFolders();
      const now = await folderAccess();
      assert.deepEqual(now, { desktop: 'skipped', documents: 'allowed', downloads: 'skipped' });
      assert.deepEqual(await foldersForRun([documents, desktop, downloads, code]), [
        documents,
        code
      ]);
    });
    assert.deepEqual(asked, [], 'skipped folders are never asked');
  }
);

test(
  'a run asks about a folder never asked, and goes on without it when no one answers',
  { skip: onMac },
  async () => {
    await memory();
    await fresh();
    const asked = macOS({ [documents]: 'allowed', [downloads]: 'never' });
    await asTheApp(async () => {
      const folders = await foldersForRun([documents, downloads, code], 100);
      assert.deepEqual(folders, [documents, code]);
      assert.equal((await folderAccess()).downloads, 'asking', 'its question is still up');
    });
    assert.deepEqual(asked.sort(), [documents, downloads].sort());
  }
);

test('Full Disk Access covers every folder, and nothing is asked', { skip: onMac }, async () => {
  await memory();
  await fresh();
  const screenTime = join(home, 'Library/Application Support/Knowledge/knowledgeC.db');
  mkdirSync(join(screenTime, '..'), { recursive: true });
  writeFileSync(screenTime, '');
  const asked = macOS({});
  try {
    await asTheApp(async () => {
      assert.deepEqual(await folderAccess(), {
        desktop: 'allowed',
        documents: 'allowed',
        downloads: 'allowed'
      });
      assert.deepEqual(await foldersForRun([documents, desktop]), [documents, desktop]);
    });
  } finally {
    writeFileSync(screenTime, '');
    (await import('node:fs')).rmSync(screenTime);
  }
  assert.deepEqual(asked, []);
});

test(
  'the code-folder search never opens a folder macOS has not allowed',
  { skip: onMac },
  async () => {
    await memory();
    await fresh();
    await (await memory()).setSetting('folder-access', { documents: 'allowed', desktop: 'denied' });
    macOS({});
    const closed = await asTheApp(async () => {
      let seen: string[] = [];
      await findCodeFolders(async (c) => {
        seen = c;
        return [];
      });
      return seen;
    });
    assert.deepEqual(closed.sort(), [desktop, downloads].sort());
  }
);
