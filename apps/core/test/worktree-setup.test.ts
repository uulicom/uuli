import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  writeFileSync,
  existsSync,
  realpathSync,
  readFileSync,
  renameSync
} from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
const home = realpathSync(join(useThrowawayHome('worktree-setup', { scan: true }), 'home'));
const mac = await import('#lib/server/live/mac-command.ts');
mock.module('#lib/server/live/mac-command.ts', {
  exports: {
    ...mac,
    macCommandsAvailable: () => true,
    macCommandEnv: () => ({ HOME: home, PATH: '/usr/bin:/bin' })
  }
});
const { validCheckoutSetup, saveDefaults, folderKey, developerIdentity } =
  await import('#lib/server/folder-defaults.ts');
const { createFolder } = await import('#lib/server/chat-folders.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { startSession, stopSession } = await import('#lib/server/live/session.ts');
const { trustedDocument, writeFile } = await import('#lib/server/live/writes.ts');
const { beginWork, branchChoices, mergedTrees } = await import('#lib/server/live/worktree.ts');
const { memory } = await import('@uuli/memory');
const access = {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent: { cli: 'claude' as const },
  liveReads: true,
  liveWrites: true
};
const setup = {
  links: ['models/assets'],
  cargoTarget: 'target',
  command: 'printf %s "$CARGO_TARGET_DIR" > setup.log'
};
async function fixture(name: string) {
  const mem = await memory();
  await mem.setSetting('access', access);
  const folder = (await createFolder(name))!;
  const project = join(home, name);
  mkdirSync(join(project, 'models', 'assets'), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', project, '-c', 'core.hooksPath=/dev/null', ...args], {
      encoding: 'utf8'
    }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Wren');
  git('config', 'user.email', 'wren@example.invalid');
  writeFileSync(join(project, '.gitignore'), 'models/assets\ntarget/\nsetup.log\n');
  git('add', '.gitignore');
  git('commit', '-m', 'Start');
  const chat = (await createChat({ folder: folder.id })).id;
  return { chat, folder, project, git, mem };
}
test('folder setup validates paths and limits managed auto-save to documentation', async () => {
  assert.ok(validCheckoutSetup(setup));
  assert.ok(!validCheckoutSetup({ ...setup, links: ['models', 'models/assets'] }));
  assert.ok(!validCheckoutSetup({ ...setup, cargoTarget: '../target' }));
  for (const path of ['../assets', '/tmp', 'nested/.git', 'a/./b', 'a//b', 'folder/.vscode', '~/'])
    assert.ok(!validCheckoutSetup({ ...setup, links: [path] }));
  for (const path of ['docs/one.md', 'CLAUDE.md', 'a/CLAUDE.md']) assert.ok(trustedDocument(path));
  for (const path of [
    '.github/workflows/CLAUDE.md',
    'docs/.vscode/CLAUDE.md',
    'docs/tool.sh',
    'AGENTS.md',
    'docs/AGENTS.md',
    'docs/../CLAUDE.md'
  ])
    assert.ok(!trustedDocument(path));
  const { chat, folder, project } = await fixture('Harbor');
  await assert.rejects(
    saveDefaults(folder.id, { project: '~/Harbor', isolated: true, checkoutSetup: setup })
  );
  await saveDefaults(folder.id, { project: '~/Harbor', checkoutSetup: { links: [], docs: true } });
  assert.ok(startSession(chat, project, access).ok);
  const turn = openTurn({
    agent: access.agent,
    access,
    chat,
    question: 'Write docs',
    firstLine: 1,
    now: new Date()
  })!;
  try {
    await writeFile(turn, join(project, 'CLAUDE.md'), 'Check the tides.');
    assert.equal(readFileSync(join(project, 'CLAUDE.md'), 'utf8'), 'Check the tides.');
    await writeFile(turn, join(project, 'AGENTS.md'), 'Review me.');
    assert.ok(!existsSync(join(project, 'AGENTS.md')));
    await saveDefaults(folder.id, { project: '~/Harbor' });
    await writeFile(turn, join(project, 'lib/CLAUDE.md'), 'Wait for review.');
    assert.ok(!existsSync(join(project, 'lib/CLAUDE.md')));
  } finally {
    closeTurn(turn);
    stopSession(chat);
  }
});

test(
  'a selected tip is pinned, setup is local, and cleanup rechecks every reviewed worktree',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { chat, folder, project, git, mem } = await fixture('Orchard');
    const identity = developerIdentity(folder.id, project);
    await mem.setSetting(folderKey(folder.id), {
      project,
      isolated: true,
      checkoutSetup: { ...setup, identity },
      developer: { scope: 'folder', identity, connections: [] }
    });
    git('branch', 'feature/pear');
    const selected = (await branchChoices(project)).find((r) => r.ref.endsWith('/feature/pear'))!;
    assert.ok(selected);
    assert.ok(!(await beginWork(chat, project, 'branch', selected.ref + '@' + 'e'.repeat(40))).ok);
    const result = await beginWork(chat, project, 'branch', selected.ref + '@' + selected.sha);
    assert.ok(result.ok, result.ok ? '' : result.message);
    const tree = result.session.worktree!;
    assert.equal(tree.initial, selected.sha);
    assert.equal(tree.baseRef, 'feature/pear');
    assert.equal(realpathSync(join(tree.folder, 'models/assets')), join(project, 'models/assets'));
    assert.equal(readFileSync(join(tree.folder, 'setup.log'), 'utf8'), join(project, 'target'));
    assert.equal(tree.cargoTarget, join(project, 'target'));
    assert.deepEqual((await mergedTrees(project, () => false)).ready, []);
    stopSession(chat);
    const { ready } = await mergedTrees(project, () => false);
    assert.equal(ready.length, 1);
    const trash = async (paths: string[]) => {
      renameSync(paths[0], join(home, 'Trash'));
      return [join(home, 'Trash')];
    };
    const tokens = ready.map((r) => r.token);
    writeFileSync(join(tree.folder, 'edit'), 'unreviewed');
    assert.equal((await mergedTrees(project, () => false, tokens, trash)).moved, 0);
    assert.ok(existsSync(tree.folder));
    renameSync(join(tree.folder, 'edit'), join(home, 'saved'));
    const refreshed = await mergedTrees(project, () => false);
    assert.equal(
      (
        await mergedTrees(
          project,
          () => false,
          refreshed.ready.map((r) => r.token),
          trash
        )
      ).moved,
      1
    );
    assert.ok(!existsSync(tree.folder));
    assert.ok(existsSync(join(project, 'models/assets')));
  }
);

test(
  'setup leaves linked sources, tracked destinations and unmerged work intact',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { chat, folder, project, git, mem } = await fixture('Park');
    const { symlinkSync } = await import('node:fs');
    const identity = developerIdentity(folder.id, project);
    const grant = {
      project,
      isolated: true,
      developer: { scope: 'folder', identity, connections: [] }
    };
    const configure = (links: string[]) =>
      mem.setSetting(folderKey(folder.id), {
        ...grant,
        checkoutSetup: { ...setup, links, identity }
      });
    await configure(['models/assets']);
    renameSync(join(project, 'models', 'assets'), join(project, 'shared'));
    symlinkSync(join(project, 'shared'), join(project, 'models', 'assets'));
    assert.ok(!(await beginWork(chat, project, 'local')).ok);
    await configure(['shared']);
    assert.ok(!(await beginWork(chat, project, 'local')).ok);
    const bypass = await beginWork(chat, project, 'local', undefined, false);
    assert.ok(bypass.ok);
    assert.ok(!existsSync(join(bypass.session.folder, 'setup.log')));
    writeFileSync(join(bypass.session.folder, 'map.md'), 'Not merged');
    git('-C', bypass.session.folder, 'add', 'map.md');
    git('-C', bypass.session.folder, 'commit', '-m', 'Keep separate');
    stopSession(chat);
    const result = await mergedTrees(project, () => false);
    assert.ok(!result.ready.some((row) => bypass.session.folder.endsWith('/' + row.name)));
  }
);
