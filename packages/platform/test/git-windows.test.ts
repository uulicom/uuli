import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  symlinkSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localGit } from '../src/actions/git-windows-local.ts';
import type { GitMode } from '../src/actions/git-windows.ts';
import { removeReviewed } from './git-windows-review.ts';

function fixture(t: TestContext, empty = false) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'uuli-git-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'A project');
  const common = join(source, '.git');
  const name = 'test-abcde0123456';
  const branch = 'uuli/' + name;
  const folder = join(root, 'Uuli Worktrees', name);
  const tree = { source, common, branch, folder };
  mkdirSync(source);
  mkdirSync(join(root, 'Uuli Worktrees'));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_GLOBAL: join(root, 'none'),
        GIT_CONFIG_NOSYSTEM: '1'
      }
    }).trim();
  git(source, 'init', '--quiet', '-b', 'main');
  if (!empty) {
    mkdirSync(join(source, 'src'));
    writeFileSync(join(source, 'src', 'hello.txt'), 'Hi\n');
    writeFileSync(join(source, '.gitignore'), 'ignored\n');
    git(source, 'add', '.');
  }
  git(source, 'commit', '--quiet', '--allow-empty', '-m', 'Initial');
  const sha = git(source, 'rev-parse', 'HEAD');
  const run = (cwd: string, args: string[], mode: GitMode = 'inspect', scratch?: string) =>
    localGit(tree, cwd, args, mode, scratch);
  const create = () =>
    run(
      source,
      ['worktree', 'add', '--quiet', '--no-track', '-b', branch, '--', folder, sha],
      'create'
    );
  return { root, source, common, branch, folder, tree, git, sha, run, create };
}

test('named Windows worktree branches use the reviewed feat namespace only', async (t) => {
  const { source, folder, tree, run, git, sha } = fixture(t);
  const create = (name: string) => {
    tree.branch = name;
    return run(
      source,
      ['worktree', 'add', '--quiet', '--no-track', '-b', name, '--', folder, sha],
      'create'
    );
  };
  for (const name of ['main', 'feat/../main', 'feat/.hidden', 'feat/other/nested', 'feat/UPPER'])
    await assert.rejects(create(name));
  assert.equal(await create('feat/snooze'), '');
  assert.equal(git(folder, 'branch', '--show-current'), 'feat/snooze');
  assert.equal(git(source, 'rev-parse', 'feat/snooze'), sha);
  assert.equal(git(source, 'branch', '--show-current'), 'main');
});

for (const empty of [true, false])
  test(
    'linked Windows checkout works with native Git ' +
      (empty ? 'from an empty commit' : 'from a packed repo'),
    async (t) => {
      const { source, common, branch, folder, tree, git, sha, run, create, root } = fixture(
        t,
        empty
      );
      if (!empty) git(source, 'gc', '--quiet');
      const trap = join(root, 'ran-hook');
      git(source, 'config', 'core.hooksPath', join(root, 'hooks'));
      mkdirSync(join(root, 'hooks'));
      writeFileSync(join(root, 'hooks', 'post-checkout'), '#!/bin/sh\ntouch "' + trap + '"\n', {
        mode: 0o755
      });
      const index = readFileSync(join(common, 'index'));
      assert.equal(
        await run(source, ['rev-parse', '--verify', '-q', 'refs/heads/main^{commit}'], 'create'),
        sha
      );
      assert.equal(await create(), '');
      assert.equal(existsSync(trap), false);
      assert.equal(git(folder, 'branch', '--show-current'), branch);
      assert.equal(git(folder, 'rev-parse', 'HEAD'), sha);
      assert.equal(git(folder, 'status', '--porcelain=v1'), '');
      assert.equal(
        await run(folder, ['status', '--porcelain=v1', '--untracked-files=all'], 'create'),
        ''
      );
      assert.deepEqual(readFileSync(join(common, 'index')), index);
      await assert.rejects(create());
      writeFileSync(join(folder, 'new.txt'), 'new');
      assert.equal(await run(folder, ['status', '--porcelain=v1', '-z']), '?? new.txt\0');
      if (!empty) {
        assert.equal(await run(folder, ['check-ignore', '--', 'ignored', 'new.txt']), 'ignored\n');
        writeFileSync(join(folder, 'ignored'), 'ignored');
        assert.match(
          (await run(folder, ['status', '--porcelain=v1', '--ignored=matching', '-z']))!,
          /!! ignored/
        );
      }
      await assert.rejects(run(source, ['worktree', 'remove', '--', folder], 'remove'));
      // Nothing with edits goes without the review that showed them.
      await assert.rejects(run(source, ['worktree', 'remove', '--force', '--', folder], 'remove'));
      assert.equal(await removeReviewed(tree), '');
      assert.equal(existsSync(folder), false);
      assert.equal(git(source, 'rev-parse', branch), sha);
      assert.equal(git(source, 'worktree', 'list', '--porcelain').includes(branch), false);
    }
  );

test('isolated Windows snapshots expose diffs and never change the live index', async (t) => {
  const { common, folder, git, run, create, branch } = fixture(t, true);
  await create();
  const index = join(common, 'worktrees', branch.slice(5), 'index');
  const original = readFileSync(index);
  async function snapshot() {
    const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'uuli-tree-')));
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    writeFileSync(join(scratch, 'index'), original);
    const snap = (...args: string[]) =>
      run(
        folder,
        [
          '--git-dir=.git',
          '--work-tree=.',
          '--literal-pathspecs',
          '--no-replace-objects',
          '-c',
          'core.splitIndex=false',
          ...args
        ],
        'snapshot',
        scratch
      );
    assert.equal(await snap('config', '--name-only', '--list', '-z'), '');
    const paths = await snap(
      'ls-files',
      '--modified',
      '--deleted',
      '--others',
      '--exclude-standard',
      '--deduplicate',
      '-z'
    );
    if (paths) {
      writeFileSync(join(scratch, 'paths'), paths);
      assert.equal(
        await snap(
          'add',
          '-A',
          '--pathspec-from-file=' + join(scratch, 'paths'),
          '--pathspec-file-nul'
        ),
        ''
      );
    }
    return (await snap('write-tree'))!.trim();
  }
  const before = await snapshot();
  writeFileSync(join(folder, 'labels.txt'), 'Sample\n');
  const after = await snapshot();
  assert.equal(git(folder, 'show', after + ':labels.txt'), 'Sample');
  assert.equal(
    await run(folder, ['diff', '--name-only', '-z', before, after, '--']),
    'labels.txt\0'
  );
  assert.match(
    (await run(folder, ['diff', '--stat', '--patch', before, after, '--', 'labels.txt']))!,
    /\+Sample/
  );
  assert.deepEqual(readFileSync(index), original);
});

test('Windows worktree reads and reviews changes without invoking a configured Git tool', async (t) => {
  const { git, source, folder, run, create, sha, branch } = fixture(t);
  await create();
  assert.match(
    (await run(source, ['worktree', 'list', '--porcelain', '-z']))!,
    new RegExp('branch refs/heads/' + branch)
  );
  assert.match((await run(source, ['for-each-ref']))!, /refs\/heads\/main /);
  assert.match((await run(folder, ['ls-tree', sha, '--', 'src/hello.txt']))!, /^100644 blob /);
  const file = join(folder, 'src', 'hello.txt');
  writeFileSync(file, 'Revised\n');
  assert.equal(await run(folder, ['diff', '--numstat', '-z', sha, '--']), '1\t1\tsrc/hello.txt\0');
  assert.match((await run(folder, ['diff', sha, '--', 'src/hello.txt']))!, /\+Revised/);
  git(folder, 'add', '.');
  await assert.rejects(run(source, ['worktree', 'remove', '--force', '--', folder], 'remove'));
  git(folder, 'commit', '-qm', 'Update');
  const head = git(folder, 'rev-parse', 'HEAD');
  assert.equal(await run(folder, ['merge-base', '--is-ancestor', sha, head]), '');
  assert.equal(
    await run(folder, [
      'log',
      '--no-show-signature',
      '--format=%H%x09%s',
      '-100',
      sha + '..HEAD',
      '--'
    ]),
    head + '\tUpdate\n'
  );
  assert.equal(await run(folder, ['rev-parse', '--verify', 'HEAD'], 'create'), head);
});

test('Windows rejects redirected metadata, poisoned paths and unrelated cleanup', async (t) => {
  const { source, root, common, folder, run, create, tree } = fixture(t);
  const redirect = join(root, 'outside');
  mkdirSync(redirect);
  symlinkSync(
    redirect,
    join(common, 'worktrees'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  await assert.rejects(create());
  assert.equal(existsSync(folder), false);
  assert.equal(existsSync(join(redirect, 'test-abcde0123456')), false);
  await assert.rejects(run(source, ['worktree', 'remove', '--force', '--', source], 'remove'));
  await assert.rejects(run(source, ['status', '--porcelain=v1'], 'remove'));
  await assert.rejects(
    localGit({ ...tree, branch: 'main' }, source, ['worktree', 'remove', '--', folder], 'remove')
  );
  assert.equal(await run(source, ['fetch', 'origin']), null);
  const { safeName } = await import('../src/actions/git-windows-files.ts');
  for (const path of [
    '../outside',
    'src/../file',
    '/absolute',
    'd:/script',
    '\\\\server\\share',
    'ok/.Git/config',
    'git~1/HEAD',
    'nUL.txt',
    'log:evil',
    'folder./file',
    'COM¹',
    'file.',
    'end '
  ])
    assert.throws(() => safeName(path), path);
});

test('Windows cannot discard staged or locked work, a modified link, or files already sent to Trash', async (t) => {
  const { source, common, folder, tree, root, run, create } = fixture(t);
  await create();
  const reg = join(common, 'worktrees', 'test-abcde0123456');
  const lock = join(reg, 'locked');
  const remove = () => removeReviewed(tree);
  writeFileSync(lock, 'keep');
  await assert.rejects(remove());
  rmSync(lock);
  const link = join(reg, 'gitdir');
  const original = readFileSync(link);
  writeFileSync(link, 'C:/wrong/.git');
  await assert.rejects(remove());
  writeFileSync(link, original);
  const unregister = () => run(source, ['worktree', 'remove', '--', folder], 'unregister');
  await assert.rejects(unregister());
  const trash = join(root, 'trash');
  const { renameSync } = await import('node:fs');
  renameSync(folder, trash);
  assert.equal(await unregister(), '');
  assert.equal(existsSync(reg), false);
  assert.equal(readFileSync(join(trash, 'src', 'hello.txt'), 'utf8'), 'Hi\n');
});

test('Windows refuses sparse and split indexes even for otherwise clean checkouts', async (t) => {
  const { source, folder, create, run, git } = fixture(t);
  await create();
  const status = () => run(folder, ['status', '--porcelain=v1']);
  git(folder, 'update-index', '--skip-worktree', 'src/hello.txt');
  await assert.rejects(status());
  await assert.rejects(run(source, ['worktree', 'remove', '--force', '--', folder], 'remove'));
  git(folder, 'update-index', '--no-skip-worktree', 'src/hello.txt');
  assert.equal(await status(), '');
  git(folder, 'update-index', '--split-index');
  await assert.rejects(status());
});

test('a sparse source never expands into a new checkout', async (t) => {
  const { source, folder, common, create, git } = fixture(t);
  git(source, 'update-index', '--skip-worktree', 'src/hello.txt');
  await assert.rejects(create());
  assert.equal(existsSync(folder), false);
  assert.equal(existsSync(join(common, 'worktrees')), false);
});

test(
  'NTFS excludes new checkout contents from indexing without touching source files',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const { source, folder, create } = fixture(t);
    const notContentIndexed = (path: string) => {
      const output = execFileSync(join(process.env.SystemRoot!, 'System32', 'attrib.exe'), [path], {
        encoding: 'utf8',
        windowsHide: true
      });
      assert.ok(output.toLowerCase().includes(path.toLowerCase()));
      return output.slice(0, output.toLowerCase().indexOf(path.toLowerCase())).includes('I');
    };
    const original = join(source, 'src', 'hello.txt');
    const before = notContentIndexed(original);
    assert.equal(await create(), '');
    assert.equal(notContentIndexed(folder), true);
    assert.equal(notContentIndexed(join(folder, 'src', 'hello.txt')), true);
    assert.equal(notContentIndexed(original), before);
  }
);

test('team snapshots and integration update only the registered Windows branches', async (t) => {
  const { tree, source, folder, sha, git, root, run } = fixture(t);
  const create = async (branch: string, path: string) => {
    tree.branch = 'uuli/team/' + branch;
    tree.folder = path;
    await run(
      source,
      ['worktree', 'add', '--quiet', '--no-track', '-b', tree.branch, '--', path, sha],
      'create'
    );
  };
  await create('builder', folder);
  writeFileSync(join(folder, 'new.txt'), 'local');
  await assert.rejects(run(folder, ['snapshot', '../x'], 'worker'));
  await assert.rejects(run(source, ['snapshot', 'new.txt'], 'worker'));
  assert.equal(await run(folder, ['snapshot', 'new.txt'], 'worker'), '');
  const tip = git(folder, 'rev-parse', 'HEAD');
  assert.equal(git(folder, 'status', '--porcelain'), '');
  assert.equal(
    await run(folder, ['diff', '--numstat', '-z', sha, 'HEAD', '--']),
    '1\t0\tnew.txt\0'
  );
  await assert.rejects(run(folder, ['merge', sha], 'worker'));
  const integrated = join(root, 'Uuli Worktrees', 'combined-0123456789ab');
  await create('integrated', integrated);
  assert.equal(await run(integrated, ['merge', tip], 'worker'), '');
  assert.equal(git(integrated, 'rev-parse', 'HEAD^2'), tip);
  assert.equal(readFileSync(join(integrated, 'new.txt'), 'utf8'), 'local');
  assert.equal(git(integrated, 'status', '--porcelain'), '');
  assert.equal(git(source, 'rev-parse', 'HEAD'), sha);
  assert.equal(git(source, 'status', '--porcelain'), '');
});
