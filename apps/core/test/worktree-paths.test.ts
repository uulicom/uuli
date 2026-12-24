import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { useThrowawayHome } from './home.ts';

const home = join(realpathSync(useThrowawayHome('worktree-links', { scan: true })), 'home');
const { gitFileName, gitLinkPath } = await import('../src/lib/server/live/worktree-paths.ts');

test('Git for Windows registration markers retain the exact local destination', () => {
  const registration = 'D:/Home/Example café/.git/worktrees/arm-0123456789ab';
  const marker = 'C:/Users/Example/Uuli Worktrees/arm-0123456789ab/.git';
  for (const git of [registration, marker]) {
    const native = git.replaceAll('/', '\\');
    assert.equal(gitLinkPath(git, true), native);
    assert.equal(gitLinkPath(native, true), native);
    assert.equal(gitLinkPath(git, false), null);
  }
  for (const invalid of [
    'D:project/.git',
    '/project/.git',
    '//remote/share/.git',
    '\\\\?\\C:\\repo\\.git',
    'D:/Home//project/.git',
    'D:/Home/../project/.git',
    'D:/Home ./project/.git',
    'D:/Home/NUL/.git',
    'C:/repo/.git:stream',
    'C:/repo/.git\nother'
  ])
    assert.equal(gitLinkPath(invalid, true), null, invalid);
});

test('Git status and snapshot pathspecs use relative Git names without Windows aliases', () => {
  assert.equal(gitFileName('arm parts/moteur/étiquette.txt', true), true);
  for (const file of [
    '/private',
    'C:/outside.txt',
    'c:outside',
    '..\\outside',
    'src/../secret',
    'nested//p',
    'dir/./readme',
    'dir\\readme',
    'dir/.git:private',
    'dir/COM2.txt',
    'repo/.Git/config',
    'repo/GIT~1/HEAD',
    'dir/alias./name',
    'dir/space ',
    'dir/file\0other'
  ])
    assert.equal(gitFileName(file, true), false, file);
  assert.equal(gitFileName('notes/a:b', false), true);
  assert.equal(gitFileName('a\\b', false), true);
});

test('worktrees verify the registration in both directions before reuse', async () => {
  const { commonDir, linked } = await import('../src/lib/server/live/worktree.ts');
  const source = join(home, 'Arm project');
  const common = join(source, '.git');
  const name = 'arm-0123456789ab';
  const folder = join(home, 'Uuli Worktrees', name);
  const branch = 'uuli/' + name;
  const tree = { source, common, folder, branch };
  const marker = join(folder, '.git');
  const reg = join(common, 'worktrees', name);
  const forward = (path: string) => path.split(sep).join('/');
  mkdirSync(reg, { recursive: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(reg, 'HEAD'), 'ref: refs/heads/' + branch + '\n');
  const links = [
    [marker, 'gitdir: ' + forward(reg)],
    [join(reg, 'gitdir'), forward(marker)],
    [join(reg, 'commondir'), '../..']
  ];
  for (const [path, value] of links) writeFileSync(path, value + '\r\n');
  assert.equal(commonDir(folder), common);
  assert.equal(linked(tree), true);
  for (const [path, value] of links) {
    writeFileSync(path, value + '-other\n');
    assert.equal(commonDir(folder), null);
    assert.equal(linked(tree), false);
    writeFileSync(path, value + '\n');
  }
  assert.equal(linked(tree), true);
});
