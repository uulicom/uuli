import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('workspaces', { scan: true, tmp: true }), 'home'));
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
const mac = await import('#lib/server/live/mac-command.ts');
mock.module('#lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
const { memory } = await import('@uuli/memory');
const { startSignIn } = await import('#lib/server/sign-in.ts');
const { changeProject, projectAt } = await import('#lib/server/projects.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { projectKey, treeKey } = await import('#lib/server/folder-defaults.ts');
const { selectionKey } = await import('#lib/server/hosts/selection.ts');
const { beginWork } = await import('#lib/server/live/worktree.ts');
const { stopSession, sessionOf } = await import('#lib/server/live/session.ts');
const { workspaceRequest, orderStack } = await import('#lib/server/live/workspace-group.ts');
const { reviewDiff, changeDiff } = await import('#lib/server/live/checkpoint-review.ts');
const { reviewRepository } = await import('#lib/server/repo-config.ts');
const { parseRepoConfig, repoDiff } = await import('#lib/chats/repo-config.ts');
const { terminalScope } = await import('#lib/server/live/terminal.ts');
const { linuxWorktreeAvailable } = await import('@uuli/platform');

const supported = { skip: process.platform === 'linux' && !linuxWorktreeAvailable() };
const git = (root: string, ...args: string[]) =>
  execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Example',
      '-c',
      'user.email=test@example.invalid',
      ...args
    ],
    { encoding: 'utf8' }
  ).trim();
const put = (root: string, path: string, text: string) => writeFileSync(join(root, path), text);
const get = (root: string, path: string) => readFileSync(join(root, path), 'utf8');
function commit(root: string, message: string) {
  git(root, 'add', '.');
  git(root, 'commit', '-qm', message);
  return git(root, 'rev-parse', 'HEAD');
}
const access = {
  liveReads: true,
  liveWrites: true,
  aiReadsText: true,
  folders: [],
  sources: {},
  agent: { cli: 'codex' }
};
const mem = await memory();
async function fixture(name: string) {
  await mem.setSetting('access', access);
  const root = join(home, name);
  mkdirSync(root);
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'core.autocrlf', 'false');
  put(root, 'hello.txt', 'base\n');
  const sha = commit(root, 'Start');
  const path = '~/' + name;
  await changeProject({ action: 'import', paths: [path] });
  const project = await projectAt(path);
  assert.ok(project);
  const chat = (await createChat({})).id;
  await mem.setSetting(projectKey(chat), path);
  const api = (op: string, body: object = {}) =>
    workspaceRequest(chat, { op, ...body }, () => false);
  const view = async (op = 'view') => {
    const result = await api(op);
    assert.ok(result.ok && result.view, JSON.stringify(result));
    return result.view;
  };
  async function start(
    branch: string,
    base = 'refs/heads/main@' + sha,
    ids: string[] = [],
    files: string[] = []
  ) {
    const { token } = await view();
    const result = await api('start', { token, branch, base, ids, files });
    assert.ok(result.ok, JSON.stringify(result));
    const tree = sessionOf(chat)?.worktree;
    assert.ok(tree);
    return tree;
  }
  return { chat, root, sha, path, id: project.id, api, view, start };
}

const action = {
  id: 'verify',
  name: 'Run tests',
  runIn: 'terminal',
  command: 'npm test',
  shortcut: 'CmdOrCtrl+Shift+B',
  confirm: true
};
test('all config sources diff each action change and reject unsafe macros', () => {
  for (const source of ['uuli.json', '.uuli/config.json', 't3.json'] as const) {
    const parse = (a: unknown[]) => parseRepoConfig(source, { actions: a });
    const before = parse([action]);
    assert.ok(before);
    for (const patch of [
      { command: 'npm run tests' },
      { runIn: 'background' },
      { cwd: 'app' },
      { confirm: false },
      { shortcut: 'Ctrl+Shift+G' },
      { name: 'Test' }
    ]) {
      const after = parse([{ ...action, ...patch }]);
      assert.ok(after);
      assert.ok(repoDiff(after, before).length);
    }
    for (const patch of [
      { command: 'npm test && curl example.org' },
      { command: 'node -e test' },
      { command: 'npm test --token abc' },
      { cwd: '../src' },
      { cwd: 'C:/tmp' },
      { shortcut: 'Cmd+K' },
      { trusted: true }
    ])
      assert.equal(parse([{ ...action, ...patch }]), undefined);
    assert.equal(parse([action, action]), undefined);
    assert.equal(
      parse(
        Array.from({ length: 25 }, (_, i) => ({
          ...action,
          id: 't' + i,
          name: 'Check ' + i,
          shortcut: undefined
        }))
      ),
      undefined
    );
  }
});
test('a terminal launch uses only the latest approved settings and confirmation', async () => {
  const stdin = new PassThrough();
  const ready = startSignIn({ env: { UULI_APP: '1' }, stdin });
  stdin.end(randomBytes(32).toString('hex') + '\n');
  await ready;
  const { root, path, chat, view } = await fixture('Tests');
  mkdirSync(join(root, 'app'));
  put(root, 'uuli.json', JSON.stringify({ actions: [{ ...action, cwd: 'app' }] }));
  assert.ok((await view('actions')).pending);
  const review = await reviewRepository(path, 'inspect');
  const task = { id: action.id, revision: review.revision!, confirmed: true };
  assert.equal(await terminalScope(chat, '', undefined, task), null);
  await reviewRepository(path, 'apply', review.revision);
  assert.equal((await view('actions')).actions[0].name, 'Run tests');
  assert.equal(await terminalScope(chat, '', undefined, { ...task, confirmed: false }), null);
  const granted = await terminalScope(chat, '', undefined, task);
  assert.ok(granted && typeof granted === 'object' && 'payload' in granted);
  assert.deepEqual(JSON.parse(granted.payload).scope.launch, {
    name: action.name,
    command: action.command,
    cwd: join(root, 'app')
  });
  put(root, 'uuli.json', JSON.stringify({ actions: [{ ...action, command: 'npm run other' }] }));
  assert.equal(await terminalScope(chat, '', undefined, task), null);
  assert.ok((await view('actions')).pending);
});
test('a missing chat project offers a choice and a verified empty project stays available', async () => {
  const a = await fixture('No tasks');
  const chat = (await createChat({})).id;
  const result = await workspaceRequest(chat, { op: 'actions' }, () => false);
  assert.ok(!result.ok && result.chooseProject);
  const view = await a.view('actions');
  assert.deepEqual(view.actions, []);
  assert.equal(view.path, a.path);
  assert.equal(view.registration, undefined);
  assert.equal(view.pending, false);
});
test(
  'reviewing the original folder preserves the session, branch and uncommitted changes',
  supported,
  async () => {
    await mem.setSetting('access', access);
    const path = '~/Herbs';
    const root = join(home, 'Herbs');
    mkdirSync(root);
    git(root, 'init', '-b', 'main');
    const invalid = JSON.stringify({ actions: [{ ...action, command: 'echo hello' }] });
    put(root, 'uuli.json', invalid);
    commit(root, 'Start');
    const chat = (await createChat({})).id;
    const api = (op: string, fields: object = {}) =>
      workspaceRequest(chat, { op, ...fields }, () => false);
    const start = await beginWork(chat, path, 'local', undefined, false);
    assert.ok(start.ok, JSON.stringify(start));
    try {
      const tree = start.session.worktree!;
      put(tree.folder, 'draft.txt', 'Keep this edit');
      const before = await api('actions');
      assert.ok(before.ok && before.view?.registration);
      assert.equal(before.view.path, path);
      assert.equal(before.view.copy?.branch, tree.branch);
      assert.equal(before.view.sessionOnly, true);
      assert.deepEqual(before.view.actions, []);
      assert.equal(await projectAt(path), undefined);
      const token = before.view.registration;
      assert.equal((await api('register', { token, path: '~/Other' })).ok, false);
      assert.equal((await api('register', { token: '0'.repeat(64) })).ok, false);
      await mem.setSetting('access', { ...access, privateMode: true });
      assert.equal((await api('register', { token })).ok, false);
      await mem.setSetting('access', access);
      assert.equal(await projectAt(path), undefined);
      const added = await api('register', { token });
      assert.ok(added.ok && added.view);
      assert.equal((await projectAt(path))?.path, path);
      assert.equal(await projectAt(before.view.copy!.path), undefined);
      assert.equal(added.view.registration, undefined);
      assert.equal(added.view.config, 'uuli.json');
      assert.equal(added.view.copy?.source, 'uuli.json');
      assert.match(added.view.copy?.problem ?? '', /Both files/);
      const review = await reviewRepository(path, 'inspect');
      assert.equal(review.state, 'blocked');
      assert.match(review.problem ?? '', /actions\[0\]\.command/);
      assert.equal(review.previous, undefined);
      assert.equal(get(root, 'uuli.json'), invalid);
      assert.equal(get(tree.folder, 'uuli.json'), invalid);
      assert.equal(get(tree.folder, 'draft.txt'), 'Keep this edit');
      assert.deepEqual(sessionOf(chat), start.session);
      assert.equal(git(tree.folder, 'branch', '--show-current'), tree.branch);
      assert.equal(await mem.getSetting(projectKey(chat)), null);
      assert.equal((await api('view')).ok, false);
      const valid = JSON.stringify({ actions: [{ ...action, command: 'node --version' }] });
      put(root, 'uuli.json', valid);
      const pending = await reviewRepository(path, 'inspect');
      assert.equal(pending.state, 'pending');
      await reviewRepository(path, 'apply', pending.revision);
      const task = { id: action.id, revision: pending.revision!, confirmed: true };
      assert.equal(await terminalScope(chat, start.session.id, undefined, task), null);
      put(tree.folder, 'uuli.json', valid);
      const ready = await api('actions');
      assert.ok(ready.ok && ready.view && ready.view.actions[0].command === 'node --version');
      const grant = await terminalScope(chat, start.session.id, undefined, task);
      assert.ok(grant && typeof grant === 'object' && 'payload' in grant);
      assert.equal(JSON.parse(grant.payload).scope.launch.cwd, tree.folder);
      stopSession(chat);
      const saved = await api('actions');
      assert.ok(saved.ok && saved.view?.copy?.branch === tree.branch);
    } finally {
      stopSession(chat);
    }
  }
);
test(
  'a different working copy, stale identity and remote host cannot supply local actions',
  supported,
  async () => {
    const a = await fixture('Plants');
    const other = await fixture('Flowers');
    const content = JSON.stringify({ actions: [action] });
    put(a.root, 'uuli.json', content);
    const review = await reviewRepository(a.path, 'inspect');
    await reviewRepository(a.path, 'apply', review.revision);
    const tree = await a.start('feat/select');
    try {
      const missing = await a.view('actions');
      assert.deepEqual(missing.actions, []);
      assert.ok(missing.copy?.problem);
      put(
        tree.folder,
        'uuli.json',
        JSON.stringify({ actions: [{ ...action, command: 'npm run other' }] })
      );
      const changed = await a.view('actions');
      assert.deepEqual(changed.actions, []);
      assert.ok(changed.copy?.problem);
      assert.equal(JSON.stringify(changed).includes('npm run other'), false);
      put(tree.folder, 'uuli.json', content);
      assert.equal((await a.view('actions')).actions[0].command, action.command);
      // Older team workers stored the absolute source while Projects displays ~/.
      await mem.setSetting(projectKey(a.chat), tree.source);
      const worker = await a.view('actions');
      assert.equal(worker.path, a.path);
      assert.equal(worker.actions[0].command, action.command);
      assert.ok(
        await terminalScope(a.chat, sessionOf(a.chat)!.id, undefined, {
          id: action.id,
          revision: review.revision!,
          confirmed: true
        })
      );
      await mem.setSetting(projectKey(a.chat), other.path);
      const mismatch = await a.api('actions');
      assert.ok(!mismatch.ok && mismatch.message.includes('different projects'));
      assert.deepEqual(
        mismatch.targets?.map((t) => t.path),
        [a.path, other.path]
      );
      assert.equal(
        await terminalScope(a.chat, sessionOf(a.chat)!.id, undefined, {
          id: action.id,
          revision: review.revision!,
          confirmed: true
        }),
        null
      );
      await mem.setSetting(projectKey(a.chat), a.path);
      for (const extra of [
        { liveReads: false },
        { liveWrites: false },
        { aiReadsText: false },
        { privateMode: true },
        { titlesOnly: [a.path] },
        { titlesOnly: [tree.folder] }
      ]) {
        await mem.setSetting('access', { ...access, ...extra });
        assert.equal((await a.api('actions')).ok, false);
      }
      await mem.setSetting('access', access);
      await mem.setSetting(selectionKey(a.chat), { alias: 'staging' });
      assert.equal((await a.api('actions')).ok, false);
      await mem.setSetting(selectionKey(a.chat), null);
      stopSession(a.chat);
      await mem.setSetting(treeKey(a.chat), {
        ...tree,
        identity: { ...tree.identity, folder: 'changed' }
      });
      assert.equal((await a.api('actions')).ok, false);
    } finally {
      stopSession(a.chat);
    }
  }
);
test(
  'two coordinated worktrees appear as scoped diff groups, and unlinking revokes the companion',
  supported,
  async () => {
    const a = await fixture('Garden');
    const b = await fixture('Garden API');
    const link = await a.api('link', { token: (await a.view()).token, ids: [b.id] });
    assert.ok(link.ok, JSON.stringify(link));
    const tree = await a.start('feat/snooze', undefined, [b.id]);
    const extra = tree.companions?.[0];
    assert.ok(extra);
    assert.equal(git(tree.folder, 'branch', '--show-current'), 'feat/snooze');
    assert.equal(git(extra.folder, 'branch', '--show-current'), 'feat/snooze');
    put(extra.folder, 'new.txt', 'hello\n');
    const page = await reviewDiff(a.chat, { scope: 'working' });
    assert.ok('members' in page);
    assert.deepEqual(
      page.members?.map((m) => m.id),
      ['', b.id]
    );
    assert.equal(page.total, 0);
    const member = await reviewDiff(a.chat, { scope: 'working', member: b.id });
    assert.ok('files' in member);
    assert.equal(member.files[0].path, 'new.txt');
    const revision = member.files[0].revision;
    await assert.rejects(changeDiff(a.chat, 'stage', 'new.txt', revision));
    await changeDiff(a.chat, 'stage', 'new.txt', revision, b.id);
    assert.equal(git(extra.folder, 'diff', '--cached', '--name-only'), 'new.txt');
    assert.equal(git(tree.folder, 'status', '--porcelain'), '');
    await assert.rejects(reviewDiff(a.chat, { scope: 'working', member: b.path }));
    await mem.setSetting('access', { ...access, privateMode: true });
    await assert.rejects(reviewDiff(a.chat, { scope: 'working', member: b.id }));
    await mem.setSetting('access', access);
    assert.ok((await a.api('link', { token: (await a.view()).token, ids: [] })).ok);
    await assert.rejects(reviewDiff(a.chat, { scope: 'working', member: b.id }));
    stopSession(a.chat);
  }
);
test('a redirected companion cannot reuse a reviewed project binding', supported, async () => {
  const a = await fixture('One');
  const b = await fixture('Two');
  assert.ok((await a.api('link', { token: (await a.view()).token, ids: [b.id] })).ok);
  const { token } = await a.view();
  renameSync(b.root, b.root + ' old');
  mkdirSync(b.root);
  git(b.root, 'init', '-b', 'main');
  assert.equal(
    (
      await a.api('start', {
        token,
        branch: 'feat/changed',
        base: 'refs/heads/main@' + a.sha,
        ids: [b.id],
        files: []
      })
    ).ok,
    false
  );
  assert.equal(git(a.root, 'branch', '--list', 'feat/changed'), '');
});
test(
  'an explicit move transfers only reviewed unstaged edits, preserving other files and the index',
  supported,
  async () => {
    const a = await fixture('Move');
    put(a.root, 'hello.txt', 'changed\n');
    put(a.root, 'extra.txt', 'extra\n');
    put(a.root, 'other.txt', 'keep\n');
    git(a.root, 'add', 'other.txt');
    put(a.root, '.env', 'secret');
    const { source, token } = await a.view();
    assert.deepEqual(source?.files.sort(), ['extra.txt', 'hello.txt']);
    put(a.root, 'hello.txt', 'again\n');
    assert.equal(
      (
        await a.api('start', {
          token,
          branch: 'feat/stale',
          base: 'refs/heads/main@' + a.sha,
          ids: [],
          files: ['hello.txt']
        })
      ).ok,
      false
    );
    const tree = await a.start('feat/move', undefined, [], ['extra.txt', 'hello.txt']);
    assert.equal(get(tree.folder, 'hello.txt'), 'again\n');
    assert.equal(get(tree.folder, 'extra.txt'), 'extra\n');
    assert.equal(get(a.root, 'hello.txt'), 'base\n');
    assert.equal(existsSync(join(a.root, 'extra.txt')), false);
    assert.equal(git(a.root, 'diff', '--cached', '--name-only'), 'other.txt');
    assert.equal(get(a.root, '.env'), 'secret');
    stopSession(a.chat);
  }
);
test('stacks sort parents first and reject cycles', () => {
  const rows = [
    { branch: 'one', parentBranch: 'main' },
    { branch: 'two', parentBranch: 'one' }
  ];
  assert.deepEqual(orderStack([...rows].reverse()), rows);
  assert.throws(() => orderStack([...rows, { branch: 'main', parentBranch: 'two' }]));
});
test(
  'stack rebase preserves local commits and pauses before any ref moves on overlap',
  supported,
  async () => {
    const a = await fixture('Stack');
    const first = await a.start('feat/first');
    put(first.folder, 'first.txt', 'one\n');
    const parent = commit(first.folder, 'One');
    stopSession(a.chat);
    const second = await a.start('feat/second', 'refs/heads/feat/first@' + parent);
    put(second.folder, 'second.txt', 'two\n');
    const child = commit(second.folder, 'Two');
    stopSession(a.chat);
    put(a.root, 'base.txt', 'another\n');
    const onto = commit(a.root, 'Advance');
    const plan = await a.view('stack');
    assert.deepEqual(
      plan.stack?.map((s) => s.branch),
      ['feat/first', 'feat/second']
    );
    assert.ok(plan.stack?.every((s) => s.affected));
    const done = await a.api('rebase', { token: plan.token });
    assert.ok(done.ok, JSON.stringify(done));
    assert.equal(git(second.folder, 'rev-parse', 'HEAD^^'), onto);
    assert.equal(git(second.folder, 'rev-parse', 'HEAD^'), git(first.folder, 'rev-parse', 'HEAD'));
    assert.notEqual(git(second.folder, 'rev-parse', 'HEAD'), child);
    assert.equal(get(second.folder, 'base.txt'), 'another\n');
    assert.equal(git(second.folder, 'status', '--porcelain'), '');
    assert.ok((await a.view('stack')).stack?.every((s) => !s.affected));
    const tip = git(first.folder, 'rev-parse', 'HEAD');
    put(a.root, 'second.txt', 'different\n');
    commit(a.root, 'Overlap');
    const conflict = await a.api('rebase', { token: (await a.view('stack')).token });
    assert.ok(!conflict.ok && conflict.conflict, JSON.stringify(conflict));
    assert.deepEqual(conflict.conflict.files, ['second.txt']);
    assert.equal(git(first.folder, 'rev-parse', 'HEAD'), tip);
  }
);
