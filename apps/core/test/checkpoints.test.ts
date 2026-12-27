import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs, {
  chmodSync,
  statSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('checkpoints', { scan: true }), 'home'));
const { memory } = await import('@uuli/memory');
const { createChat, deleteChat } = await import('#lib/server/chats.ts');
const { startSession } = await import('#lib/server/live/session.ts');
const { projectKey } = await import('#lib/server/folder-defaults.ts');
const { withCheckpoint, pruneCheckpoints } = await import('#lib/server/live/checkpoints.ts');
const { reviewDiff, changeDiff, revertTurn, previewRevert } =
  await import('#lib/server/live/checkpoint-review.ts');
const { reviewLines } = await import('#lib/server/live/diff.ts');
const access = { liveReads: true, liveWrites: true, aiReadsText: true, sources: {}, folders: [] };
const mem = await memory();
async function project(gitProject = true) {
  const root = join(home, 'Garden club ' + randomUUID());
  mkdirSync(root);
  const chat = (await createChat({})).id;
  const turn = randomUUID();
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, '-c', 'core.hooksPath=/dev/null', ...args], {
      encoding: 'utf8'
    }).trim();
  const path = (file: string) => join(root, file);
  const put = (file: string, value: string | Buffer) => writeFileSync(path(file), value);
  const get = (file: string) => readFileSync(path(file), 'utf8');
  await mem.setSetting('access', {
    ...access,
    writeFolders: [{ path: root, kind: gitProject ? 'code' : 'everyday' }]
  });
  await mem.setSetting(projectKey(chat), root);
  if (gitProject) {
    git('init', '-b', 'main');
    git('config', 'core.autocrlf', 'false');
    git('config', 'user.name', 'Garden club');
    git('config', 'user.email', 'club@example.invalid');
    put('a.txt', 'base\n');
    put('deleted.txt', 'b\n');
    put('.gitignore', 'ignored.txt\n');
    git('add', '.');
    git('commit', '-m', 'Start');
    assert.equal(startSession(chat, root, access).ok, true);
  }
  return {
    root,
    chat,
    turn,
    git,
    put,
    get,
    path,
    ref: 'refs/uuli/checkpoints/' + chat + '/' + turn
  };
}
test('a retained Git turn keeps partially staged hunks intact and excludes private and generated files', async () => {
  const { chat, turn, git, put, get, path, ref } = await project();
  put('a.txt', 'staged\n');
  git('add', 'a.txt');
  put('a.txt', 'staged\nmanual\n');
  const original = readFileSync(path('.git/index'));
  const head = git('rev-parse', 'HEAD');
  await withCheckpoint(chat, turn, async () => {
    assert.deepEqual(readFileSync(path('.git/index')), original);
    put('a.txt', 'staged\nmanual\nagent\n');
    renameSync(path('deleted.txt'), join(home, turn));
    put('new file.txt', 'new\n');
    put('.env', 'sensitive');
    put('ignored.txt', 'ignored');
    mkdirSync(path('node_modules'));
    put('node_modules/file', 'generated');
  });
  assert.deepEqual(readFileSync(path('.git/index')), original);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('show', ref + '^:a.txt'), 'staged\nmanual');
  assert.equal(git('show', ref + ':a.txt'), 'staged\nmanual\nagent');
  assert.equal(git('show', ':a.txt'), 'staged');
  assert.doesNotMatch(git('ls-tree', '-r', ref), /\.env|ignored|node_modules/);
  const page = await reviewDiff(chat, { scope: 'turn', turnId: turn });
  assert.ok('files' in page);
  assert.deepEqual(
    page.files.map((f) => [f.path, f.status]),
    [
      ['a.txt', 'M'],
      ['deleted.txt', 'D'],
      ['new file.txt', 'A']
    ]
  );
  assert.equal(page.turns[0].added, 2);
  assert.equal(page.turns[0].removed, 1);
  const first = await previewRevert(chat, turn);
  assert.ok(!first.files.some((f) => f.manual));
  put('a.txt', 'later\n');
  await assert.rejects(revertTurn(chat, turn, first.revision, true));
  const next = await previewRevert(chat, turn);
  assert.deepEqual(
    next.files.filter((f) => f.manual).map((f) => f.path),
    ['a.txt']
  );
  await assert.rejects(revertTurn(chat, turn, next.revision, false));
  const result = await revertTurn(chat, turn, next.revision, true);
  assert.ok(result.setAside);
  assert.equal(readFileSync(join(result.setAside, 'new file.txt'), 'utf8'), 'new\n');
  assert.equal(readFileSync(join(result.setAside, 'a.txt'), 'utf8'), 'later\n');
  assert.equal(get('a.txt'), 'staged\nmanual\n');
  assert.equal(get('deleted.txt'), 'b\n');
  assert.equal(get('.env'), 'sensitive');
  assert.ok(!existsSync(path('new file.txt')));
  assert.deepEqual(readFileSync(path('.git/index')), original);
  git('pack-refs', '--all');
  assert.equal(git('show', ref + ':a.txt'), 'staged\nmanual\nagent');
  await deleteChat(chat);
  await pruneCheckpoints();
  assert.equal(git('for-each-ref', ref), '');
  assert.equal(git('rev-parse', 'HEAD'), head);
});
test('working and branch review handle new paths, binary images, paging and stale approvals', async () => {
  const { chat, git, put, path, get } = await project();
  git('switch', '-c', 'topic');
  put('a.txt', 'branch\n');
  git('add', 'a.txt');
  git('commit', '-m', 'Edit');
  const image = Buffer.from('89504e470d0a1a0a0000', 'hex');
  put('cat.png', image);
  put('z.txt', 'notes');
  const working = async () => {
    const page = await reviewDiff(chat, { scope: 'working' });
    assert.ok('files' in page);
    return page;
  };
  const page = await working();
  assert.deepEqual(
    page.files.map((f) => f.status),
    ['U', 'U']
  );
  assert.equal(page.files[0].binary, true);
  const preview = await reviewDiff(chat, {
    scope: 'working',
    path: 'cat.png',
    revision: page.files[0].revision
  });
  await assert.rejects(
    reviewDiff(chat, { scope: 'working', path: 'cat.png', revision: page.files[1].revision })
  );
  assert.ok('lines' in preview);
  assert.match(preview.afterImage!, /^data:image\/png;base64,/);
  const branch = await reviewDiff(chat, { scope: 'branch', offset: 1 });
  assert.ok('files' in branch);
  assert.equal(branch.base, 'main');
  assert.equal(branch.total, 3);
  assert.equal(branch.files.length, 2);
  const focused = await reviewDiff(chat, { scope: 'branch', focus: 'z.txt' });
  assert.ok('files' in focused);
  assert.equal(focused.files[0].path, 'z.txt');
  const rest = await reviewDiff(chat, { scope: 'branch', focus: 'z.txt', offset: 1 });
  assert.ok('files' in rest);
  assert.deepEqual(
    rest.files.map((f) => f.path),
    ['a.txt', 'cat.png']
  );
  await assert.rejects(changeDiff(chat, 'stage', '../z.txt', page.files[1].revision));
  await changeDiff(chat, 'stage', 'z.txt', page.files[1].revision);
  assert.equal(git('show', ':z.txt'), 'notes');
  put('z.txt', 'new');
  await assert.rejects(changeDiff(chat, 'discard', 'z.txt', page.files[1].revision));
  const edit = (await working()).files[1];
  assert.ok(edit.staged && edit.unstaged);
  await changeDiff(chat, 'discard', 'z.txt', edit.revision);
  assert.equal(get('z.txt'), 'notes');
  await changeDiff(chat, 'unstage', 'z.txt', (await working()).files[1].revision);
  assert.equal(git('diff', '--cached', '--name-only'), '');
  assert.ok(existsSync(path('z.txt')));
});
test('non-Git checkpoints restore only the selected turn, never adjacent files or link targets', async () => {
  const { chat, turn, put, get, path } = await project(false);
  put('a.txt', 'original');
  await withCheckpoint(chat, turn, async () => put('a.txt', 'edited'));
  put('different.txt', 'unrelated');
  const initial = await reviewDiff(chat, { scope: 'working' });
  assert.ok('files' in initial && !initial.git && initial.turns.length === 1);
  const preview = await previewRevert(chat, turn);
  await revertTurn(chat, turn, preview.revision, false);
  assert.equal(get('a.txt'), 'original');
  assert.equal(get('different.txt'), 'unrelated');
  if (process.platform !== 'win32') {
    renameSync(path('a.txt'), join(home, turn));
    symlinkSync(join(home, turn), path('a.txt'));
    await assert.rejects(previewRevert(chat, turn));
  }
  await mem.setSetting('access', { ...access, privateMode: true });
  await assert.rejects(reviewDiff(chat, { scope: 'turn', turnId: turn }));
});
test('line coordinates survive collapsed context and rendering is bounded', () => {
  const rows = Array.from({ length: 5100 }, (_, i) => String(i));
  const { lines } = reviewLines(
    rows.join('\n'),
    rows.with(100, 'abc').with(5098, 'end').join('\n')
  );
  assert.deepEqual(
    lines.filter((l) => l.op === '+').map((l) => l.new),
    [101, 5099]
  );
  assert.equal(lines.filter((l) => l.op === '…').length, 2);
  const huge = reviewLines(null, rows.join('\n'), 100);
  assert.equal(huge.lines.length, 100);
  assert.equal(huge.truncated, true);
});
test('CRLF and executable mode survive a failed multi-file restore and a subsequent retry', async (t) => {
  const { chat, turn, put, get, path } = await project();
  put('a.txt', 'windows\r\nsecond\r\n');
  if (process.platform !== 'win32') chmodSync(path('a.txt'), 0o755);
  await withCheckpoint(chat, turn, async () => {
    if (process.platform !== 'win32') chmodSync(path('a.txt'), 0o644);
    put('a.txt', 'current\r\n');
    put('deleted.txt', 'edited\r\n');
  });
  const preview = await previewRevert(chat, turn);
  const link = fs.linkSync;
  let failed = false;
  const hook = t.mock.method(fs, 'linkSync', (...args: Parameters<typeof link>) => {
    if (!failed && args[1] === path('deleted.txt')) {
      failed = true;
      throw Error('fixture failure');
    }
    return link(...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      revertTurn(chat, turn, preview.revision, false),
      /original files are in place/
    );
    assert.equal(failed, true);
    assert.equal(get('a.txt'), 'current\r\n');
    assert.equal(get('deleted.txt'), 'edited\r\n');
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
  await revertTurn(chat, turn, preview.revision, false);
  assert.equal(get('a.txt'), 'windows\r\nsecond\r\n');
  assert.equal(get('deleted.txt'), 'b\n');
  if (process.platform !== 'win32') assert.ok(statSync(path('a.txt')).mode & 0o100);
});
