import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync, symlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('native-git', { scan: true }), 'home'));
const { sessionOf, startSession, setPreset, setNativeWork } =
  await import('#lib/server/live/session.ts');
const { sessionFiles } = await import('#lib/server/live/changes.ts');
const { checkout, nativeRange, commitFiles } = await import('#lib/server/live/commit.ts');
const { linked } = await import('#lib/server/live/worktree.ts');

test('native branch switches and manual checkout selections stay tied to the real checkout', async () => {
  const chat = 'native-git';
  const source = join(home, 'orchard');
  const folder = join(home, 'Uuli Worktrees', 'orchard-abcde1234567');
  const common = join(source, '.git');
  mkdirSync(source);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', ...args], {
      encoding: 'utf8'
    }).trim();
  git(source, 'init', '-b', 'main');
  git(source, 'config', 'user.name', 'Wren');
  git(source, 'config', 'user.email', 'wren@example.invalid');
  writeFileSync(join(source, 'map.md'), 'Map');
  git(source, 'add', 'map.md');
  git(source, 'commit', '-m', 'First map');
  const initial = git(source, 'rev-parse', 'HEAD');
  const branch = 'uuli/orchard-abcde1234567';
  const tree = { source, folder, common, initial, branch };
  git(source, 'worktree', 'add', '-b', branch, folder);
  assert.ok(linked(tree));
  const started = startSession(chat, folder, null, Date.now(), tree);
  assert.ok(started.ok);
  assert.ok(setPreset(chat, started.session.id, 'codex', 'auto'));
  const info = statSync(folder);
  assert.ok(
    setNativeWork(sessionOf(chat)!, {
      root: info.dev + ':' + info.ino,
      connections: [],
      generation: 'one'
    })
  );
  git(folder, 'switch', '-c', 'fix/maps');
  assert.equal(linked(tree), false);
  const session = sessionOf(chat)!;
  assert.equal(session.worktree?.branch, 'fix/maps');
  writeFileSync(join(folder, 'map.md'), 'One');
  git(folder, 'add', 'map.md');
  writeFileSync(join(folder, 'map.md'), 'Two');
  symlinkSync(join(source, 'map.md'), join(folder, 'link'));
  writeFileSync(join(folder, 'new file.md'), 'Moth');
  assert.deepEqual((await sessionFiles(session)).files, []);
  const { workspaceState } = await import('#lib/server/ai/workspace-state.ts');
  const service = {
    session: session.id,
    chat,
    port: 1234,
    configuration: 'Dev',
    service: 'Gallery',
    ready: true,
    token: 'sensitive token',
    dynamic: false,
    trusted: true,
    primary: true
  };
  const workspace = await workspaceState(
    session,
    ['examplecli'],
    [service, { ...service, chat: 'unrelated', port: 9876 }]
  );
  assert.ok(workspace.includes('fix/maps @ ' + initial.slice(0, 10) + ' First map'));
  assert.match(workspace, /new file.md/);
  assert.ok(workspace.includes('http://127.0.0.1:1234/'));
  assert.match(workspace, /examplecli/);
  assert.doesNotMatch(workspace, /sensitive token|9876|Moth/);
  const review = await sessionFiles(session, 'review');
  assert.deepEqual(review.files, ['new file.md']);
  const { memory } = await import('@uuli/memory');
  const { chatChoiceKey } = await import('#lib/server/chat-models.ts');
  const { reviewDiff } = await import('#lib/server/live/commit-message.ts');
  const mem = await memory();
  await mem.setSetting('access', { liveReads: true, liveWrites: true });
  await mem.setSetting(chatChoiceKey(chat), { profile: 'codex', mode: 'auto' });
  const snapshot = { session: session.id, review: review.review, files: review.files };
  assert.match(((await reviewDiff(chat, snapshot)) as { patch: string }).patch, /Moth/);
  assert.ok('error' in (await reviewDiff(chat, { ...snapshot, files: ['link'] })));

  assert.equal(review.select(['map.md'], true), null);
  assert.equal(review.select(['link'], true), null);
  const selection = review.select(review.files, false)!;
  assert.ok(selection.stillCurrent('fix/maps', initial));
  writeFileSync(join(folder, 'new file.md'), 'Moth and bird');
  assert.ok(!selection.stillCurrent('fix/maps', initial));
  assert.ok('error' in (await reviewDiff(chat, snapshot)));
  const fresh = await sessionFiles(session, 'review');
  assert.notEqual(review.review, fresh.review);
  const result = await commitFiles({
    repo: folder,
    chat,
    set: 'review',
    message: 'Add bird',
    ...fresh.select(fresh.files, false)!
  });
  assert.ok(result.ok);
  assert.equal(git(folder, 'diff', '--cached', '--name-only'), 'map.md');
  git(folder, 'commit', '-am', 'Update map');
  const { parent } = await checkout(folder);
  assert.deepEqual(await nativeRange(folder, parent, initial), {
    base: initial,
    count: '2',
    paths: '"map.md"\n"new file.md"'
  });
  assert.deepEqual(await nativeRange(folder, parent), await nativeRange(folder, parent, initial));
  assert.equal(await nativeRange(folder, initial, parent), undefined);
  assert.equal(await nativeRange(folder, parent, parent), undefined);
});
