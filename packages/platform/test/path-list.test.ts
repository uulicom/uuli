import { test } from 'node:test';
import assert from 'node:assert/strict';
import { combinePath, delimiterOf, os, pathDirs, pathList } from '../src/index.ts';
import { shellPath } from '../src/path-list.ts';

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
    '/Users/ada/.claude/local',
    '/Users/ada/.grok/bin'
  ]);
});

test('interactive setup is included, profile banners and logout text are ignored', async () => {
  const path = await shellPath(
    async (args) => ({
      ok: args.includes('-i'),
      stdout: 'Welcome!\nUULI_PATH_START/tools:/binUULI_PATH_END\nBye'
    }),
    '/bin'
  );
  assert.equal(path, '/tools:/bin');
});

test('failed or noisy interactive shells fall back to login, then inherited PATH', async () => {
  const ask = async (args: string[]) => ({
    ok: true,
    stdout: args.includes('-i') ? 'Welcome' : 'UULI_PATH_START/binUULI_PATH_END'
  });
  assert.equal(await shellPath(ask, '/usr/bin'), '/bin');
  assert.equal(await shellPath(async () => ({ ok: false, stdout: '' }), '/usr/bin'), '/usr/bin');
});

test('discovery and execution share a PATH', async () => {
  assert.deepEqual((await pathList()).split(delimiterOf(os)), await pathDirs());
});
