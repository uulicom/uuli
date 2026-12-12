import { test } from 'node:test';
import assert from 'node:assert/strict';
import { combinePath, delimiterOf, os, pathDirs, pathList } from '../src/index.ts';
import { lastLineBase, shellPathList } from '../src/path-list.ts';

test('PATH is split on a semicolon on Windows and a colon elsewhere', () => {
  assert.equal(delimiterOf('win32'), ';');
  assert.equal(delimiterOf('darwin'), ':');
  assert.equal(delimiterOf('linux'), ':');
});

test('on Windows the PATH keeps its order, adds the install folders and drops repeats in any case', () => {
  const env = { USERPROFILE: 'C:\\Users\\ada', APPDATA: 'C:\\Users\\ada\\AppData\\Roaming' };
  const dirs = combinePath(
    'win32',
    'C:\\Tools;;c:\\tools;C:\\Windows\\System32; ',
    'C:\\Users\\ada',
    env
  );
  assert.deepEqual(dirs, [
    'C:\\Tools',
    'C:\\Windows\\System32',
    'C:\\Users\\ada\\.local\\bin',
    'C:\\Users\\ada\\AppData\\Roaming\\npm',
    'C:\\Users\\ada\\.claude\\local'
  ]);
});

test('on macOS and Linux the PATH keeps absolute folders only, then adds the install folders once', () => {
  const dirs = combinePath(
    'darwin',
    '/usr/bin:relative/bin::/usr/local/bin:/usr/bin',
    '/Users/ada'
  );
  assert.deepEqual(dirs, [
    '/usr/bin',
    '/usr/local/bin',
    '/opt/homebrew/bin',
    '/Users/ada/.local/bin',
    '/Users/ada/.claude/local'
  ]);
});

const processEnv = { PATH: '/usr/bin:/bin' };

test('to find a tool, the last line the login shell printed is the PATH, after any profile noise', () => {
  const shell = { ok: true, stdout: 'Welcome back, Ada\n/usr/bin:/opt/tools/bin\n' };
  assert.equal(lastLineBase(shell, processEnv), '/usr/bin:/opt/tools/bin');
});

test('to find a tool, the process PATH stands in only when the login shell failed', () => {
  assert.equal(lastLineBase({ ok: false, stdout: '/ignored' }, processEnv), '/usr/bin:/bin');
  assert.equal(lastLineBase({ ok: true, stdout: '\n' }, processEnv), '');
});

test('a child PATH keeps relative and repeated folders as the shell set them and adds missing install folders', () => {
  const shell = { ok: true, stdout: '/usr/bin:node_modules/.bin::/usr/bin:/opt/homebrew/bin\n' };
  assert.equal(
    shellPathList(shell, '/Users/ada', processEnv),
    [
      '/usr/bin',
      'node_modules/.bin',
      '/usr/bin',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/Users/ada/.local/bin',
      '/Users/ada/.claude/local'
    ].join(':')
  );
});

test('a child PATH falls back to the process PATH when the login shell fails or prints nothing', () => {
  const extras = '/opt/homebrew/bin:/usr/local/bin:/Users/ada/.local/bin:/Users/ada/.claude/local';
  for (const shell of [
    { ok: false, stdout: '/ignored' },
    { ok: true, stdout: '' },
    { ok: true, stdout: ' \n' }
  ])
    assert.equal(shellPathList(shell, '/Users/ada', processEnv), `/usr/bin:/bin:${extras}`);
});

test(
  'on Windows pathList joins the same folders pathDirs finds',
  { skip: os === 'win32' ? false : 'macOS and Linux build the two from the shell differently' },
  async () => {
    const dirs = await pathDirs();
    assert.ok(dirs.length > 0);
    assert.deepEqual((await pathList()).split(delimiterOf(os)), dirs);
  }
);
