import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { filesInUse, lockedFiles, restore, trashFiles } from '../src/actions/files-linux.ts';

const native = { skip: process.platform !== 'linux' && 'Linux rename and open files' };

test(
  'same-name Trash moves keep both files, exact paths and separate Undo records',
  native,
  async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-trash-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const root = join(dir, 'Trash');
    const paths = ['a', 'b'].map((sub) => {
      mkdirSync(join(dir, sub));
      const p = join(dir, sub, 'Pears #50% 🍐\nJune.md');
      writeFileSync(p, sub);
      return p;
    });
    const [one, two] = await trashFiles(paths, root);
    assert.ok(one && two);
    assert.notEqual(one, two);
    assert.ok(!paths.some((p) => existsSync(p)));
    assert.equal(readFileSync(one, 'utf8'), 'a');
    assert.equal(readFileSync(two, 'utf8'), 'b');
    const info = join(root, 'info', basename(one) + '.trashinfo');
    const text = readFileSync(info, 'utf8');
    assert.match(
      text,
      /^\[Trash Info\]\nPath=\/.*Pears%20%2350%25%20%F0%9F%8D%90%0AJune.md\nDeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n$/
    );
    await assert.rejects(restore(one, paths[1], root));
    writeFileSync(paths[0], 'new');
    await assert.rejects(restore(one, paths[0], root));
    assert.equal(readFileSync(paths[0], 'utf8'), 'new');
    assert.equal(readFileSync(one, 'utf8'), 'a');
    assert.ok(existsSync(info));
    rmSync(paths[0]);
    await restore(one, paths[0], root);
    await restore(two, paths[1], root);
    assert.equal(readFileSync(paths[0], 'utf8'), 'a');
    assert.equal(readFileSync(paths[1], 'utf8'), 'b');
    assert.ok(!existsSync(info));
  }
);

test(
  'Trash refuses aliases, other existing contents, missing items and unsafe directories',
  native,
  async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-unsafe-trash-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const root = join(dir, 'Trash');
    const file = join(dir, 'Draft.txt'),
      link = join(dir, 'Alias');
    writeFileSync(file, 'keep');
    symlinkSync(file, link);
    assert.deepEqual(await trashFiles([link, join(dir, 'missing'), dir], root), [null, null, null]);
    const other = join(root, 'files', 'Draft.txt');
    writeFileSync(other, 'older');
    assert.deepEqual(await trashFiles([file], root), [null]);
    assert.equal(readFileSync(other, 'utf8'), 'older');
    assert.ok(!existsSync(join(root, 'info', 'Draft.txt.trashinfo')));
    chmodSync(join(root, 'info'), 0o777);
    assert.deepEqual(await trashFiles([file], root), [null]);
    const alias = join(dir, 'Trash link');
    symlinkSync(root, alias);
    assert.deepEqual(await trashFiles([file], alias), [null]);
    assert.equal(readFileSync(file, 'utf8'), 'keep');
  }
);

test('lsof checks real inodes and missing checks fail closed', native, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = join(dir, 'Notes 🍐.md'),
    b = join(dir, 'two.md');
  writeFileSync(a, 'one');
  writeFileSync(b, 'two');
  chmodSync(b, 0o444);
  const fd = openSync(a, 'r');
  try {
    assert.deepEqual(await filesInUse([a, b]), new Set([a]));
    assert.deepEqual(lockedFiles([a, b]), new Set([b]));
  } finally {
    closeSync(fd);
  }
  assert.deepEqual(await filesInUse([a, b]), new Set());
  assert.deepEqual(
    await filesInUse([a, b], async () => ({
      ok: false,
      code: null,
      stdout: '',
      stderr: '',
      timedOut: true
    })),
    new Set([a, b])
  );
});
