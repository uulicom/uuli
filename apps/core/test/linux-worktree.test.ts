import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';

const root = realpathSync(useThrowawayHome('linux-project', { scan: true, tmp: true }));
const home = join(root, 'home');
const { linuxWorktreeAvailable, linuxWorktreeCommand } = await import('@uuli/platform');
const {
  beginWork,
  reviewRemoval,
  removeWorktree,
  branchChoices,
  snapshotWorktreeTree,
  diffWorktreeTrees,
  inspectProjectGit
} = await import('#lib/server/live/worktree.ts');
const { stopSession } = await import('#lib/server/live/session.ts');
const { boxMissing } = await import('#lib/server/live/box.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { memory } = await import('@uuli/memory');
const linux = { skip: process.platform !== 'linux' };

async function project(name: string) {
  const repo = join(home, name);
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-C', repo, '-c', 'core.hooksPath=/dev/null', ...args], {
      env: { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8'
    }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Orchard');
  git('config', 'user.email', 'grower@example.invalid');
  writeFileSync(join(repo, 'fruit.txt'), 'apples\n');
  git('add', 'fruit.txt');
  git('commit', '-qm', 'Start');
  await (
    await memory()
  ).setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'codex' },
    liveReads: true,
    liveWrites: true
  });
  const chat = (await createChat({})).id;
  return { repo, chat, git };
}

test(
  'Linux isolated edits use a local branch without enabling commands or project hooks',
  linux,
  async (t) => {
    assert.ok(boxMissing());
    if (!linuxWorktreeAvailable()) return t.skip('No system Git or Python');
    const { repo, chat, git } = await project('Orchard crew');
    const ran = join(repo, 'ran-hook');
    writeFileSync(join(repo, '.git/hooks/post-checkout'), '#!/bin/sh\ntouch "' + ran + '"\n', {
      mode: 0o700
    });
    const sha = git('rev-parse', 'HEAD');
    const common = join(repo, '.git');
    const rows = await branchChoices(repo);
    if (!rows.length) {
      assert.equal((await beginWork(chat, repo, 'head')).ok, false);
      assert.equal(git('branch', '--list'), '* main');
      return t.skip('Kernel isolation unavailable, refused to start');
    }
    assert.equal(rows[0].sha, sha);
    assert.equal(
      (await beginWork(chat, repo, 'branch', 'refs/heads/main@' + 'a'.repeat(40))).ok,
      false
    );
    assert.equal(await inspectProjectGit(repo, common, ['checkout', 'main']), null);
    writeFileSync(join(repo, 'fruit.txt'), 'unsaved\n');
    for (const cleanup of ['permanent', 'trash'] as const) {
      const start = await beginWork(chat, repo, 'branch', 'refs/heads/main@' + sha);
      assert.ok(start.ok, start.ok ? undefined : start.message);
      const tree = start.session.worktree!;
      assert.equal(start.session.commandsFine, undefined);
      assert.equal(tree.initial, sha);
      assert.equal(existsSync(ran), false);
      assert.equal(readFileSync(join(tree.folder, 'fruit.txt'), 'utf8'), 'apples\n');
      assert.equal(
        linuxWorktreeCommand(tree, ['checkout', '--quiet', '-B', tree.branch, sha], 'create'),
        null
      );
      assert.equal(linuxWorktreeCommand(tree, ['worktree', 'remove', '--', repo], 'remove'), null);
      const before = await snapshotWorktreeTree(tree.folder);
      assert.ok(before);
      stopSession(chat);
      const resumed = await beginWork(chat, repo, 'resume', tree.branch);
      assert.ok(resumed.ok);
      const s = resumed.session;
      const old = await reviewRemoval(s);
      assert.ok('token' in old, JSON.stringify(old));
      writeFileSync(join(tree.folder, 'fruit.txt'), 'pears\n');
      const after = await snapshotWorktreeTree(tree.folder);
      assert.ok(after);
      const diff = await diffWorktreeTrees(tree.folder, before, after);
      assert.match(diff?.patch ?? '', /\+pears/);
      assert.equal(git('-C', tree.folder, 'diff', '--cached', '--name-only'), '');
      assert.equal((await removeWorktree(s, 'permanent', old.deleteToken, () => false)).ok, false);
      const review = await reviewRemoval(s);
      assert.ok('token' in review && review.dirty);
      const result = await removeWorktree(
        s,
        cleanup,
        cleanup === 'permanent' ? review.deleteToken : review.token,
        () => false,
        async (paths) => {
          const trash = join(root, 'qa-trash');
          assert.deepEqual(paths, [tree.folder]);
          renameSync(paths[0], trash);
          return [trash];
        }
      );
      assert.ok(result.ok, JSON.stringify(result));
      assert.equal('warning' in result, false);
      assert.equal(existsSync(tree.folder), false);
      assert.equal(git('rev-parse', tree.branch), sha);
      assert.equal(git('branch', '--show-current'), 'main');
      assert.equal(readFileSync(join(repo, 'fruit.txt'), 'utf8'), 'unsaved\n');
      assert.equal(git('worktree', 'list', '--porcelain').split('worktree ').length, 2);
    }
  }
);

test(
  'Linux refuses redirected worktree metadata without changing the project or link target',
  linux,
  async (t) => {
    if (!linuxWorktreeAvailable()) return t.skip('No system Git or Python');
    const { chat, repo, git } = await project('Plum');
    const outside = join(home, 'unrelated');
    mkdirSync(outside);
    symlinkSync(outside, join(repo, '.git/refs/heads/uuli'));
    assert.equal((await beginWork(chat, repo, 'local')).ok, false);
    assert.equal(git('branch', '--show-current'), 'main');
    assert.equal((await import('node:fs')).readdirSync(outside).length, 0);
  }
);
