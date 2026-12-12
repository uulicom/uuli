// Which files are online only. The attribute bits come from a stand-in reader,
// since no test can make a real OneDrive placeholder; Windows' own call is run
// on ordinary temp files, which must never count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudOnly, os } from '../src/index.ts';

/** Answers fixed attribute bits by path, as GetFileAttributesW would. */
const reader = (bits: Record<string, number>) => async (paths: string[]) =>
  paths.map((p) => bits[p]);

test('a file Windows marks online only, offline or recall on open counts as cloud only', async () => {
  const attributes = reader({
    'C:\\OneDrive\\plan.pdf': 0x400000 | 0x20, // recall on data access, archive
    'C:\\Archive\\old.docx': 0x1000, // offline
    'C:\\Cloud\\notes.txt': 0x40000, // recall on open
    'C:\\Users\\ana\\here.txt': 0x20, // archive only: on this PC
    'C:\\OneDrive\\pinned.md': 0x80000 | 0x20, // pinned, contents here
    'C:\\gone.txt': 0xffffffff // could not be read
  });
  const found = await cloudOnly(
    [
      'C:\\OneDrive\\plan.pdf',
      'C:\\Archive\\old.docx',
      'C:\\Cloud\\notes.txt',
      'C:\\Users\\ana\\here.txt',
      'C:\\OneDrive\\pinned.md',
      'C:\\gone.txt'
    ],
    { os: 'win32', attributes }
  );
  assert.deepEqual(
    [...found].sort(),
    ['C:\\Archive\\old.docx', 'C:\\Cloud\\notes.txt', 'C:\\OneDrive\\plan.pdf'].sort()
  );
});

test('when the attributes cannot be read at all, every file counts as cloud only and the answer says the check failed', async () => {
  const paths = ['C:\\OneDrive\\plan.pdf', 'C:\\Users\\ana\\here.txt'];
  const attributes = async (): Promise<number[]> => {
    throw new Error('koffi did not load');
  };
  const found = await cloudOnly(paths, { os: 'win32', attributes });
  assert.deepEqual([...found], paths);
  assert.equal(found.failed, true);
});

test('a check that ran does not say it failed', async () => {
  const found = await cloudOnly(['C:\a.txt'], { os: 'win32', attributes: async () => [0x80] });
  assert.equal(found.failed, undefined);
});

test('off Windows nothing counts as cloud only and no attribute is read', async () => {
  let asked = 0;
  const attributes = async (paths: string[]) => {
    asked++;
    return paths.map(() => 0x400000);
  };
  for (const system of ['darwin', 'linux'] as const)
    assert.equal((await cloudOnly(['/Users/ana/plan.pdf'], { os: system, attributes })).size, 0);
  assert.equal(asked, 0);
});

test(
  'an ordinary file on this PC is not cloud only, read through Windows itself',
  { skip: os === 'win32' ? false : 'Windows only' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-cloud-'));
    try {
      const paths = Array.from({ length: 200 }, (_, i) => join(dir, `note ${i}.txt`));
      for (const p of paths) writeFileSync(p, 'kept on this PC');
      const missing = join(dir, 'not there.txt');
      assert.equal((await cloudOnly([...paths, missing])).size, 0);
      // Measured, not assumed: the readers call this once per batch of files.
      const t0 = performance.now();
      await cloudOnly(paths);
      const perFile = (performance.now() - t0) / paths.length;
      console.log(`cloudOnly: ${perFile.toFixed(4)} ms a file over ${paths.length} files`);
      assert.ok(perFile < 1, `${perFile} ms a file`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);
