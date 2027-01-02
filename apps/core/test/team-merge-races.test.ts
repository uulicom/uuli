// Saves, moved branches and stops that land between a person's review and the
// change it approved. Each one must keep the newer work and ask again.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { useThrowawayHome } from './home.ts';
import { useWindowsGit, windows } from './windows-git-fixture.ts';
useThrowawayHome('team-merge-races', { scan: true, tmp: true });
useWindowsGit();
const { team, mem } = await import('./merge-team-fixture.ts');
const { reviewChatTrees, cleanChatTree } = await import('#lib/server/live/worktree.ts');
const { contentHash, FileChanged, forgetReplaced, replaceFile, settleReplacements } =
  await import('#lib/server/workflows/conflict-file.ts');

/** Run once, just before the first Git operation that starts with these words. */
function once(start: string, act: () => void) {
  let ran = false;
  windows.before = (words) => {
    if (ran || !words.join(' ').includes(start)) return;
    ran = true;
    act();
  };
  return () => {
    windows.before = undefined;
    return ran;
  };
}
test.afterEach(() => (windows.before = undefined));

test('cleanup keeps edits and files that arrive after the last check', async () => {
  const t = await team({ 'a.txt': 'base\n' }, { 'a.txt': 'first\n' }, { 'b.txt': 'b\n' });
  await t.settled();
  await mem.db.query("update workflow_runs set status='completed' where id=$1", [t.id]);
  const { chat, folder } = t.copies[0];
  writeFileSync(join(folder, 'a.txt'), 'reviewed\n');
  const review = async () => {
    const [tree] = await reviewChatTrees([chat], () => false);
    assert.ok('token' in tree);
    return tree;
  };
  const old = await review();
  const done = once('worktree remove --force', () => {
    writeFileSync(join(folder, 'a.txt'), 'newer!!!\n');
    writeFileSync(join(folder, 'after.txt'), 'new\n');
  });
  const kept = await cleanChatTree([chat], old.name, 'permanent', old.deleteToken, () => false);
  assert.ok(done());
  assert.equal(kept.ok, false);
  assert.match(JSON.stringify(kept), /Review it again/);
  assert.equal(readFileSync(join(folder, 'a.txt'), 'utf8'), 'newer!!!\n');
  assert.equal(readFileSync(join(folder, 'after.txt'), 'utf8'), 'new\n');
  const now = await review();
  const gone = await cleanChatTree([chat], now.name, 'permanent', now.deleteToken, () => false);
  assert.equal(gone.ok, true);
  assert.equal(existsSync(folder), false);
});

test('cleanup keeps a save inside an ignored folder', async () => {
  const t = await team(
    { '.gitignore': 'scratch/\n', 'a.txt': 'base\n' },
    { 'a.txt': 'first\n' },
    { 'b.txt': 'b\n' }
  );
  await t.settled();
  await mem.db.query("update workflow_runs set status='completed' where id=$1", [t.id]);
  const { chat, folder } = t.copies[0];
  const note = join(folder, 'scratch', 'nested', 'note.txt');
  mkdirSync(dirname(note), { recursive: true });
  writeFileSync(note, 'first\n');
  const review = async () => {
    const [tree] = await reviewChatTrees([chat], () => false);
    assert.ok('token' in tree);
    return tree;
  };
  const clean = (tree: Awaited<ReturnType<typeof review>>) =>
    cleanChatTree([chat], tree.name, 'permanent', tree.deleteToken, () => false);
  // A save after the person's review, then one as the cleanup starts.
  const old = await review();
  writeFileSync(note, 'again\n');
  assert.equal((await clean(old)).ok, false);
  const now = await review();
  const done = once('worktree remove', () => writeFileSync(note, 'later\n'));
  const kept = await clean(now);
  assert.ok(done());
  assert.match(JSON.stringify(kept), /Review it again/);
  assert.equal(readFileSync(note, 'utf8'), 'later\n');
  // A cleanup that stopped leaves its own locks. They never block the next one.
  const reg = t.git(folder, 'rev-parse', '--absolute-git-dir');
  mkdirSync(join(reg, 'uuli-cleanup'));
  assert.equal((await clean(await review())).ok, true);
  assert.equal(existsSync(folder), false);
});

test('a choice never replaces a save that lands while it is made', async () => {
  const t = await team({ 'a.txt': 'base\n' }, { 'a.txt': 'first\n' }, { 'a.txt': 'search\n' });
  const copy = (await t.settled()).workspace.checkout!;
  const path = join(copy, 'a.txt');
  const [file] = (await t.review()).files;
  const done = once('ls-files', () => writeFileSync(path, 'my save\n'));
  const refused = await t.act({ action: 'choose', path: 'a.txt', side: 'worker', hash: file.hash });
  assert.ok(done());
  assert.equal(refused.stale, true);
  assert.equal(readFileSync(path, 'utf8'), 'my save\n');
  const [now] = (await t.review()).files;
  assert.equal(now.choice, 'manual');
  assert.equal(now.edited, true);
  // A confirmation still holds the hash it was opened with.
  writeFileSync(path, 'my second save\n');
  const old = await t.act({ action: 'choose', path: 'a.txt', side: 'worker', hash: now.hash });
  assert.equal(old.stale, true);
  assert.equal(readFileSync(path, 'utf8'), 'my second save\n');
  const [last] = (await t.review()).files;
  assert.deepEqual(
    await t.act({ action: 'choose', path: 'a.txt', side: 'worker', hash: last.hash }),
    { ok: true }
  );
  assert.equal(readFileSync(path, 'utf8'), 'search\n');
  assert.ok(!readdirSync(copy).some((name) => name.startsWith('.uuli-')));
});

test('a reviewed merge commits only what was reviewed', async () => {
  const t = await team(
    { 'a.txt': 'base\n', 'c.txt': 'base\n' },
    { 'a.txt': 'first\n' },
    { 'a.txt': 'search\n', 'c.txt': 'search\n' }
  );
  const copy = (await t.settled()).workspace.checkout!;
  const head = t.git(copy, 'rev-parse', 'HEAD');
  const choose = async () => {
    const [file] = (await t.review()).files;
    await t.act({ action: 'choose', path: 'a.txt', side: 'worker', hash: file.hash });
    return t.review();
  };
  // The chosen file, a file that merged by itself, and one nobody has seen.
  for (const name of ['a.txt', 'c.txt', 'new.txt']) {
    const now = await choose();
    const before = name === 'new.txt' ? null : readFileSync(join(copy, name));
    const done = once('snapshot', () => writeFileSync(join(copy, name), 'after the review\n'));
    const result = await t.act({ action: 'merge', token: now.token });
    assert.ok(done());
    assert.equal(result.stale, true, name);
    assert.match(result.message, new RegExp(name));
    assert.equal(t.git(copy, 'rev-parse', 'HEAD'), head);
    assert.equal(t.git(copy, 'rev-parse', 'MERGE_HEAD'), t.copies[1].snapshot.commit);
    assert.equal(readFileSync(join(copy, name), 'utf8'), 'after the review\n');
    if (before) writeFileSync(join(copy, name), before);
    else rmSync(join(copy, name));
  }
  const now = await choose();
  assert.deepEqual(await t.act({ action: 'merge', token: now.token }), {
    ok: true,
    continued: true
  });
  assert.equal(t.git(copy, 'show', 'HEAD:a.txt'), 'search');
  assert.equal((await t.settled()).status, 'completed');
});

test('a save as the merge is installed stops the team and asks again', async () => {
  const t = await team({ 'a.txt': 'base\n' }, { 'a.txt': 'first\n' }, { 'a.txt': 'search\n' });
  const copy = (await t.settled()).workspace.checkout!;
  const head = t.git(copy, 'rev-parse', 'HEAD');
  const index = t.git(copy, 'rev-parse', '--path-format=absolute', '--git-path', 'index');
  const path = join(copy, 'a.txt');
  const merge = async (act: () => void) => {
    const [file] = (await t.review()).files;
    if (file.choice !== 'worker')
      await t.act({ action: 'choose', path: 'a.txt', side: 'worker', hash: file.hash });
    const { token } = await t.review();
    const real = promises.rename;
    let ran = false;
    const spy = mock.method(promises, 'rename', async (from: string, to: string) => {
      if (!ran && to === index) {
        ran = true;
        act();
      }
      return real(from, to);
    });
    syncBuiltinESMExports();
    const result = await t.act({ action: 'merge', token });
    spy.mock.restore();
    syncBuiltinESMExports();
    assert.ok(ran);
    return result;
  };
  const refused = await merge(() => writeFileSync(path, 'late\n'));
  assert.equal(refused.ok, false);
  assert.equal(refused.stale, true);
  assert.match(refused.message, /a\.txt/);
  assert.equal(t.git(copy, 'rev-parse', 'HEAD'), head);
  assert.equal(readFileSync(path, 'utf8'), 'late\n');
  assert.equal((await t.task()).status, 'failed');
  assert.equal((await t.review()).files[0].choice, 'manual');
  // Git can't move an approved worker branch at that moment.
  let moved = true;
  const merged = await merge(() => {
    try {
      t.git(t.source, 'update-ref', 'refs/heads/' + t.copies[0].snapshot.branch, head + '~1');
    } catch {
      moved = false;
    }
  });
  assert.equal(moved, false);
  assert.deepEqual(merged, { ok: true, continued: true });
  assert.equal((await t.settled()).status, 'completed');
});

test('a worker branch that moves after the review stops the merge before HEAD does', async () => {
  for (const late of [false, true]) {
    const t = await team({ 'a.txt': 'base\n' }, { 'a.txt': 'first\n' }, { 'a.txt': 'search\n' });
    const copy = (await t.settled()).workspace.checkout!;
    const head = t.git(copy, 'rev-parse', 'HEAD');
    const [file] = (await t.review()).files;
    await t.act({ action: 'choose', path: 'a.txt', side: 'mine', hash: file.hash });
    const now = await t.review();
    assert.deepEqual(now.moved, []);
    const { branch, commit } = t.copies[0].snapshot;
    const move = () => void t.git(t.source, 'update-ref', 'refs/heads/' + branch, head + '~1');
    // Before the merge is asked for, and again as it is being saved.
    const done = late ? once('snapshot', move) : (move(), () => true);
    const result = await t.act({ action: 'merge', token: now.token });
    assert.ok(done());
    assert.equal(result.stale, true);
    assert.equal(t.git(copy, 'rev-parse', 'HEAD'), head);
    const after = await t.review();
    assert.deepEqual(after.moved, ['first']);
    assert.notEqual(after.token, now.token);
    assert.equal((await t.act({ action: 'merge', token: after.token })).stale, true);
    assert.equal(t.git(copy, 'rev-parse', 'HEAD'), head);
    t.git(t.source, 'update-ref', 'refs/heads/' + branch, commit);
    const again = await t.review();
    assert.equal((await t.act({ action: 'merge', token: again.token })).ok, true);
  }
});

test('a stop before the conflict is recorded keeps one answer for review and merge', async () => {
  const t = await team(
    { 'a.txt': 'base\n', 'gone.txt': 'base\n', 'b.bin': 'base\0' },
    { 'a.txt': 'first\n', 'gone.txt': null, 'b.bin': 'first\0' },
    { 'a.txt': 'search\n', 'gone.txt': 'search\n', 'b.bin': 'search\0' }
  );
  let merges = 0;
  let stopped = false;
  windows.before = (words) => {
    if (words[0] === 'merge') merges++;
    if (stopped || merges < 2 || !words.includes('--diff-filter=U')) return;
    stopped = true;
    throw Error('stopped');
  };
  const copy = (await t.settled()).workspace.checkout!;
  windows.before = undefined;
  assert.ok(stopped);
  let now = await t.review();
  assert.equal(now.state, 'conflict');
  // Nothing was touched, including the files that hold no markers.
  assert.deepEqual(
    now.files.map((f) => [f.path, f.choice, f.edited]),
    [
      ['a.txt', null, false],
      ['b.bin', null, false],
      ['gone.txt', null, false]
    ]
  );
  const hash = (name: string) => now.files.find((f) => f.path === name)!.hash;
  await t.act({ action: 'choose', path: 'b.bin', side: 'worker', hash: hash('b.bin') });
  await t.act({ action: 'choose', path: 'gone.txt', side: 'mine', hash: hash('gone.txt') });
  writeFileSync(join(copy, 'a.txt'), 'both\n');
  now = await t.review();
  assert.deepEqual(
    now.files.map((f) => f.choice),
    ['manual', 'worker', 'mine']
  );
  assert.deepEqual(await t.act({ action: 'merge', token: now.token }), {
    ok: true,
    continued: true
  });
  assert.equal((await t.settled()).status, 'completed');
  assert.equal(t.git(copy, 'show', 'HEAD:a.txt'), 'both');
  assert.equal(t.git(copy, 'ls-tree', 'HEAD', 'gone.txt'), '');
});

test('choosing an executable version saves it as executable', async () => {
  const t = await team(
    { 'a.txt': 'base\n' },
    { 'new.sh': 'echo first\n' },
    { 'new.sh': 'echo search\n' }
  );
  // Windows can't mark a file, so give the worker's commit the mode Git would hold.
  const worker = t.copies[1];
  t.git(worker.folder, 'update-index', '--chmod=+x', 'new.sh');
  t.git(worker.folder, 'commit', '-qm', 'Executable');
  worker.snapshot.commit = t.git(worker.folder, 'rev-parse', 'HEAD');
  await mem.db.query(
    "update workflow_tasks set workspace=jsonb_set(workspace,'{snapshot,commit}',$2) where id=$1",
    [t.id + 'search', JSON.stringify(worker.snapshot.commit)]
  );
  const copy = (await t.settled()).workspace.checkout!;
  for (const [side, mode] of [
    ['mine', '100644'],
    ['worker', '100755']
  ]) {
    const [file] = (await t.review()).files;
    await t.act({ action: 'choose', path: 'new.sh', side, hash: file.hash });
    const now = await t.review();
    assert.equal(now.files[0].choice, side);
    if (side === 'mine') continue;
    assert.equal((await t.act({ action: 'merge', token: now.token })).ok, true);
    assert.match(t.git(copy, 'ls-tree', 'HEAD', 'new.sh'), new RegExp('^' + mode));
    assert.equal(t.git(copy, 'show', 'HEAD:new.sh'), 'echo search');
  }
  assert.equal((await t.settled()).status, 'completed');
});

/** At one exact file change, save from another app or stop the process for good. */
function during(step: number, act: () => void | 'stop') {
  const halted = Object.assign(Error('stopped'), { code: 'STOPPED' });
  let count = 0;
  let stopped = false;
  const names = ['renameSync', 'linkSync', 'unlinkSync', 'rmSync', 'mkdirSync', 'writeFileSync'];
  const spies = names.map((name) => {
    const real = (fs as never as Record<string, (...args: unknown[]) => unknown>)[name];
    return mock.method(fs, name as 'rmSync', (...args: unknown[]) => {
      if (!stopped && ++count === step) stopped = act() === 'stop';
      if (stopped) throw halted;
      return real(...args);
    });
  });
  syncBuiltinESMExports();
  return () => {
    for (const spy of spies) spy.mock.restore();
    syncBuiltinESMExports();
    return count >= step;
  };
}

test('replacing a file survives a stop or a save at every step', (t) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'uuli-choice-')));
  const beside = root + '.uuli-replaced';
  t.after(() => {
    for (const folder of [root, beside]) rmSync(folder, { recursive: true, force: true });
  });
  const path = join(root, 'a.txt');
  const seen = contentHash('reviewed\n');
  const reset = () => {
    for (const name of readdirSync(root)) rmSync(join(root, name), { recursive: true });
    writeFileSync(path, 'reviewed\n');
  };
  const now = () => (existsSync(path) ? readFileSync(path, 'utf8') : null);
  const attempt = (data: Buffer | null, step: number, act: () => void | 'stop') => {
    reset();
    const done = during(step, act);
    let error: unknown;
    try {
      replaceFile(root, 'a.txt', seen, data);
    } catch (e) {
      error = e;
    }
    const reached = done();
    settleReplacements(root, () => {});
    return { reached, error };
  };
  const ways: [string, () => void][] = [
    // Most editors write a new file and rename it. Others write into the old one.
    [
      'replace',
      () => {
        writeFileSync(join(root, 'theirs'), 'my save\n');
        fs.renameSync(join(root, 'theirs'), path);
      }
    ],
    ['write', () => fs.writeFileSync(path, 'my save\n')]
  ];
  for (const data of [Buffer.from('chosen\n'), null]) {
    let steps = 0;
    for (let step = 1; ; step++) {
      const { reached, error } = attempt(data, step, () => 'stop');
      if (!reached) {
        assert.equal(error, undefined);
        assert.equal(now(), data && 'chosen\n');
        break;
      }
      steps++;
      assert.ok(['reviewed\n', data && 'chosen\n'].includes(now()), `stop ${step}: ${now()}`);
      for (const [name, save] of ways) {
        const saved = attempt(data, step, save);
        assert.ok(!saved.error || saved.error instanceof FileChanged, String(saved.error));
        assert.equal(now(), 'my save\n', `${name} at ${step}`);
      }
      assert.deepEqual(readdirSync(root), ['a.txt']);
    }
    assert.ok(steps > 4, String(steps));
  }
  // An app with the file already open can save into it at any step, and later.
  const saves = () =>
    readdirSync(root).filter((name) => hashed(name) === contentHash('my save!\n'));
  const hashed = (name: string) => contentHash(readFileSync(join(root, name)));
  for (const data of [Buffer.from('chosen\n'), null])
    for (let step = 1; ; step++) {
      reset();
      const open = fs.openSync(path, 'r+');
      const save = () => {
        fs.writeSync(open, 'my save!\n', 0);
        fs.fsyncSync(open);
      };
      const done = during(step, save);
      let error: unknown;
      try {
        replaceFile(root, 'a.txt', seen, data);
      } catch (e) {
        error = e;
      }
      const reached = done();
      if (!reached) save();
      fs.closeSync(open);
      if (error) {
        assert.ok(error instanceof FileChanged, String(error));
        assert.equal(now(), 'my save!\n', 'refused at ' + step);
      } else assert.equal(now(), data && 'chosen\n');
      settleReplacements(root, () => {});
      // Either it was refused, or the next review shows the save beside the choice.
      assert.equal(saves().length, 1, `${data ? 'replace' : 'delete'} at ${step}`);
      if (!reached) break;
    }
  // Nothing replaced is deleted before the checkout is, and a later save never is.
  reset();
  rmSync(beside, { recursive: true });
  const held = fs.openSync(path, 'r+');
  replaceFile(root, 'a.txt', seen, Buffer.from('chosen\n'));
  replaceFile(root, 'a.txt', contentHash('chosen\n'), Buffer.from('other\n'));
  forgetReplaced(root);
  assert.equal(readdirSync(beside).length, 2);
  fs.writeSync(held, 'my save!\n', 0);
  fs.closeSync(held);
  rmSync(root, { recursive: true });
  forgetReplaced(root);
  const [last, ...rest] = readdirSync(beside);
  assert.equal(rest.length, 0);
  assert.equal(readFileSync(join(beside, last, 'old'), 'utf8'), 'my save!\n');
  fs.writeFileSync(join(beside, last, 'old'), 'reviewed\n');
  forgetReplaced(root);
  assert.equal(existsSync(beside), false);
});
