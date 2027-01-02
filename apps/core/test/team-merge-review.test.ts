import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
import { useWindowsGit, windows } from './windows-git-fixture.ts';
useThrowawayHome('team-merge-review', { scan: true, tmp: true });
useWindowsGit();
const { WorktreeIssue } = await import('@uuli/platform');
const { team, mem, access } = await import('./merge-team-fixture.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { provisionWorker, snapshotWorker } = await import('#lib/server/workflows/git-handoff.ts');
const { stopSession, sessionOf } = await import('#lib/server/live/session.ts');
const { reviewChatTrees, cleanChatTree } = await import('#lib/server/live/worktree.ts');
const { GET } = await import('../src/routes/api/agents/merge/+server.ts');
const { choiceLabel, conflictWords, names, nextFile } =
  await import('../src/lib/chats/merge-review.ts');

test('a person resolves each conflict, reviews the result and the team continues', async () => {
  const names = Array.from({ length: 130 }, (_, i) => 'notes/' + i + '.txt');
  const all = (text: string) => Object.fromEntries(names.map((n) => [n, text]));
  const t = await team(
    { 'src/search.ts': 'limit 20\n', 'src/old.ts': 'old\n', ...all('base\n') },
    { 'src/search.ts': 'limit 30\n', 'src/old.ts': null, ...all('first\n') },
    { 'src/search.ts': 'limit 50\n', 'src/old.ts': 'new\n', ...all('search\n') }
  );
  const failed = await t.settled();
  assert.equal(failed.receipt?.error?.code, 'git_merge_conflict');
  const copy = failed.workspace.checkout!;
  let now = await t.review();
  assert.equal(now.state, 'conflict');
  assert.equal(now.worker, 'search');
  assert.equal(now.files.length, 132);
  assert.ok(now.files.every((f) => !f.choice && !f.own && !f.edited));
  assert.equal(now.files.find((f) => f.path === 'src/old.ts')?.kind, 'deleted-here');
  assert.match((await t.read('src/search.ts')).patch, /limit 50/);
  const compared = (await t.read('src/search.ts', true)).patch;
  assert.match(compared, /^-limit 30$/m);
  assert.match(compared, /^\+limit 50$/m);
  assert.doesNotMatch(compared, /<<<<<<</);
  const pick = (path: string, side: string) =>
    t.act({ action: 'choose', path, side, hash: now.files.find((f) => f.path === path)!.hash });
  // Nothing merges until each file has a choice.
  assert.equal((await t.act({ action: 'merge', token: now.token })).ok, false);
  assert.deepEqual(await pick('src/search.ts', 'worker'), { ok: true });
  assert.equal(readFileSync(join(copy, 'src/search.ts'), 'utf8'), 'limit 50\n');
  // An old screen cannot replace newer contents.
  assert.equal((await pick('src/search.ts', 'mine')).stale, true);
  assert.deepEqual(await pick('src/old.ts', 'mine'), { ok: true });
  assert.equal(existsSync(join(copy, 'src/old.ts')), false);
  for (const name of names) writeFileSync(join(copy, name), 'both\n');
  now = await t.review();
  assert.equal(now.files.find((f) => f.path === 'src/search.ts')?.choice, 'worker');
  assert.equal(now.files.find((f) => f.path === 'src/old.ts')?.choice, 'mine');
  assert.ok(
    now.files.filter((f) => f.path.startsWith('notes/')).every((f) => f.choice === 'manual')
  );
  // The reviewed files are the only ones this token can merge.
  writeFileSync(join(copy, 'src/search.ts'), 'limit 99\n');
  const stale = await t.act({ action: 'merge', token: now.token });
  assert.equal(stale.stale, true);
  now = await t.review();
  assert.equal(now.files.find((f) => f.path === 'src/search.ts')?.edited, true);
  await pick('src/search.ts', 'mine');
  now = await t.review();
  const tip = t.copies[1].snapshot.commit;
  const head = t.git(copy, 'rev-parse', 'HEAD');
  assert.deepEqual(await t.act({ action: 'merge', token: now.token }), {
    ok: true,
    continued: true
  });
  assert.equal(t.git(copy, 'show', '-s', '--format=%P'), head + ' ' + tip);
  const done = await t.settled();
  assert.equal(done.status, 'completed');
  assert.equal(done.workspace.snapshot?.commit, t.git(copy, 'rev-parse', 'HEAD'));
  assert.equal(t.git(copy, 'show', 'HEAD:src/search.ts'), 'limit 30');
  assert.equal(t.git(copy, 'status', '--porcelain'), '');
  assert.equal(await t.review(), null);
  assert.equal(t.git(t.source, 'status', '--porcelain'), '');
});

test('choices made by an agent and by a person share one paused merge', async () => {
  const t = await team({ 'a.txt': 'base\n' }, { 'a.txt': 'first\n' }, { 'a.txt': 'search\n' });
  const failed = await t.settled();
  const before = await t.review();
  // Keeping this side leaves the exact contents Git already had.
  const chat = (await createChat({ context: 'handoff:' + t.parent })).id;
  const fix = await provisionWorker({
    chat,
    runId: t.id,
    workerId: 'fix',
    project: { path: t.source, baseBranch: 'main' },
    sharedChat: failed.child_chat_id!
  });
  await assert.rejects(snapshotWorker(fix), { code: 'git_merge_conflict' });
  writeFileSync(join(fix.folder, 'a.txt'), 'both\n');
  const fixed = await snapshotWorker(fix);
  stopSession(chat);
  assert.equal(t.git(fix.folder, 'show', '-s', '--format=%P', fixed.commit).split(' ').length, 2);
  // The person's older review can no longer merge over the agent's result.
  assert.equal((await t.act({ action: 'merge', token: before.token })).stale, true);
});

test('a held or protected file pauses with its name and a retry finishes the merge', async (t) => {
  t.after(() => (windows.before = undefined));
  for (const [kind, state] of [
    ['locked', 'locked'],
    ['denied', 'denied']
  ] as const) {
    const run = await team({ 'src/search.ts': 'base\n' }, { 'a.txt': 'a\n' }, { 'b.txt': 'b\n' });
    windows.before = (words) => {
      if (words[0] === 'merge') throw new WorktreeIssue(kind, ['src/search.ts']);
    };
    await run.settled();
    const now = await run.review();
    assert.equal(now.state, state);
    assert.deepEqual(now.held, ['src/search.ts']);
    windows.before = undefined;
    assert.deepEqual(await run.act({ action: 'retry' }), { ok: true, continued: true });
    assert.equal((await run.settled()).status, 'completed');
    assert.equal(await run.review(), null);
  }
});

test('an interrupted merge protects later edits, then resumes', async (t) => {
  const run = await team(
    { 'src/search.ts': 'base\n', 'src/notes.ts': 'base\n' },
    { 'src/search.ts': 'search\n' },
    { 'b.txt': 'b\n' }
  );
  // Leave the journal exactly as a stopped process would, partway through.
  const files = await import('node:fs/promises');
  const { applyUpdate } =
    await import('../../../packages/platform/src/actions/git-windows-update.ts');
  const { store, indexBytes } =
    await import('../../../packages/platform/src/actions/git-windows-files.ts');
  const { filesAt } = await import('../../../packages/platform/src/actions/git-windows-tree.ts');
  let stopped = false;
  windows.before = async (words) => {
    if (words[0] === 'merge' && !stopped) {
      stopped = true;
      throw new WorktreeIssue('busy');
    }
  };
  t.after(() => (windows.before = undefined));
  const failed = await run.settled();
  windows.before = undefined;
  const copy = failed.workspace.checkout!;
  const common = join(run.source, '.git');
  const reg = join(common, 'worktrees', copy.split(/[\\/]/).at(-1)!);
  const repo = store(common, copy, reg);
  const head = run.git(copy, 'rev-parse', 'HEAD');
  const branch = run.git(copy, 'branch', '--show-current');
  const first = await filesAt(repo, head);
  const next = await filesAt(repo, run.copies[0].snapshot.commit);
  const journal = join(reg, 'uuli-update');
  const kept = join(run.source, '..', 'journal' + run.id);
  let calls = 0;
  await assert.rejects(
    applyUpdate(
      repo,
      {
        operation: 'merge',
        branch,
        head,
        tip: run.copies[0].snapshot.commit,
        files: [
          {
            path: 'src/search.ts',
            before: first.get('src/search.ts')!,
            after: next.get('src/search.ts')!
          }
        ]
      },
      await files.readFile(join(reg, 'index')),
      indexBytes([...next].map(([path, entry]) => ({ ...entry, path, stage: 0 }))),
      {
        valid: () => true,
        current: async () => {
          // The second check runs after the files moved and before the branch does.
          if (++calls === 2) {
            await files.cp(journal, kept, { recursive: true });
            throw Error('stop');
          }
        }
      }
    )
  );
  await files.cp(kept, journal, { recursive: true });
  writeFileSync(join(copy, 'src/search.ts'), 'search\n');
  const plan = JSON.parse(readFileSync(join(journal, 'plan.json'), 'utf8'));
  mkdirSync(join(copy, '.uuli-' + plan.id));
  writeFileSync(join(copy, '.uuli-' + plan.id, 'b0'), 'base\n');
  writeFileSync(join(copy, 'src/notes.ts'), 'my edit\n');

  let now = await run.review();
  assert.equal(now.state, 'interrupted');
  assert.deepEqual(now.edited, ['src/notes.ts']);
  for (const action of ['resume', 'undo']) {
    const refused = await run.act({ action });
    assert.equal(refused.ok, false);
    assert.match(refused.message, /src\/notes\.ts/);
  }
  const [tree] = await reviewChatTrees([failed.child_chat_id!], () => false);
  assert.ok('reason' in tree);
  // Running the step again waits for the person too.
  await run.act({ action: 'retry' });
  const waiting = await run.settled();
  assert.equal(waiting.receipt?.error?.code, 'git_merge_interrupted');
  assert.equal(JSON.stringify(waiting.receipt).includes('src/notes.ts'), false);
  assert.equal(readFileSync(join(copy, 'src/notes.ts'), 'utf8'), 'my edit\n');
  renameSync(join(copy, 'src/notes.ts'), join(run.source, '..', 'saved' + run.id));
  writeFileSync(join(copy, 'src/notes.ts'), 'base\n');
  now = await run.review();
  assert.deepEqual(now.edited, []);
  // Resuming waits too when a worker's branch is no longer the one selected.
  const { branch: worker, commit } = run.copies[0].snapshot;
  run.git(run.source, 'update-ref', 'refs/heads/' + worker, head);
  assert.deepEqual((await run.review()).moved, ['first']);
  assert.equal((await run.act({ action: 'resume' })).stale, true);
  assert.equal(run.git(copy, 'rev-parse', 'HEAD'), head);
  run.git(run.source, 'update-ref', 'refs/heads/' + worker, commit);
  assert.deepEqual(await run.act({ action: 'resume' }), { ok: true, continued: true });
  assert.equal((await run.settled()).status, 'completed');
  assert.equal(run.git(copy, 'status', '--porcelain'), '');
  assert.equal(readFileSync(join(copy, 'b.txt'), 'utf8'), 'b\n');
});

test('private teams and unknown steps never open a merge review', async () => {
  const t = await team({ 'a.txt': 'base\n' }, { 'a.txt': 'first\n' }, { 'a.txt': 'search\n' });
  await t.settled();
  assert.ok(await t.review());
  await mem.setSetting('access', { ...access, privateMode: true });
  await assert.rejects(t.read(), { status: 409 });
  assert.equal((await t.act({ action: 'undo' })).ok, false);
  await mem.setSetting('access', access);
  await mem.db.query('update chats set title_private=true where id=$1', [t.parent]);
  assert.equal(await t.review(), null);
  const url = new URL('http://localhost/api/agents/merge?task=missing');
  assert.equal((await (await GET({ url } as Parameters<typeof GET>[0])).json()).review, null);
  await assert.rejects(t.act({ action: 'choose', path: 'a.txt', side: 'both', hash: null }), {
    status: 400
  });
});

test('cleanup names the edits that exist only in this copy and keeps them by default', async () => {
  const t = await team({ 'a.txt': 'base\n' }, { 'a.txt': 'first\n' }, { 'b.txt': 'b\n' });
  await t.settled();
  await mem.db.query("update workflow_runs set status='completed' where id=$1", [t.id]);
  const { chat, folder } = t.copies[0];
  writeFileSync(join(folder, 'a.txt'), 'only here\n');
  const [tree] = await reviewChatTrees([chat], () => false);
  assert.ok('token' in tree);
  assert.equal(tree.dirty, true);
  assert.deepEqual(tree.edited, ['a.txt']);
  const lock = join(t.source, '.git', 'refs', 'heads', ...t.copies[0].snapshot.branch.split('/'));
  writeFileSync(lock + '.lock', '');
  const held = await cleanChatTree([chat], tree.name, 'permanent', tree.deleteToken, () => false);
  assert.equal(held.ok, false);
  assert.equal(readFileSync(join(folder, 'a.txt'), 'utf8'), 'only here\n');
  rmSync(lock + '.lock');
  const [again] = await reviewChatTrees([chat], () => false);
  assert.ok('token' in again);
  const gone = await cleanChatTree([chat], again.name, 'permanent', again.deleteToken, () => false);
  assert.equal(gone.ok, true);
  assert.equal(existsSync(folder), false);
  assert.equal(
    t.git(t.source, 'rev-parse', t.copies[0].snapshot.branch),
    t.copies[0].snapshot.commit
  );
  assert.equal(sessionOf(chat), null);
});

test('the review says who changed a file and moves on only after a choice', () => {
  const file = (path: string, rest = {}) => ({
    path,
    kind: 'both' as const,
    own: true,
    choice: null,
    edited: false,
    hash: null,
    ...rest
  });
  const review = (files: ReturnType<typeof file>[]) =>
    ({ files }) as unknown as Parameters<typeof nextFile>[0];
  assert.match(conflictWords(file('a.ts'), 'search'), /^You and “search” both changed a\.ts\./);
  assert.match(conflictWords(file('a.ts', { own: false })), /^Work already merged here and the/);
  assert.equal(choiceLabel(file('a.ts'), 'mine'), 'Keep mine');
  assert.equal(choiceLabel(file('a.ts', { own: false }), 'mine'), 'Keep current');
  assert.equal(choiceLabel(file('a.ts', { kind: 'deleted-there' }), 'worker'), 'Delete the file');
  const files = [file('a'), file('b', { choice: 'mine' }), file('c')];
  assert.equal(nextFile(review(files)), 'a');
  assert.equal(nextFile(review(files), 'a'), 'a');
  assert.equal(nextFile(review([file('a', { choice: 'mine' }), ...files.slice(1)]), 'a'), 'c');
  assert.equal(nextFile(review([files[1]]), 'b'), 'b');
  assert.equal(names(['a', 'b']), 'a and b');
  assert.equal(names(['a', 'b', 'c'], 130), 'a, b and 128 more');
});
