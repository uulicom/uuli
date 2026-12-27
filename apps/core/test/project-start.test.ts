import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(
  join(useThrowawayHome('project-start', { scan: true, closeMemory: true }), 'home')
);
process.env.UULI_SCAN_HOME = home;
const { memory } = await import('@uuli/memory');
const { startProject } = await import('#lib/server/project-start.ts');
const { saveDefaults, projectKey, isolationKey } = await import('#lib/server/folder-defaults.ts');
const { registeredProject } = await import('#lib/server/projects.ts');
const { createFolder } = await import('#lib/server/chat-folders.ts');
const { createChat } = await import('#lib/server/chats.ts');
const mem = await memory();
const access = { liveReads: true, liveWrites: true, aiReadsText: true, folders: [], sources: {} };
await mem.setSetting('access', access);
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'core.hooksPath=/dev/null', ...args], {
    encoding: 'utf8'
  }).trim();

for (const [name, kind] of [
  ['Uuli/Projects/new-garden', 'create'],
  ['Empty folder', 'initialize'],
  ['Fresh repo', 'commit']
]) {
  test('review then ' + kind + ' gives new chats an isolated starting commit', async () => {
    const path = '~/' + name;
    const dir = join(home, name);
    if (kind !== 'create') mkdirSync(dir);
    if (kind === 'commit') {
      git(dir, 'init', '-b', 'garden');
      writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', {
        mode: 0o755
      });
    }
    const plan = await startProject(path);
    assert.ok('revision' in plan, JSON.stringify(plan));
    assert.equal(plan.kind, kind);
    assert.equal(existsSync(dir), kind !== 'create');
    assert.equal(existsSync(join(dir, '.git')), kind === 'commit');
    assert.equal(await registeredProject(path), false);
    assert.deepEqual(await startProject(path, plan.revision), { ready: true });
    assert.equal(await registeredProject(path), true);
    assert.equal(git(dir, 'branch', '--show-current'), kind === 'commit' ? 'garden' : 'main');
    assert.equal(git(dir, 'rev-list', '--count', 'HEAD'), '1');
    assert.equal(git(dir, 'ls-tree', 'HEAD'), '');
    assert.deepEqual(await startProject(path), { ready: true });
    assert.ok('problem' in (await startProject(path, plan.revision)));
    const folder = (await createFolder('Garden ' + kind))!;
    await saveDefaults(folder.id, { project: path, isolated: true });
    const chat = await createChat({ folder: folder.id });
    assert.equal(await mem.getSetting(projectKey(chat.id)), path);
    assert.equal(await mem.getSetting(isolationKey(chat.id)), true);
    const copy = join(home, 'copy-' + kind);
    git(dir, 'worktree', 'add', '-b', 'uuli/test', copy, 'HEAD');
    assert.equal(git(copy, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'HEAD'));
  });
}

test('stale approval, existing files, staged work and private mode stay untouched', async () => {
  const dir = join(home, 'waiting');
  mkdirSync(dir);
  const plan = await startProject(dir);
  assert.ok('revision' in plan);
  await mem.setSetting('access', { ...access, privateMode: true });
  assert.ok('problem' in (await startProject(dir, plan.revision)));
  await mem.setSetting('access', access);
  writeFileSync(join(dir, 'mine.txt'), 'preserve');
  assert.ok('problem' in (await startProject(dir, plan.revision)));
  assert.ok('problem' in (await startProject(dir)));
  assert.ok(!existsSync(join(dir, '.git')));
  git(dir, 'init', '-b', 'keep');
  git(dir, 'add', 'mine.txt');
  const before = readFileSync(join(dir, '.git', 'index'));
  assert.ok('problem' in (await startProject(dir)));
  assert.deepEqual(readFileSync(join(dir, '.git', 'index')), before);
  assert.equal(git(dir, 'show', ':mine.txt'), 'preserve');
  assert.ok(!existsSync(join(dir, '.git', 'refs/heads/keep')));
});

test('reject hidden, nested, outside, traversal and linked locations', async () => {
  const parent = join(home, 'parent');
  mkdirSync(parent);
  git(parent, 'init', '-b', 'test');
  for (const path of [
    '~/parent/child',
    '~/parent/.git/sub',
    '~/.ssh/demo',
    join(home, '..', 'elsewhere'),
    '~/one/../two',
    home
  ]) {
    assert.ok('problem' in (await startProject(path)), path);
  }
  symlinkSync(parent, join(home, 'shortcut'), 'junction');
  assert.ok('problem' in (await startProject('~/shortcut/new')));
  assert.ok(!existsSync(join(parent, 'new')));
});
