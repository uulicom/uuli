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
const { startSession, stopSession, sessionOf } = await import('#lib/server/live/session.ts');
const { trustedDocument, writeFile } = await import('#lib/server/live/writes.ts');
const { preferredBase, beginWork, branchChoices, mergedTrees } =
  await import('#lib/server/live/worktree.ts');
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
test(
  'the newest descendant wins for local main and the last fetched tip',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { git, chat, project } = await fixture('Sail');
    const origin = 'refs/remotes/origin/main';
    git('update-ref', origin, 'HEAD');
    git('commit', '--allow-empty', '-m', 'Ahead');
    git('pack-refs', '--all');
    const tips: { local?: string; main?: string } = {};
    const base = await preferredBase(project, access, tips);
    assert.equal(base, 'local');
    const made = await beginWork(chat, project, base);
    assert.ok(made.ok);
    assert.equal(made.session.worktree?.initial, git('rev-parse', 'HEAD'));
    assert.equal(tips.local, git('rev-parse', 'HEAD').slice(0, 10));
    assert.equal(tips.main, git('rev-parse', origin).slice(0, 10));
    stopSession(chat);
    git('update-ref', origin, git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD^', '-m', 'Diverged'));
    assert.equal(await preferredBase(project, access), 'main');
  }
);

test('worktree setup offers fixed package commands and Cargo without running scripts', async () => {
  const { suggestedSetup } = await import('#lib/server/live/development.ts');
  const { project, mem } = await fixture('Pine');
  assert.deepEqual(await suggestedSetup(project), { command: undefined, cargoTarget: undefined });
  writeFileSync(join(project, 'Cargo.toml'), '[package]');
  writeFileSync(
    join(project, 'package.json'),
    '{"packageManager":"mytool@1","scripts":{"install":"echo bad"}}'
  );
  writeFileSync(join(project, 'package-lock.json'), '{}');
  assert.deepEqual(await suggestedSetup(project), { command: 'npm ci', cargoTarget: 'target' });
  for (const manager of ['pnpm', 'bun', 'yarn']) {
    writeFileSync(
      join(project, 'package.json'),
      JSON.stringify({ packageManager: manager + '@1' })
    );
    assert.deepEqual(await suggestedSetup(project), {
      command: manager + ' install',
      cargoTarget: 'target'
    });
  }
  await mem.setSetting('access', { ...access, privateMode: true });
  assert.deepEqual(await suggestedSetup(project), {});
});

test(
  'the manager lists chat links, size and changes and never follows a sibling link',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { worktreeDetails, worktreeList, worktreeTool } =
      await import('#lib/server/live/worktree-tools.ts');
    const { symlinkSync } = await import('node:fs');
    const { chat, project } = await fixture('Falcon');
    const made = await beginWork(chat, project, 'local');
    assert.ok(made.ok);
    const tree = made.session.worktree!;
    const name = tree.folder.split('/').at(-1)!;
    symlinkSync(project, join(home, 'Uuli Worktrees', 'other'));
    mkdirSync(join(home, 'Uuli Worktrees', 'unknown'));
    const rows = await worktreeList();
    assert.deepEqual(
      rows.find((r) => r.name === name),
      { chat, name, session: made.session.id }
    );
    assert.ok(!rows.some((r) => r.name === 'other'));
    assert.ok(rows.some((r) => r.name === 'unknown' && !r.chat));
    assert.equal((await worktreeDetails('../Falcon', chat)).ok, false);
    assert.equal((await worktreeDetails('other', chat)).ok, false);
    assert.equal((await worktreeTool(tree, 'Unknown')).ok, false);
    const status = await worktreeDetails(name, chat);
    assert.equal(status.dirty, false);
    assert.equal(status.branch, tree.branch);
    assert.ok(status.bytes && status.bytes > 0);
    writeFileSync(join(tree.folder, 'sample.txt'), 'Changed');
    assert.equal((await worktreeDetails(name, chat)).dirty, true);
    stopSession(chat);
    assert.equal((await worktreeDetails(name, chat)).session, null);
  }
);

test(
  'pass snapshots isolate staged work and compare uncommitted and untracked edits',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { snapshotWorktreeTree: snapshot, diffWorktreeTrees: diff } =
      await import('#lib/server/live/worktree.ts');
    const { project, git, mem } = await fixture('Passes');
    const put = (name: string, value: string) => writeFileSync(join(project, name), value);
    put('gone.txt', 'removed');
    put('staged.txt', 'staged');
    git('add', 'gone.txt');
    git('config', 'filter.example.required', 'true');
    git('config', 'filter.example.clean', 'false');
    put('.gitattributes', 'new.txt filter=example\n');
    git('add', 'staged.txt');
    const index = () => readFileSync(join(project, '.git', 'index'));
    const original = index();
    put('staged.txt', 'unstaged');
    put('new.txt', 'first');
    const before = await snapshot(project);
    assert.ok(before);
    renameSync(join(project, 'gone.txt'), join(home, 'gone.txt'));
    put('new.txt', 'second');
    put('another file.txt', 'new');
    put('.env', 'excluded');
    put('models/.env.local', 'excluded');
    put('models/credential.pem', 'excluded');
    put('.gitignore', 'other');
    const after = await snapshot(project);
    assert.ok(after);
    const change = await diff(project, before, after);
    assert.ok(change);
    assert.deepEqual(change.files, ['.gitignore', 'another file.txt', 'gone.txt', 'new.txt']);
    assert.match(change.patch, /\+second/);
    assert.match(change.patch, /-removed/);
    assert.equal(git('show', after + ':staged.txt'), 'unstaged');
    assert.doesNotMatch(git('ls-tree', '-r', after), /\.env|credential/);
    assert.doesNotMatch(change.patch, /excluded|staged.txt/);
    assert.equal((await diff(project, before, after, 12))?.truncated, true);
    put('large.txt', 'first hunk\n' + 'a'.repeat(600000) + 'tail');
    const large = await snapshot(project);
    assert.ok(large);
    const bounded = await diff(project, after, large);
    assert.ok(bounded?.truncated);
    assert.equal(bounded.patch.length, 16000);
    assert.match(bounded.patch, /diff --git a\/large.txt/);
    assert.match(bounded.patch, /first hunk/);
    assert.doesNotMatch(bounded.patch, /tail/);
    assert.deepEqual(index(), original);
    assert.equal(readFileSync(join(project, 'staged.txt'), 'utf8'), 'unstaged');
    assert.equal(await diff(project, '--bad', after), undefined);
    assert.equal(await snapshot(join(project, 'models')), undefined);
    await mem.setSetting('access', { ...access, titlesOnly: [project] });
    assert.equal(await snapshot(project), undefined);
    assert.equal(await diff(project, before, after), undefined);
  }
);

test(
  'pass snapshots use the linked checkout index and leave both indexes intact',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { snapshotWorktreeTree: snapshot, diffWorktreeTrees: diff } =
      await import('#lib/server/live/worktree.ts');
    const { project, git, chat } = await fixture('LinkedPasses');
    const made = await beginWork(chat, project, 'local');
    assert.ok(made.ok);
    try {
      const folder = made.session.folder;
      const file = join(folder, 'draft.txt');
      writeFileSync(file, 'first');
      git('-C', folder, 'add', 'draft.txt');
      const linked = git('-C', folder, 'rev-parse', '--absolute-git-dir');
      const indexes = () =>
        [join(project, '.git'), linked].map((dir) => readFileSync(join(dir, 'index')));
      const original = indexes();
      const before = await snapshot(folder);
      assert.ok(before);
      writeFileSync(file, 'next');
      const after = await snapshot(folder);
      assert.ok(after);
      const change = await diff(folder, before, after);
      assert.ok(change);
      assert.deepEqual(change.files, ['draft.txt']);
      assert.match(change.patch, /-first/);
      assert.match(change.patch, /\+next/);
      assert.deepEqual(indexes(), original);
    } finally {
      stopSession(chat);
    }
  }
);

test(
  'bringing edits pins the project, branch, commit and reviewed files without touching the original',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { reviewCheckout } = await import('#lib/server/live/worktree.ts');
    const { chat, folder, project, git, mem } = await fixture('Bayside');
    const file = join(project, 'hello.txt');
    writeFileSync(file, 'hello');
    git('add', 'hello.txt');
    git('commit', '-m', 'Hello');
    const sha = git('rev-parse', 'HEAD');
    git('branch', 'other');
    writeFileSync(file, 'staged');
    git('add', 'hello.txt');
    writeFileSync(file, 'working');
    mkdirSync(join(project, 'src'));
    writeFileSync(join(project, 'src', 'new.txt'), 'new');
    writeFileSync(join(project, 'unselected.txt'), 'unselected');
    writeFileSync(join(project, '.env.local'), 'fiction');
    writeFileSync(join(project, 'setup.log'), 'ignored');
    writeFileSync(join(project, 'data.txt'), 'token=madeup-example');
    writeFileSync(join(project, 'picture.bin'), Buffer.from([0, 1, 2]));
    writeFileSync(join(project, 'notes.txt'), 'token=madeup-example');
    writeFileSync(join(project, 'package.json'), '{"scripts":{"start":"anything"}}');
    const { symlinkSync, linkSync } = await import('node:fs');
    symlinkSync(file, join(project, 'link.txt'));
    linkSync(join(project, 'data.txt'), join(project, 'hardlink.txt'));
    const identity = developerIdentity(folder.id, project);
    await mem.setSetting(folderKey(folder.id), {
      project,
      isolated: true,
      checkoutSetup: { ...setup, identity },
      developer: { scope: 'folder', identity, connections: [] }
    });
    const review = await reviewCheckout(chat, project);
    assert.ok(review);
    assert.equal(review.branch, 'main');
    assert.equal(review.sha, sha);
    assert.deepEqual(review.files.map((f) => f.name).sort(), [
      'hello.txt',
      'src/new.txt',
      'unselected.txt'
    ]);
    assert.ok(review.skipped >= 5);
    assert.equal(JSON.stringify(review).includes('fiction'), false);
    const start = (files: string[], token = review.token) =>
      beginWork(chat, project, 'head', undefined, true, undefined, [], { token, files });
    for (const disallowed of [
      '.env.local',
      'setup.log',
      'missing.txt',
      '../outside',
      'link.txt',
      'hardlink.txt',
      'picture.bin'
    ]) {
      assert.equal((await start([disallowed])).ok, false);
    }
    writeFileSync(file, 'changed');
    assert.equal((await start(['hello.txt'])).ok, false);
    writeFileSync(file, 'working');
    git('symbolic-ref', 'HEAD', 'refs/heads/other');
    assert.equal((await start(['hello.txt'])).ok, false);
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    const previous = git('status', '--porcelain=v1', '--untracked-files=all');
    const result = await start(['hello.txt', 'src/new.txt']);
    assert.ok(result.ok, result.ok ? '' : result.message);
    const tree = result.session.worktree!;
    assert.equal(readFileSync(join(tree.folder, 'hello.txt'), 'utf8'), 'working');
    assert.equal(readFileSync(join(tree.folder, 'src', 'new.txt'), 'utf8'), 'new');
    for (const name of [
      '.env.local',
      'setup.log',
      'link.txt',
      'picture.bin',
      'unselected.txt',
      'models/assets'
    ])
      assert.equal(existsSync(join(tree.folder, name)), false);
    assert.equal(git('show', ':hello.txt'), 'staged');
    assert.equal(readFileSync(file, 'utf8'), 'working');
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), previous);
    stopSession(chat);
    const resume = await reviewCheckout(chat, project, tree.branch);
    assert.ok(resume);
    assert.equal(resume.sha, sha);
    assert.equal(resume.branch, tree.branch);
    assert.deepEqual(resume.files, []);
    const again = await beginWork(chat, project, 'resume', tree.branch, false, undefined, [], {
      token: resume.token,
      files: []
    });
    assert.ok(again.ok);
    assert.equal(again.session.folder, tree.folder);
    stopSession(chat);
    await mem.setSetting('access', { ...access, titlesOnly: [project] });
    assert.equal((await start(['hello.txt'])).ok, false);
    assert.deepEqual((await reviewCheckout(chat, project))?.files, []);
    await mem.setSetting('access', access);
  }
);

test('the desktop work route reviews only the linked project, then resumes exactly its saved working copy', async (t) => {
  const { worktreeMissing } = await import('#lib/server/live/worktree.ts');
  if (worktreeMissing()) return t.skip('Isolated Git is unavailable on this host');
  const { POST } = await import('../src/routes/api/chats/[id]/work/+server.ts');
  const { projectKey } = await import('#lib/server/folder-defaults.ts');
  const { chat, project, git, mem } = await fixture('Darling');
  const source = join(home, 'Garden');
  git('worktree', 'add', '-q', '-b', 'garden/planting', '--', source);
  await mem.setSetting(projectKey(chat), source);
  writeFileSync(join(source, 'index.html'), '<h1>Ready</h1>');
  const send = async (body: Record<string, unknown>) =>
    POST({
      params: { id: chat },
      request: new Request('http://localhost/api/chats/' + chat + '/work', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
  await assert.rejects(send({ reviewChanges: project }), { status: 400 });
  const response = await send({ reviewChanges: source });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { review } = await response.json();
  assert.equal(review.branch, 'garden/planting');
  assert.deepEqual(
    review.files.map((f: { name: string }) => f.name),
    ['index.html']
  );
  const next = {
    start: source,
    checkout: 'head',
    continuation: { token: review.token, files: ['index.html'] }
  };
  await assert.rejects(send({ ...next, checkout: 'current' }), { status: 400 });
  const result = await (await send(next)).json();
  assert.ok(result.ok, result.message);
  const session = result.view.session;
  assert.ok(session.isolated);
  assert.equal(session.commandsFine, false);
  assert.equal(session.commitsFine, null);
  assert.equal(session.files.length, 0);
  assert.equal(readFileSync(join(session.absolutePath, 'index.html'), 'utf8'), '<h1>Ready</h1>');
  stopSession(chat);
  const branch = git('-C', session.absolutePath, 'branch', '--show-current');
  const resume = (await (await send({ reviewChanges: source, resumeBranch: branch })).json())
    .review;
  assert.equal(resume.branch, branch);
  const reopen = {
    start: source,
    checkout: 'resume',
    resumeBranch: branch,
    continuation: { token: resume.token, files: [] }
  };
  git('-C', session.absolutePath, 'commit', '--allow-empty', '-qm', 'newer');
  assert.equal((await (await send(reopen)).json()).ok, false);
  const fresh = (await (await send({ reviewChanges: source, resumeBranch: branch })).json()).review;
  const reopened = await (
    await send({ ...reopen, continuation: { token: fresh.token, files: [] } })
  ).json();
  assert.equal(reopened.view.session.absolutePath, session.absolutePath);
  stopSession(chat);
  const moved = join(home, 'temporarily-moved');
  renameSync(session.absolutePath, moved);
  const missingCopy = await (await send(reopen)).json();
  assert.ok(!missingCopy.ok && missingCopy.view.project.resumeUnavailable);
  assert.equal(readFileSync(join(moved, 'index.html'), 'utf8'), '<h1>Ready</h1>');
  renameSync(moved, session.absolutePath);
  const restored = await (await send({ reviewChanges: source, resumeBranch: branch })).json();
  assert.equal(restored.review.branch, branch);
  git('-C', session.absolutePath, 'switch', '-qc', 'different');
  const stale = await (await send(reopen)).json();
  assert.ok(!stale.ok && stale.view.project.resumeUnavailable);
  assert.equal(stale.view.project.resume, null);
});

test('new copies skip indexing alongside a resumable legacy checkout with local edits', async () => {
  const { treeKey } = await import('#lib/server/folder-defaults.ts');
  const { worktreeList, worktreeDetails } = await import('#lib/server/live/worktree-tools.ts');
  const { linked, reviewRemoval } = await import('#lib/server/live/worktree.ts');
  const { chat, project, git, mem } = await fixture('Legacy');
  const name = 'Legacy-0123456789ab';
  const root = join(home, 'Uuli Worktrees');
  const folder = join(root, name);
  const branch = 'uuli/' + name;
  git('worktree', 'add', '--quiet', '-b', branch, folder, 'HEAD');
  const old = { folder, branch, source: project, common: join(project, '.git') };
  const marker = readFileSync(join(folder, '.git'), 'utf8');
  writeFileSync(join(folder, 'notes.txt'), 'unfinished');
  await mem.setSetting(treeKey(chat), old);
  const other = (await createChat({})).id;
  try {
    const made = await beginWork(other, project, 'head');
    assert.ok(made.ok, made.ok ? '' : made.message);
    const tree = made.session.worktree!;
    const slug = tree.branch.slice('uuli/'.length);
    assert.match(slug, /^Legacy-[a-f0-9]{12}$/);
    const expected =
      process.platform === 'darwin'
        ? slug + '.noindex'
        : process.platform === 'linux'
          ? '.' + slug
          : slug;
    assert.equal(tree.folder, join(root, expected));
    if (process.platform === 'linux') assert.ok(existsSync(join(root, '.nomedia')));
    assert.equal(git('-C', tree.folder, 'status', '--porcelain'), '');
    assert.ok(linked(tree));
    assert.ok(linked(old));
    assert.equal(readFileSync(join(folder, '.git'), 'utf8'), marker);
    assert.equal(existsSync(join(project, '.nomedia')), false);
    const rows = await worktreeList();
    assert.ok(rows.some((row) => row.name === name && row.chat === chat));
    assert.ok(rows.some((row) => row.name === expected && row.chat === other));
    assert.equal((await worktreeDetails(name, chat)).dirty, true);
    assert.equal((await worktreeDetails(expected, other)).dirty, false);
    assert.ok('token' in (await reviewRemoval(made.session)));
    stopSession(other);
    for (const [id, checkout] of [
      [chat, old],
      [other, tree]
    ] as const) {
      const resumed = await beginWork(id, project, 'resume', checkout.branch);
      assert.ok(resumed.ok);
      assert.equal(resumed.session.folder, checkout.folder);
      assert.ok('token' in (await reviewRemoval(resumed.session)));
      stopSession(id);
    }
    assert.equal(readFileSync(join(folder, 'notes.txt'), 'utf8'), 'unfinished');
    assert.equal(git('-C', folder, 'branch', '--show-current'), branch);
  } finally {
    stopSession(chat);
    stopSession(other);
  }
});

for (const action of ['folder', 'parent']) {
  test(
    'Settings can review a team checkout after deleting its ' + action,
    { skip: process.platform !== 'darwin' },
    async () => {
      const { provisionWorker } = await import('#lib/server/workflows/git-handoff.ts');
      const { deleteChat } = await import('#lib/server/chats.ts');
      const { deleteFolder } = await import('#lib/server/chat-folders.ts');
      const { chat, folder, project, git } = await fixture('Team-' + action);
      const child = (await createChat({ folder: folder.id, context: 'handoff:' + chat })).id;
      const session = await provisionWorker({
        chat: child,
        runId: crypto.randomUUID(),
        workerId: crypto.randomUUID(),
        project: { path: project, baseBranch: 'main' }
      });
      assert.ok(sessionOf(child));
      if (action === 'folder') assert.ok((await deleteFolder(folder.id, { chats: 'delete' })).ok);
      else await deleteChat(chat);
      assert.equal(sessionOf(child), null);
      assert.ok(existsSync(session.folder));
      const { ready } = await mergedTrees(project, () => false);
      assert.equal(ready.length, 1);
      const trash = async (paths: string[]) => {
        const dest = join(home, 'Trash-' + action);
        renameSync(paths[0], dest);
        return [dest];
      };
      assert.equal((await mergedTrees(project, () => false, [ready[0].token], trash)).moved, 1);
      assert.ok(!git('worktree', 'list', '--porcelain').includes(session.folder));
    }
  );
}

test(
  'retention rechecks expired copies and only trashes clean unused files',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { pruneWorktrees, reviewKept, retentionKey, retentionDays, worktreeList } =
      await import('#lib/server/live/worktree-tools.ts');
    const { archiveChats, unarchiveChats, deleteChats } =
      await import('#lib/server/chat-folders.ts');
    const { boxRunning } = await import('#lib/server/live/guard.ts');
    const { reviewChatTrees } = await import('#lib/server/live/worktree.ts');
    const { chat, project, mem } = await fixture('Retention');
    const made = await beginWork(chat, project, 'local');
    assert.ok(made.ok);
    const { folder } = made.session;
    const name = folder.split('/').at(-1)!;
    const stopOther = boxRunning(project);
    try {
      assert.ok('token' in (await reviewChatTrees([chat], () => false))[0]);
    } finally {
      stopOther();
    }
    const moved: string[] = [];
    const trash = async (paths: string[]) => {
      assert.equal(paths[0], folder);
      const dest = join(home, 'RetainedTrash');
      renameSync(folder, dest);
      moved.push(dest);
      return [dest];
    };
    const later = Date.now() + 8 * 86400000;
    assert.equal(await retentionDays(), 7);
    await archiveChats([chat]);
    assert.equal(sessionOf(chat), null);
    const archived = (await worktreeList()).find((row) => row.name === name);
    assert.ok(archived?.expires && archived.expires <= later);
    await pruneWorktrees(archived.expires - 1, trash);
    assert.equal(moved.length, 0);
    // Simulate a new session taking the checkout before cleanup runs.
    assert.ok(startSession(chat, folder, access, Date.now(), made.session.worktree).ok);
    await pruneWorktrees(later, trash);
    assert.equal(moved.length, 0);
    stopSession(chat);
    await unarchiveChats([chat]);
    await pruneWorktrees(later, trash);
    assert.equal(moved.length, 0);
    await deleteChats([chat]);
    assert.ok((await reviewKept(name, () => false)).ok);
    const expires = (await worktreeList()).find((row) => row.name === name)?.expires;
    assert.ok(expires);
    await pruneWorktrees(expires - 1, trash);
    assert.equal(moved.length, 0);
    await mem.setSetting(retentionKey, 0);
    await pruneWorktrees(later, trash);
    await mem.setSetting(retentionKey, 7);
    const release = boxRunning(join(folder, 'sub'));
    try {
      await pruneWorktrees(later, trash);
    } finally {
      release();
    }
    assert.equal(moved.length, 0);
    writeFileSync(join(folder, 'notes.txt'), 'draft');
    await pruneWorktrees(later, trash);
    assert.equal(moved.length, 0);
    renameSync(join(folder, 'notes.txt'), join(home, 'notes.txt'));
    await pruneWorktrees(expires, trash);
    assert.equal(moved.length, 1);
  }
);

test(
  'shared retention waits for the last archive and removes every owner link',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { pruneWorktrees, worktreeList } = await import('#lib/server/live/worktree-tools.ts');
    const { archiveChats, unarchiveChats } = await import('#lib/server/chat-folders.ts');
    const { chat, project, mem, folder } = await fixture('SharedRetention');
    const peer = (await createChat({ folder: folder.id })).id;
    const made = await beginWork(chat, project, 'local');
    assert.ok(made.ok, made.ok ? undefined : made.message);
    const tree = made.session.worktree!;
    stopSession(chat);
    await mem.setSetting('chat-worktree:' + peer, tree);
    const expiry = async () =>
      (await worktreeList()).find((row) => row.name === tree.folder.split('/').at(-1))?.expires;
    await archiveChats([chat]);
    assert.equal(await expiry(), undefined);
    await archiveChats([peer]);
    const latest = Date.now() + 86400000;
    await mem.db.query('update chats set archived_at=$1 where id=$2', [
      new Date(latest).toISOString(),
      chat
    ]);
    const expires = latest + 7 * 86400000;
    assert.equal(await expiry(), expires);
    await unarchiveChats([peer]);
    assert.equal(await expiry(), undefined);
    await archiveChats([peer]);
    const moved: string[] = [];
    const trash = async (paths: string[]) => {
      assert.deepEqual(paths, [tree.folder]);
      const dest = join(home, 'SharedTrash');
      renameSync(tree.folder, dest);
      moved.push(dest);
      return [dest];
    };
    await pruneWorktrees(expires - 1, trash);
    assert.equal(moved.length, 0);
    await pruneWorktrees(expires, trash);
    assert.equal(moved.length, 1);
    for (const id of [chat, peer]) assert.ok(!(await mem.getSetting('chat-worktree:' + id)));
  }
);
