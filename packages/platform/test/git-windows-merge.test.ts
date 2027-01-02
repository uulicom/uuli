import assert from 'node:assert/strict';
import { mock, test, type TestContext } from 'node:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localGit } from '../src/actions/git-windows-local.ts';
import { checkpointGit } from '../src/actions/checkpoint-git.ts';
import { mergeText } from '../src/actions/git-windows-merge.ts';
import type { Expected, GitMode, WindowsTree } from '../src/actions/git-windows.ts';
import { removeReviewed, reviewed } from './git-windows-review.ts';

type Files = Record<string, string | Buffer | null>;
async function team(t: TestContext, base: Files) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'uuli-merge-')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(root, 'Field notes');
  mkdirSync(source);
  mkdirSync(join(root, 'Uuli Worktrees'));
  const raw = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'core.autocrlf=false']
        .concat(['-c', 'core.safecrlf=false'])
        .concat(args),
      {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 32 * 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          GIT_CONFIG_GLOBAL: join(root, 'none'),
          GIT_CONFIG_NOSYSTEM: '1'
        }
      }
    );
  const git = (cwd: string, ...args: string[]) => raw(cwd, ...args).trim();
  const write = (folder: string, files: Files) => {
    for (const [name, data] of Object.entries(files)) {
      const path = join(folder, name);
      if (data === null) rmSync(path);
      else {
        if (existsSync(path) && statSync(path).isDirectory()) rmSync(path, { recursive: true });
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, data);
      }
    }
  };
  git(source, 'init', '--quiet', '-b', 'main');
  write(source, base);
  git(source, 'add', '.');
  git(source, 'commit', '--quiet', '--allow-empty', '-m', 'Initial');
  const sha = git(source, 'rev-parse', 'HEAD');
  let serial = 0;
  const checkout = async (branch: string) => {
    const name = branch + '-' + String(++serial).padStart(12, '0');
    const tree: WindowsTree = {
      source,
      common: join(source, '.git'),
      branch: 'uuli/team/' + branch,
      folder: join(root, 'Uuli Worktrees', name)
    };
    await localGit(
      tree,
      source,
      ['worktree', 'add', '--quiet', '--no-track', '-b', tree.branch, '--', tree.folder, sha],
      'create'
    );
    const run = (
      words: string[],
      mode: GitMode = 'worker',
      cwd = tree.folder,
      expected?: Expected
    ) => localGit(tree, cwd, words, mode, undefined, undefined, undefined, expected);
    const save = async (files: Files) => {
      write(tree.folder, files);
      assert.equal(await run(['snapshot', ...Object.keys(files)]), '');
      return git(tree.folder, 'rev-parse', 'HEAD');
    };
    const conflicts = async () =>
      ((await run(['diff', '--name-only', '--diff-filter=U', '-z', '--'], 'inspect')) ?? '')
        .split('\0')
        .filter(Boolean);
    const reg = join(source, '.git', 'worktrees', name);
    return { tree, folder: tree.folder, reg, run, save, conflicts };
  };
  return { root, source, git, raw, sha, checkout, write };
}
const status = (raw: string) => raw.split('\n').filter(Boolean).sort();

test('line merges match Git for random edits and keep exact bytes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'uuli-lines-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const edit = (lines: string[], eol: string) => {
    const next = [...lines];
    for (let i = random(4); i > 0; i--)
      next.splice(
        random(next.length + 1),
        random(3),
        ...Array(random(3)).fill('new ' + random(4) + eol)
      );
    return next;
  };
  let clean = 0;
  for (let i = 0; i < 250; i++) {
    const eol = i % 3 ? '\n' : '\r\n';
    const base = Array.from({ length: 4 + random(14) }, (_, n) => 'line ' + n + eol);
    const sides = [edit(base, eol), base, edit(base, eol)].map((lines, n) => {
      const text = lines.join('');
      return Buffer.from(i % 5 === n ? text.trimEnd() : text);
    });
    const names = ['ours', 'base', 'theirs'].map((name, n) => {
      writeFileSync(join(root, name), sides[n]);
      return join(root, name);
    });
    const native = spawnSync('git', ['merge-file', '-p', ...names], { windowsHide: true });
    const ours = mergeText(sides[1], sides[0], sides[2], 'tip')!;
    // Uuli may ask where Git would guess. It must never guess where Git asks.
    if (ours.clean) {
      clean++;
      assert.equal(native.status, 0, 'Git found a conflict in case ' + i);
      assert.deepEqual(ours.data, native.stdout);
    }
  }
  assert.ok(clean > 60);
  const bytes = Buffer.from([0x93, 0x0d, 0x0a, 0xff, 0x0a]);
  assert.deepEqual(mergeText(bytes, bytes, bytes, 'tip')!.data, bytes);
  assert.equal(mergeText(bytes, Buffer.from([0]), bytes, 'tip'), undefined);
});

test('a merge combines separate edits, keeps line endings and executable bits, and records both parents', async (t) => {
  const crlf = Array.from({ length: 12 }, (_, i) => 'row ' + i + '\r\n');
  const { git, checkout, source } = await team(t, {
    'src/notes.txt': crlf.join(''),
    'run.sh': '#!/bin/sh\necho one\n',
    'old/only.txt': 'move me\n',
    'README.md': 'Notes\n'
  });
  git(source, 'update-index', '--chmod=+x', 'run.sh');
  git(source, 'commit', '-qm', 'Executable');
  const head = git(source, 'rev-parse', 'HEAD');
  const builder = await checkout('builder');
  const other = await checkout('other');
  const combined = await checkout('integrated');
  // Start the three copies from the executable version.
  for (const copy of [builder, other, combined]) git(copy.folder, 'reset', '--hard', '-q', head);
  const a = await builder.save({
    'src/notes.txt': ['first\r\n', ...crlf.slice(1)].join(''),
    'run.sh': '#!/bin/sh\necho two\n'
  });
  assert.match(git(builder.folder, 'ls-tree', 'HEAD', 'run.sh'), /^100755 /);
  const b = await other.save({
    'src/notes.txt': [...crlf.slice(0, 11), 'last\r\n'].join(''),
    'old/only.txt': null,
    old: 'now a file\n',
    'README.md': null,
    'Readme.md': 'Notes\n'
  });
  assert.equal(await combined.run(['merge', a]), '');
  const first = git(combined.folder, 'rev-parse', 'HEAD');
  assert.equal(await combined.run(['merge', b]), '');
  assert.equal(git(combined.folder, 'show', '-s', '--format=%P'), first + ' ' + b);
  assert.equal(
    readFileSync(join(combined.folder, 'src/notes.txt'), 'utf8'),
    ['first\r\n', ...crlf.slice(1, 11), 'last\r\n'].join('')
  );
  assert.match(git(combined.folder, 'ls-tree', 'HEAD', 'run.sh'), /^100755 /);
  assert.equal(readFileSync(join(combined.folder, 'old'), 'utf8'), 'now a file\n');
  assert.ok(readdirSync(combined.folder).includes('Readme.md'));
  if (process.platform !== 'win32') {
    assert.ok(statSync(join(combined.folder, 'run.sh')).mode & 0o100);
    assert.equal(git(combined.folder, 'status', '--porcelain'), '');
  }
  assert.equal(await combined.run(['merge', a]), '', 'merging the same work again changes nothing');
  assert.equal(git(combined.folder, 'fsck', '--no-dangling'), '');
});

test('conflicts use Git’s own paused state until each file is resolved', async (t) => {
  const { git, raw, checkout } = await team(t, {
    'both.txt': 'one\ntwo\nthree\n',
    'gone.txt': 'base\n',
    'kept.txt': 'base\n',
    'icon.bin': Buffer.from([0, 1, 2]),
    'clean.txt': 'base\n'
  });
  const mine = await checkout('mine');
  const worker = await checkout('worker');
  const combined = await checkout('integrated');
  const a = await mine.save({
    'both.txt': 'one\nMINE\nthree\n',
    'gone.txt': null,
    'kept.txt': 'mine\n',
    'icon.bin': Buffer.from([0, 9]),
    'new.txt': 'mine\n'
  });
  const b = await worker.save({
    'both.txt': 'one\nWORKER\nthree\n',
    'gone.txt': 'worker\n',
    'kept.txt': null,
    'icon.bin': Buffer.from([0, 7]),
    'new.txt': 'worker\n',
    'clean.txt': 'worker\n'
  });
  await combined.run(['merge', a]);
  const head = git(combined.folder, 'rev-parse', 'HEAD');
  const files = (await combined.run(['merge', b]))!.split('\0').filter(Boolean).sort();
  assert.deepEqual(files, ['both.txt', 'gone.txt', 'icon.bin', 'kept.txt', 'new.txt']);
  assert.deepEqual((await combined.conflicts()).sort(), files);
  assert.equal(git(combined.folder, 'rev-parse', 'HEAD'), head);
  assert.equal(git(combined.folder, 'rev-parse', 'MERGE_HEAD'), b);
  const native = status(raw(combined.folder, 'status', '--porcelain'));
  assert.deepEqual(native, [
    'AA new.txt',
    'DU gone.txt',
    'M  clean.txt',
    'UD kept.txt',
    'UU both.txt',
    'UU icon.bin'
  ]);
  assert.deepEqual(status((await combined.run(['status', '--porcelain=v1'], 'inspect'))!), native);
  assert.equal(
    readFileSync(join(combined.folder, 'both.txt'), 'utf8'),
    `one\n<<<<<<< HEAD\nMINE\n=======\nWORKER\n>>>>>>> ${b}\nthree\n`
  );
  assert.deepEqual(readFileSync(join(combined.folder, 'icon.bin')), Buffer.from([0, 9]));
  assert.equal(
    await combined.run(['ls-files', '--stage', '-z', '--', 'kept.txt'], 'inspect'),
    raw(combined.folder, 'ls-files', '--stage', '-z', '--', 'kept.txt')
  );
  // Another merge, a partial resolution and cleanup all wait for a decision.
  await assert.rejects(combined.run(['merge', a]), { kind: 'busy' });
  await assert.rejects(combined.run(['snapshot', 'both.txt']));
  await assert.rejects(
    combined.run(
      ['worktree', 'remove', '--force', '--', combined.folder],
      'remove',
      combined.tree.source
    )
  );
  assert.ok(existsSync(join(combined.folder, 'both.txt')));
  writeFileSync(join(combined.folder, 'both.txt'), 'one\nboth\nthree\n');
  rmSync(join(combined.folder, 'gone.txt'));
  assert.equal(await combined.run(['snapshot', ...files]), '');
  assert.equal(git(combined.folder, 'show', '-s', '--format=%P'), head + ' ' + b);
  assert.equal(git(combined.folder, 'status', '--porcelain'), '');
  assert.equal(git(combined.folder, 'show', 'HEAD:clean.txt'), 'worker');
  assert.equal(git(combined.folder, 'ls-tree', 'HEAD', 'gone.txt'), '');
  assert.equal(existsSync(join(combined.reg, 'MERGE_HEAD')), false);
});

test('every conflict is listed and resolved in a merge of more than 120 files', async (t) => {
  const names = Array.from(
    { length: 640 },
    (_, i) => 'notes/' + 'long-folder-name/'.repeat(2) + 'file-' + i + '.txt'
  );
  const all = (text: string, list = names) => Object.fromEntries(list.map((n) => [n, text]));
  const { git, checkout } = await team(t, all('base\n'));
  const mine = await checkout('mine');
  const worker = await checkout('worker');
  const combined = await checkout('integrated');
  await combined.run(['merge', await mine.save(all('mine\n', names.slice(0, 150)))]);
  const tip = await worker.save(all('worker\n'));
  const files = (await combined.run(['merge', tip]))!.split('\0').filter(Boolean);
  assert.equal(files.length, 150);
  assert.deepEqual(new Set(await combined.conflicts()), new Set(names.slice(0, 150)));
  assert.equal(readFileSync(join(combined.folder, names[639]), 'utf8'), 'worker\n');
  for (const file of files) writeFileSync(join(combined.folder, file), 'both\n');
  await assert.rejects(combined.run(['snapshot', ...files.slice(0, 120)]));
  assert.equal(await combined.run(['snapshot', ...files]), '');
  assert.equal(git(combined.folder, 'status', '--porcelain'), '');
  assert.equal(git(combined.folder, 'rev-parse', 'HEAD^2'), tip);
});

test('names that Windows cannot keep apart stop before any file changes', async (t) => {
  const { git, checkout } = await team(t, { 'base.txt': 'base\n' });
  const mine = await checkout('mine');
  const worker = await checkout('worker');
  const combined = await checkout('integrated');
  await combined.run(['merge', await mine.save({ 'Guide.md': 'mine\n', plan: 'file\n' })]);
  const tip = await worker.save({ 'guide.md': 'worker\n', 'plan/one.md': 'folder\n' });
  const head = git(combined.folder, 'rev-parse', 'HEAD');
  await assert.rejects(combined.run(['merge', tip]), (e: { kind: string; files: string[] }) => {
    assert.equal(e.kind, 'paths');
    assert.ok(e.files.length);
    return true;
  });
  assert.equal(git(combined.folder, 'rev-parse', 'HEAD'), head);
  assert.equal(git(combined.folder, 'status', '--porcelain'), '');
});

test('a branch packed by Git maintenance can still be saved and merged', async (t) => {
  const { git, source, checkout } = await team(t, { 'base.txt': 'base\n' });
  const worker = await checkout('worker');
  const combined = await checkout('integrated');
  git(source, 'pack-refs', '--all', '--prune');
  const tip = await worker.save({ 'new.txt': 'new\n' });
  git(source, 'pack-refs', '--all', '--prune');
  assert.equal(await combined.run(['merge', tip]), '');
  assert.equal(git(source, 'rev-parse', 'uuli/team/integrated^2'), tip);
});

const script = fileURLToPath(new URL('./git-windows-crash.ts', import.meta.url));
function interrupt(
  tree: WindowsTree,
  words: string[],
  at: number,
  failure = '',
  only?: string,
  mode: GitMode = 'worker'
) {
  const child = spawnSync(
    process.execPath,
    [
      '--no-warnings',
      '--experimental-test-module-mocks',
      script,
      JSON.stringify({ tree, words, only, mode }),
      String(at),
      failure
    ],
    { encoding: 'utf8', windowsHide: true }
  );
  const line = child.stdout.split('\n').find((text) => text.startsWith('{'));
  if (!failure && child.signal === null && !line) assert.fail(child.stderr);
  return line
    ? (JSON.parse(line) as { done?: boolean; kind?: string; files?: string[]; count: number })
    : undefined;
}
// Git links hold absolute paths, so rewind the same folders between attempts.
function rewinder(root: string) {
  const saved = root + '-saved';
  cpSync(root, saved, { recursive: true });
  return {
    rewind() {
      rmSync(root, { recursive: true, force: true });
      cpSync(saved, root, { recursive: true });
    },
    drop: () => rmSync(saved, { recursive: true, force: true })
  };
}
const listing = (folder: string): Record<string, string> =>
  Object.fromEntries(
    (readdirSync(folder, { recursive: true }) as string[])
      .filter((name) => name !== '.git' && statSync(join(folder, name)).isFile())
      .sort()
      .map((name) => [name, readFileSync(join(folder, name), 'latin1')])
  );

async function interruptible(t: TestContext, conflict: boolean) {
  const setup = await team(t, {
    'change.txt': 'base\n',
    'remove/me.txt': 'base\n',
    'case.md': 'same\n',
    'keep.txt': 'base\n'
  });
  const worker = await setup.checkout('worker');
  const combined = await setup.checkout('integrated');
  if (conflict) {
    const mine = await setup.checkout('mine');
    await combined.run(['merge', await mine.save({ 'change.txt': 'mine\n' })]);
  }
  const tip = await worker.save({
    'change.txt': 'worker\n',
    'remove/me.txt': null,
    'case.md': null,
    'Case.md': 'same\n',
    'add/new.txt': 'new\n'
  });
  return { ...setup, combined, tip, head: setup.git(combined.folder, 'rev-parse', 'HEAD') };
}

for (const conflict of [false, true])
  test(`a ${conflict ? 'conflicting' : 'clean'} merge stopped at any point can be undone or resumed`, async (t) => {
    const { root, git, combined, tip, head } = await interruptible(t, conflict);
    const original = listing(combined.folder);
    const saved = rewinder(root);
    t.after(saved.drop);
    await combined.run(['merge', tip]);
    const expected = listing(combined.folder);
    const finished = status(git(combined.folder, 'status', '--porcelain'));
    let stops = 0;
    let asked = 0;
    for (let at = 1; ; at++) {
      saved.rewind();
      const result = interrupt(combined.tree, ['merge', tip], at);
      if (result?.done) break;
      assert.equal(result, undefined, 'the process should have stopped');
      stops++;
      const stopped = listing(combined.folder);
      const before = (await combined.run(['recovery']))!;
      if (before) {
        asked++;
        assert.deepEqual(JSON.parse(before).edited, [], 'no false edits at ' + at);
        await assert.rejects(combined.run(['merge', tip]), { kind: 'interrupted' });
        assert.deepEqual(listing(combined.folder), stopped, 'waiting changes no files');
        assert.equal(await combined.run(['undo']), '');
        assert.deepEqual(listing(combined.folder), original, 'undo at ' + at);
        assert.equal(git(combined.folder, 'rev-parse', 'HEAD'), head);
        assert.equal(git(combined.folder, 'status', '--porcelain'), '');
        saved.rewind();
        interrupt(combined.tree, ['merge', tip], at);
        assert.equal(await combined.run(['resume']), '', 'resume at ' + at);
      } else if (
        git(combined.folder, 'rev-parse', 'HEAD') === head &&
        !(await combined.conflicts()).length
      )
        await combined.run(['merge', tip]);
      else await combined.run(['recovery']);
      await combined.run(['undo']);
      assert.deepEqual(listing(combined.folder), expected, 'finished at ' + at);
      assert.deepEqual(status(git(combined.folder, 'status', '--porcelain')), finished);
      assert.equal((await combined.conflicts()).length, conflict ? 1 : 0);
      if (!conflict)
        assert.equal(git(combined.folder, 'show', '-s', '--format=%P'), head + ' ' + tip);
      assert.ok(!readdirSync(combined.reg).some((name) => name.startsWith('uuli-update')));
      assert.ok(!readdirSync(combined.reg).some((name) => name.endsWith('.lock')));
    }
    assert.ok(stops > 20 && asked > 10, stops + ' stops, ' + asked + ' decisions');
  });

test('a file held open at any point puts the whole merge back', async (t) => {
  const { root, git, combined, tip, head } = await interruptible(t, false);
  const original = listing(combined.folder);
  const saved = rewinder(root);
  t.after(saved.drop);
  let refused = 0;
  for (const [code, kind] of [
    ['EBUSY', 'locked'],
    ['EACCES', 'denied']
  ])
    for (let at = 1; ; at++) {
      saved.rewind();
      const result = interrupt(combined.tree, ['merge', tip], at, code, 'rename')!;
      if (result.done && result.count < at) break;
      if (result.done) continue;
      refused++;
      assert.equal(result.kind, kind);
      assert.deepEqual(listing(combined.folder), original);
      assert.equal(git(combined.folder, 'rev-parse', 'HEAD'), head);
      assert.equal(git(combined.folder, 'status', '--porcelain'), '');
      assert.equal(await combined.run(['recovery']), '');
      assert.equal(await combined.run(['merge', tip]), '', 'a later try works');
    }
  assert.ok(refused >= 6);
});

test('edits made after an interruption block recovery and are never overwritten', async (t) => {
  const { root, git, combined, tip } = await interruptible(t, false);
  const saved = rewinder(root);
  t.after(saved.drop);
  const edits: Files[] = [
    { 'change.txt': 'my edit\n' },
    { 'keep.txt': 'my edit\n' },
    { 'add/new.txt': 'my edit\n' },
    { 'remove/me.txt': 'my edit\n' },
    { 'my notes.txt': 'my edit\n' }
  ];
  let blocked = 0;
  for (let at = 8; at < 40; at += 3)
    for (const edit of edits) {
      saved.rewind();
      if (interrupt(combined.tree, ['merge', tip], at)?.done) continue;
      if (!(await combined.run(['recovery']))) continue;
      const [name] = Object.keys(edit);
      mkdirSync(dirname(join(combined.folder, name)), { recursive: true });
      writeFileSync(join(combined.folder, name), 'my edit\n');
      const state = JSON.parse((await combined.run(['recovery']))!);
      assert.deepEqual(state.edited, [name]);
      assert.equal(state.branch, 'uuli/team/integrated');
      for (const action of ['resume', 'undo'])
        await assert.rejects(combined.run([action]), { kind: 'interrupted', files: [name] });
      await assert.rejects(
        combined.run(
          ['worktree', 'remove', '--force', '--', combined.folder],
          'remove',
          combined.tree.source
        ),
        { kind: 'interrupted' }
      );
      assert.equal(readFileSync(join(combined.folder, name), 'utf8'), 'my edit\n');
      // Saving the edit elsewhere unblocks recovery.
      renameSync(join(combined.folder, name), join(root, 'my copy'));
      if (!JSON.parse((await combined.run(['recovery'])) || '{"edited":[]}').edited.length) {
        await combined.run(['resume']);
        assert.equal(git(combined.folder, 'rev-parse', 'HEAD^2'), tip);
      }
      blocked++;
    }
  assert.ok(blocked > 20, String(blocked));
});

test('cleanup waits for Git locks and releases a stale lock from its own interrupted save', async (t) => {
  const { source, git, checkout, root } = await team(t, { 'base.txt': 'base\n' });
  const worker = await checkout('worker');
  const remove = async () => {
    await worker.run(['settle']);
    return removeReviewed(worker.tree);
  };
  writeFileSync(join(worker.folder, 'draft.txt'), 'only here\n');
  const branchLock = join(source, '.git', 'refs', 'heads', 'uuli', 'team', 'worker.lock');
  for (const lock of [branchLock, join(worker.reg, 'index.lock'), join(worker.reg, 'locked')]) {
    writeFileSync(lock, 'another Git process');
    await assert.rejects(remove(), { kind: 'busy' });
    if (!lock.endsWith('locked'))
      await assert.rejects(worker.run(['snapshot', 'draft.txt']), { kind: 'busy' });
    assert.equal(readFileSync(lock, 'utf8'), 'another Git process');
    assert.equal(readFileSync(join(worker.folder, 'draft.txt'), 'utf8'), 'only here\n');
    rmSync(lock);
  }
  const saved = rewinder(root);
  t.after(saved.drop);
  let stale = 0;
  for (let at = 1; ; at++) {
    saved.rewind();
    const done = interrupt(worker.tree, ['snapshot', 'draft.txt'], at)?.done;
    if (done) break;
    if (existsSync(branchLock)) stale++;
    assert.equal(await remove(), '');
    assert.equal(existsSync(worker.folder), false);
    assert.equal(existsSync(worker.reg), false);
    assert.equal(existsSync(branchLock), false);
    assert.match(git(source, 'rev-parse', 'uuli/team/worker'), /^[0-9a-f]{40}$/);
  }
  assert.ok(stale > 0);
});

test(
  'a folder without write access is named and nothing is lost',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async (t) => {
    const { git, checkout } = await team(t, { 'src/search.ts': 'base\n' });
    const worker = await checkout('worker');
    const combined = await checkout('integrated');
    const tip = await worker.save({ 'src/search.ts': 'worker\n' });
    const folder = join(combined.folder, 'src');
    chmodSync(folder, 0o555);
    try {
      await assert.rejects(combined.run(['merge', tip]), {
        kind: 'denied',
        files: ['src/search.ts']
      });
    } finally {
      chmodSync(folder, 0o755);
    }
    assert.equal(git(combined.folder, 'status', '--porcelain'), '');
    assert.equal(await combined.run(['merge', tip]), '');
  }
);

test(
  'Windows reports a file another app holds open',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const { git, checkout, source } = await team(t, { 'src/search.ts': 'base\n' });
    const worker = await checkout('worker');
    const combined = await checkout('integrated');
    const tip = await worker.save({ 'src/search.ts': 'worker\n' });
    const path = join(combined.folder, 'src', 'search.ts');
    const holder = spawn(
      join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$f=[IO.File]::Open($env:HELD,'Open','Read','Read');'held';[Console]::In.ReadLine();$f.Close()"
      ],
      { env: { ...process.env, HELD: path }, windowsHide: true }
    );
    t.after(() => holder.kill());
    await new Promise((resolve) => holder.stdout.once('data', resolve));
    await assert.rejects(combined.run(['merge', tip]), {
      kind: 'locked',
      files: ['src/search.ts']
    });
    await assert.rejects(
      combined.run(['worktree', 'remove', '--force', '--', combined.folder], 'remove', source),
      (e: { kind: string }) => ['locked', 'denied'].includes(e.kind)
    );
    assert.equal(readFileSync(path, 'utf8'), 'base\n');
    // Node shares reading, writing and deleting. The folder still may not move.
    const notes = join(combined.folder, 'notes.txt');
    writeFileSync(notes, 'reviewed\n');
    const own = openSync(notes, 'r+');
    await assert.rejects(removeReviewed(combined.tree), (e: { kind: string }) =>
      ['locked', 'denied'].includes(e.kind)
    );
    writeSync(own, 'my save!\n');
    closeSync(own);
    assert.equal(readFileSync(notes, 'utf8'), 'my save!\n');
    rmSync(notes);
    const closed = new Promise((resolve) => holder.once('exit', resolve));
    holder.stdin.write('\n');
    await closed;
    assert.equal(git(combined.folder, 'status', '--porcelain'), '');
    assert.equal(await combined.run(['merge', tip]), '');
  }
);

// Run something at the last moment before a file gets its new name.
function beforeRename(matches: (to: string) => boolean, act: () => void) {
  const real = promises.rename;
  let ran = false;
  const spy = mock.method(promises, 'rename', async (from: string, to: string) => {
    if (!ran && matches(to)) {
      ran = true;
      act();
    }
    return real(from, to);
  });
  syncBuiltinESMExports();
  return () => {
    spy.mock.restore();
    syncBuiltinESMExports();
    return ran;
  };
}

test('cleanup deletes only what was reviewed, even when a save lands as the folder moves', async (t) => {
  const { checkout } = await team(t, { 'a.txt': 'base\n', 'b.txt': 'base\n' });
  const worker = await checkout('worker');
  const at = (name: string) => join(worker.folder, name);
  writeFileSync(at('a.txt'), 'reviewed\n');
  const old = await reviewed(worker.tree);
  // The same status row, with newer contents, and a file nobody saw.
  writeFileSync(at('a.txt'), 'newer!!!\n');
  writeFileSync(at('after.txt'), 'new\n');
  await assert.rejects(removeReviewed(worker.tree, old), {
    kind: 'stale',
    files: ['a.txt', 'after.txt']
  });
  assert.equal(readFileSync(at('a.txt'), 'utf8'), 'newer!!!\n');
  for (const [name, text] of [
    ['a.txt', 'last save\n'],
    ['b.txt', 'last save\n'],
    ['later.txt', 'last save\n']
  ]) {
    const now = await reviewed(worker.tree);
    const done = beforeRename(
      (to) => to.endsWith('.uuli-removing'),
      () => writeFileSync(at(name), text)
    );
    await assert.rejects(removeReviewed(worker.tree, now), { kind: 'stale', files: [name] });
    assert.ok(done());
    assert.equal(readFileSync(at(name), 'utf8'), text);
    assert.equal(existsSync(worker.folder + '.uuli-removing'), false);
  }
  // Something already has the old name, so the files stay beside it and are named.
  const now = await reviewed(worker.tree);
  const undo = beforeRename(
    (to) => to === worker.folder,
    () => {
      mkdirSync(worker.folder);
      writeFileSync(at('other.txt'), 'another app\n');
    }
  );
  const save = beforeRename(
    (to) => to.endsWith('.uuli-removing'),
    () => writeFileSync(at('a.txt'), 'kept\n')
  );
  await assert.rejects(removeReviewed(worker.tree, now), (e: { kind: string; files: string[] }) => {
    assert.equal(e.kind, 'moved');
    assert.match(e.files[0], /\.uuli-removing$/);
    return true;
  });
  assert.ok(save());
  assert.ok(undo());
  assert.equal(readFileSync(join(worker.folder + '.uuli-removing', 'a.txt'), 'utf8'), 'kept\n');
  rmSync(worker.folder, { recursive: true });
  renameSync(worker.folder + '.uuli-removing', worker.folder);
  assert.equal(await removeReviewed(worker.tree), '');
  assert.equal(existsSync(worker.folder), false);
});

test('a lock with the same bytes as ours still belongs to the Git that made it', async (t) => {
  const { git, source, checkout } = await team(t, { 'a.txt': 'base\n' });
  const worker = await checkout('worker');
  const index = join(worker.reg, 'index');
  const ref = join(source, '.git', 'refs', 'heads', 'uuli', 'team', 'worker');
  const head = git(worker.folder, 'rev-parse', 'HEAD');
  for (const [lock, from] of [
    [index + '.lock', index],
    [ref + '.lock', ref]
  ]) {
    writeFileSync(join(worker.folder, 'a.txt'), 'edit\n');
    cpSync(from, lock);
    const { ino } = statSync(lock);
    await assert.rejects(worker.run(['snapshot', 'a.txt']), { kind: 'busy' });
    assert.equal(statSync(lock).ino, ino);
    assert.deepEqual(readFileSync(lock), readFileSync(from));
    assert.equal(git(worker.folder, 'rev-parse', 'HEAD'), head);
    rmSync(lock);
  }
  // Ours was cleared and another Git took the name. Never use or remove that one.
  let bytes: Buffer;
  const real = promises.unlink;
  const taken = mock.method(promises, 'unlink', async (path: string) => {
    await real(path);
    if (!path.endsWith(join('uuli-update', 'index.lock'))) return;
    bytes = readFileSync(index + '.lock');
    rmSync(index + '.lock');
    writeFileSync(index + '.lock', bytes);
  });
  syncBuiltinESMExports();
  await assert.rejects(worker.run(['snapshot', 'a.txt']));
  taken.mock.restore();
  syncBuiltinESMExports();
  assert.deepEqual(readFileSync(index + '.lock'), bytes!);
  assert.equal(git(worker.folder, 'rev-parse', 'HEAD'), head);
  rmSync(index + '.lock');
  assert.equal(await worker.run(['snapshot', 'a.txt']), '');
  assert.equal(git(worker.folder, 'status', '--porcelain'), '');
});

test('a reviewed merge commits the reviewed bytes, modes and parents or nothing', async (t) => {
  const { git, raw, checkout, source } = await team(t, { 'a.txt': 'base\n', 'c.txt': 'base\n' });
  const mine = await checkout('mine');
  const worker = await checkout('worker');
  const combined = await checkout('integrated');
  const a = await mine.save({ 'a.txt': 'mine\n', 'new.sh': 'echo mine\n' });
  await worker.save({ 'a.txt': 'worker\n', 'new.sh': 'echo worker\n', 'c.txt': 'worker\n' });
  git(worker.folder, 'update-index', '--chmod=+x', 'new.sh');
  git(worker.folder, 'commit', '-qm', 'Executable');
  const b = git(worker.folder, 'rev-parse', 'HEAD');
  await combined.run(['merge', a]);
  const head = git(combined.folder, 'rev-parse', 'HEAD');
  assert.deepEqual((await combined.run(['merge', b]))!.split('\0').filter(Boolean).sort(), [
    'a.txt',
    'new.sh'
  ]);
  const at = (name: string) => join(combined.folder, name);
  const choose = () => {
    writeFileSync(at('a.txt'), 'both\n');
    writeFileSync(at('new.sh'), 'echo worker\n');
    writeFileSync(at('c.txt'), 'worker\n');
  };
  const sha = (data: string) => createHash('sha256').update(data).digest('hex');
  const files = ['a.txt', 'new.sh'];
  const review = async (): Promise<Expected> => {
    const index = (await combined.run(['ls-files', '--stage', '-z'], 'inspect'))!;
    assert.equal(index, raw(combined.folder, 'ls-files', '--stage', '-z'));
    return {
      review: {
        head,
        rows: (await combined.run(['status', '--porcelain=v1', '-z'], 'inspect'))!
          .split('\0')
          .filter(Boolean),
        merge: {
          incoming: b,
          index: sha(index),
          files: Object.fromEntries(
            files.map((name) => [name, sha(readFileSync(at(name), 'utf8'))])
          )
        }
      },
      refs: { 'uuli/team/mine': a, 'uuli/team/worker': b },
      modes: { 'new.sh': '100755' }
    };
  };
  choose();
  const approved = await review();
  const merge = () => combined.run(['snapshot', ...files], 'worker', undefined, approved);
  const refused = async (names: string[]) => {
    await assert.rejects(merge(), { kind: 'stale', files: names });
    assert.equal(git(combined.folder, 'rev-parse', 'HEAD'), head);
    assert.equal(git(combined.folder, 'rev-parse', 'MERGE_HEAD'), b);
    assert.equal(existsSync(join(combined.reg, 'index.lock')), false);
  };
  for (const name of ['a.txt', 'c.txt', 'extra.txt']) {
    writeFileSync(at(name), 'after the review\n');
    await refused([name]);
    if (name === 'extra.txt') rmSync(at(name));
    choose();
  }
  rmSync(at('a.txt'));
  await refused(['a.txt']);
  choose();
  // An edit that lands while the commit is being written is caught at the end.
  const owner = join(combined.reg, 'uuli-update', 'index.lock.owner');
  const done = beforeRename(
    (to) => to === owner,
    () => writeFileSync(at('a.txt'), 'late\n')
  );
  await refused(['a.txt']);
  assert.ok(done());
  assert.equal(readFileSync(at('a.txt'), 'utf8'), 'late\n');
  choose();
  const ref = join(source, '.git', 'refs', 'heads', 'uuli', 'team', 'worker');
  writeFileSync(ref, a + '\n');
  await refused([]);
  writeFileSync(ref, b + '\n');
  const index = join(combined.reg, 'index');
  const staged = readFileSync(index);
  git(combined.folder, 'update-index', '--chmod=+x', 'c.txt');
  await assert.rejects(merge(), { kind: 'stale' });
  writeFileSync(index, staged);
  assert.equal(await merge(), '');
  assert.equal(git(combined.folder, 'show', '-s', '--format=%P'), head + ' ' + b);
  assert.equal(git(combined.folder, 'show', 'HEAD:a.txt'), 'both');
  assert.match(git(combined.folder, 'ls-tree', 'HEAD', 'new.sh'), /^100755 /);
});

test('cleanup sees saves inside ignored folders, before and after the folder moves', async (t) => {
  const { checkout } = await team(t, { '.gitignore': 'scratch/\n', 'a.txt': 'base\n' });
  const worker = await checkout('worker');
  const note = join(worker.folder, 'scratch', 'nested', 'note.txt');
  mkdirSync(dirname(note), { recursive: true });
  writeFileSync(note, 'first\n');
  const old = await reviewed(worker.tree);
  assert.deepEqual(old.rows, ['!! scratch/']);
  writeFileSync(note, 'again\n');
  await assert.rejects(removeReviewed(worker.tree, old), { kind: 'stale', files: ['scratch'] });
  for (const late of [note, join(dirname(note), 'new.txt')]) {
    const now = await reviewed(worker.tree);
    const done = beforeRename(
      (to) => to.endsWith('.uuli-removing'),
      () => writeFileSync(late, 'later\n')
    );
    await assert.rejects(removeReviewed(worker.tree, now), { kind: 'stale', files: ['scratch'] });
    assert.ok(done());
    assert.equal(readFileSync(late, 'utf8'), 'later\n');
  }
  assert.equal(await removeReviewed(worker.tree), '');
  assert.equal(existsSync(worker.folder), false);
  assert.equal(existsSync(worker.reg), false);
});

test('a save through an open file while cleanup deletes is kept', async (t) => {
  const { git, checkout } = await team(t, { 'a.txt': 'base\n', 'z.txt': 'base\n' });
  const worker = await checkout('worker');
  const path = join(worker.folder, 'z.txt');
  const now = await reviewed(worker.tree);
  // Windows would not move the folder with this open. Other systems do.
  const open = openSync(path, 'r+');
  const real = fs.unlinkSync;
  let ran = false;
  const spy = mock.method(fs, 'unlinkSync', (file: string) => {
    if (!ran) {
      assert.match(file, /uuli-removing.a\.txt$/);
      ran = true;
      writeSync(open, 'late\n', 0);
      fsyncSync(open);
    }
    real(file);
  });
  syncBuiltinESMExports();
  const windows = process.platform === 'win32';
  await assert.rejects(removeReviewed(worker.tree, now), (e: { kind: string; files: string[] }) =>
    windows ? ['locked', 'denied'].includes(e.kind) : e.kind === 'stale' && e.files[0] === 'z.txt'
  );
  spy.mock.restore();
  syncBuiltinESMExports();
  closeSync(open);
  assert.equal(ran, !windows);
  if (!windows) assert.equal(readFileSync(path, 'utf8'), 'late\n');
  // The folder is still a working checkout.
  git(worker.folder, 'checkout', '-q', '--', '.');
  assert.equal(await removeReviewed(worker.tree), '');
  assert.equal(existsSync(worker.folder), false);
});

test('cleanup holds Git’s own locks until the files are gone', async (t) => {
  const { git, source, checkout } = await team(t, { 'a.txt': 'base\n' });
  const worker = await checkout('worker');
  const index = join(worker.reg, 'index');
  const lock = index + '.lock';
  const leaves = (to: string) => to.endsWith('.uuli-removing');
  const whole = () => {
    assert.equal(readFileSync(join(worker.folder, 'a.txt'), 'utf8'), 'base\n');
    assert.ok(existsSync(index));
    assert.equal(existsSync(join(worker.reg, 'uuli-cleanup')), false);
  };
  // Another Git can't start: its exclusive lock is refused.
  const codes: string[] = [];
  const tries = beforeRename(leaves, () => {
    try {
      copyFileSync(index, lock, constants.COPYFILE_EXCL);
    } catch (e) {
      codes.push((e as NodeJS.ErrnoException).code!);
    }
    assert.throws(() => git(worker.folder, 'commit', '--allow-empty', '-qm', 'Late'));
    throw Object.assign(Error('held'), { code: 'EBUSY' });
  });
  await assert.rejects(removeReviewed(worker.tree), { kind: 'locked' });
  assert.ok(tries());
  assert.deepEqual(codes, ['EEXIST']);
  whole();
  assert.equal(existsSync(lock), false);
  // Ours was cleared and another Git took its place, at each step.
  for (const matches of [leaves, (to: string) => to.includes('uuli-removed-')]) {
    let ino = 0;
    const done = beforeRename(matches, () => {
      rmSync(lock);
      copyFileSync(index, lock, constants.COPYFILE_EXCL);
      ino = statSync(lock).ino;
    });
    await assert.rejects(removeReviewed(worker.tree), { kind: 'busy' });
    assert.ok(done());
    assert.equal(statSync(lock).ino, ino);
    assert.deepEqual(readFileSync(lock), readFileSync(index));
    if (matches === leaves) whole();
    rmSync(lock);
  }
  const branchLock = join(source, '.git', 'refs', 'heads', 'uuli', 'team', 'worker.lock');
  assert.equal(existsSync(branchLock), false);
});

test('a cleanup stopped before its folder moves can run again', async (t) => {
  const { root, git, source, checkout } = await team(t, { 'a.txt': 'base\n' });
  const worker = await checkout('worker');
  const saved = rewinder(root);
  t.after(saved.drop);
  const words = ['worktree', 'remove', '--', worker.folder];
  let stale = 0;
  for (let at = 1; ; at++) {
    saved.rewind();
    interrupt(worker.tree, words, at, undefined, undefined, 'remove');
    if (!existsSync(worker.folder)) break;
    if (existsSync(join(worker.reg, 'index.lock'))) stale++;
    assert.equal(await removeReviewed(worker.tree), '', 'stopped at ' + at);
    assert.equal(existsSync(worker.reg), false);
    git(source, 'update-ref', 'refs/heads/uuli/team/worker', 'HEAD');
  }
  assert.ok(stale > 0);
});

async function reviewable(t: TestContext) {
  const setup = await team(t, { 'a.txt': 'base\n', 'c.txt': 'base\n' });
  const mine = await setup.checkout('mine');
  const worker = await setup.checkout('worker');
  const combined = await setup.checkout('integrated');
  const a = await mine.save({ 'a.txt': 'mine\n' });
  const b = await worker.save({ 'a.txt': 'worker\n' });
  await combined.run(['merge', a]);
  const head = setup.git(combined.folder, 'rev-parse', 'HEAD');
  await combined.run(['merge', b]);
  const path = join(combined.folder, 'a.txt');
  writeFileSync(path, 'both\n');
  const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
  const index = (await combined.run(['ls-files', '--stage', '-z'], 'inspect'))!;
  const rows = (await combined.run(['status', '--porcelain=v1', '-z'], 'inspect'))!;
  const expected: Expected = {
    review: {
      head,
      rows: rows.split('\0').filter(Boolean),
      merge: { incoming: b, index: sha(index), files: { 'a.txt': sha('both\n') } }
    },
    refs: { 'uuli/team/mine': a, 'uuli/team/worker': b }
  };
  const merge = () => combined.run(['snapshot', 'a.txt'], 'worker', undefined, expected);
  const reg = combined.reg;
  const paused = () => {
    assert.equal(setup.git(combined.folder, 'rev-parse', 'HEAD'), head);
    assert.equal(setup.git(combined.folder, 'rev-parse', 'MERGE_HEAD'), b);
    assert.equal(setup.raw(combined.folder, 'ls-files', '--stage', '-z'), index);
    assert.equal(existsSync(join(reg, 'uuli-update')), false);
  };
  const heads = join(setup.source, '.git', 'refs', 'heads', 'uuli', 'team');
  return { ...setup, combined, a, b, head, path, merge, paused, heads, index: join(reg, 'index') };
}

test('a save or a moved branch at the very last rename still stops a reviewed merge', async (t) => {
  const r = await reviewable(t);
  const tip = join(r.heads, 'integrated');
  for (const last of [r.index, tip]) {
    const saves: [() => void, () => void, string[]][] = [
      [() => writeFileSync(r.path, 'late\n'), () => writeFileSync(r.path, 'both\n'), ['a.txt']],
      [
        () => writeFileSync(join(r.combined.folder, 'new.txt'), 'late\n'),
        () => rmSync(join(r.combined.folder, 'new.txt')),
        ['new.txt']
      ],
      // Something that ignores Git's locks.
      [
        () => writeFileSync(join(r.heads, 'mine'), r.b + '\n'),
        () => writeFileSync(join(r.heads, 'mine'), r.a + '\n'),
        []
      ]
    ];
    for (const [act, undo, files] of saves) {
      const done = beforeRename((to) => to === last, act);
      await assert.rejects(r.merge(), { kind: 'stale', files });
      assert.ok(done());
      r.paused();
      undo();
    }
  }
  // Git itself can't move a selected branch, or this one, while the merge is saved.
  let refused = 0;
  const done = beforeRename(
    (to) => to === r.index,
    () => {
      for (const name of ['mine', 'worker', 'integrated'])
        try {
          r.git(r.source, 'update-ref', 'refs/heads/uuli/team/' + name, r.head + '~1');
        } catch {
          refused++;
        }
    }
  );
  assert.equal(await r.merge(), '');
  assert.ok(done());
  assert.equal(refused, 3);
  assert.equal(r.git(r.source, 'rev-parse', 'uuli/team/mine'), r.a);
  assert.equal(r.git(r.combined.folder, 'show', 'HEAD:a.txt'), 'both');
  assert.deepEqual(
    readdirSync(r.heads).filter((name) => name.endsWith('.lock')),
    []
  );
  r.git(r.source, 'update-ref', 'refs/heads/uuli/team/mine', r.head);
});

test('another Git’s lock is never installed, used or removed', async (t) => {
  const r = await reviewable(t);
  const tip = join(r.heads, 'integrated');
  for (const last of [r.index, tip])
    for (const lock of [r.index + '.lock', tip + '.lock', join(r.heads, 'mine.lock')])
      for (const identical of [false, true]) {
        let bytes: Buffer;
        let ino = 0;
        const done = beforeRename(
          (to) => to === last,
          () => {
            bytes = readFileSync(identical ? lock : r.index);
            renameSync(lock, join(r.root, 'aside'));
            writeFileSync(lock, bytes, { flag: 'wx' });
            ino = statSync(lock).ino;
          }
        );
        await assert.rejects(r.merge(), { kind: 'busy' });
        assert.ok(done());
        assert.equal(statSync(lock).ino, ino);
        assert.deepEqual(readFileSync(lock), bytes!);
        r.paused();
        rmSync(lock);
        rmSync(join(r.root, 'aside'));
      }
  assert.equal(await r.merge(), '');
});

test('resuming a merge holds the approved branches and stops if one moved', async (t) => {
  const { root, git, source, combined, tip, head } = await interruptible(t, false);
  const saved = rewinder(root);
  t.after(saved.drop);
  const ref = join(source, '.git', 'refs', 'heads', 'uuli', 'team', 'worker');
  const resume = () =>
    combined.run(['resume'], 'worker', undefined, { refs: { 'uuli/team/worker': tip } });
  interrupt(combined.tree, ['merge', tip], 30);
  assert.ok(await combined.run(['recovery']));
  const moved = beforeRename(
    (to) => to === join(combined.reg, 'index'),
    () => writeFileSync(ref, head + '\n')
  );
  await assert.rejects(resume(), { kind: 'stale' });
  assert.ok(moved());
  assert.equal(git(combined.folder, 'rev-parse', 'HEAD'), head);
  assert.equal(existsSync(ref + '.lock'), false);
  assert.ok(await combined.run(['recovery']), 'it still waits for an answer');
  writeFileSync(ref, tip + '\n');
  let refused = false;
  const locked = beforeRename(
    (to) => to === join(combined.reg, 'index'),
    () => {
      assert.throws(() => git(source, 'update-ref', 'refs/heads/uuli/team/worker', head));
      refused = true;
    }
  );
  assert.equal(await resume(), '');
  assert.ok(locked() && refused);
  assert.equal(git(combined.folder, 'show', '-s', '--format=%P'), head + ' ' + tip);
  assert.equal(existsSync(ref + '.lock'), false);
});

test('a stack rebase installs through the same checks and goes back if it loses a lock', async (t) => {
  const { root, source, git, sha, write } = await team(t, { 'a.txt': 'base\n' });
  const folder = join(root, 'Uuli Worktrees', 'stack');
  git(source, 'worktree', 'add', '-q', '-b', 'feat/stack', folder);
  write(folder, { 'second.txt': 'two\n' });
  git(folder, 'add', '.');
  git(folder, 'commit', '-qm', 'Two');
  const head = git(folder, 'rev-parse', 'HEAD');
  write(source, { 'base.txt': 'another\n' });
  git(source, 'add', '.');
  git(source, 'commit', '-qm', 'Advance');
  const onto = git(source, 'rev-parse', 'HEAD');
  const common = join(source, '.git');
  const reg = join(common, 'worktrees', 'stack');
  const repo = await checkpointGit(folder, common, reg);
  const plan = async () => {
    const result = await repo.replay('feat/stack', head, sha, onto, () => true);
    assert.ok(result.ok);
    return result;
  };
  const index = join(reg, 'index');
  const lost = beforeRename(
    (to) => to === index,
    () => {
      rmSync(index + '.lock');
      writeFileSync(index + '.lock', 'another Git');
    }
  );
  await assert.rejects(
    (await plan()).apply(() => true),
    { kind: 'busy' }
  );
  assert.ok(lost());
  assert.equal(readFileSync(index + '.lock', 'utf8'), 'another Git');
  rmSync(index + '.lock');
  assert.equal(git(folder, 'rev-parse', 'HEAD'), head);
  assert.equal(git(folder, 'status', '--porcelain'), '');
  const next = await plan();
  await next.apply(() => true);
  assert.equal(git(folder, 'rev-parse', 'HEAD'), next.tip);
  assert.equal(git(folder, 'rev-parse', 'HEAD^'), onto);
  assert.equal(readFileSync(join(folder, 'base.txt'), 'utf8'), 'another\n');
  assert.equal(git(folder, 'status', '--porcelain'), '');
  assert.equal(existsSync(index + '.lock'), false);
});
