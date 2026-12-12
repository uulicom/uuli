import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { posix, join } from 'node:path';
import { dataDir, logsDir, userFolder, type UserFolderKind } from '../src/index.ts';
import { shellFolderPaths, userDirsPaths } from '../src/dirs.ts';

test('on macOS data lives in Application Support and logs in Library/Logs', () => {
  const where = { os: 'darwin' as const, env: {}, home: '/Users/ada' };
  assert.equal(dataDir('Uuli (dev)', where), '/Users/ada/Library/Application Support/Uuli (dev)');
  assert.equal(logsDir(where), '/Users/ada/Library/Logs/Uuli');
});

test('on Windows data lives in APPDATA and logs in LOCALAPPDATA', () => {
  const where = {
    os: 'win32' as const,
    env: { APPDATA: 'D:\\Profiles\\ada\\Roaming', LOCALAPPDATA: 'D:\\Profiles\\ada\\Local' },
    home: 'C:\\Users\\ada'
  };
  assert.equal(dataDir('Uuli', where), 'D:\\Profiles\\ada\\Roaming\\Uuli');
  assert.equal(logsDir(where), 'D:\\Profiles\\ada\\Local\\Uuli\\Logs');
});

test('on Windows without APPDATA or LOCALAPPDATA the folders fall back under the home folder', () => {
  const where = { os: 'win32' as const, env: {}, home: 'C:\\Users\\ada' };
  assert.equal(dataDir('Uuli', where), 'C:\\Users\\ada\\AppData\\Roaming\\Uuli');
  assert.equal(logsDir(where), 'C:\\Users\\ada\\AppData\\Local\\Uuli\\Logs');
});

test('on Linux the folders follow XDG_DATA_HOME and XDG_STATE_HOME', () => {
  const where = {
    os: 'linux' as const,
    env: { XDG_DATA_HOME: '/data/ada', XDG_STATE_HOME: '/state/ada' },
    home: '/home/ada'
  };
  assert.equal(dataDir('Uuli', where), '/data/ada/Uuli');
  assert.equal(logsDir(where), '/state/ada/Uuli');
});

test('on Linux without XDG variables the folders are under ~/.local', () => {
  const where = { os: 'linux' as const, env: {}, home: '/home/ada' };
  assert.equal(dataDir('Uuli', where), '/home/ada/.local/share/Uuli');
  assert.equal(logsDir(where), '/home/ada/.local/state/Uuli');
});

test('on macOS the everyday folders are the ones under the home folder, videos being Movies', async () => {
  const where = { os: 'darwin' as const, env: {}, home: '/Users/ada' };
  const expected: Record<UserFolderKind, string> = {
    desktop: '/Users/ada/Desktop',
    documents: '/Users/ada/Documents',
    downloads: '/Users/ada/Downloads',
    pictures: '/Users/ada/Pictures',
    music: '/Users/ada/Music',
    videos: '/Users/ada/Movies',
    screenshots: '/Users/ada/Pictures/Screenshots'
  };
  for (const [kind, path] of Object.entries(expected))
    assert.equal(await userFolder(kind as UserFolderKind, where), path);
});

// What `reg export` writes for the User Shell Folders key (fictional values): REG_EXPAND_SZ as
// UTF-16 hex wrapped over lines, REG_SZ as quoted text, CRLF line ends.
const SHELL_FOLDERS = String.raw`Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders]
"AppData"="C:\\Users\\ada\\AppData\\Roaming"
"Desktop"=hex(2):44,00,3a,00,5c,00,53,00,79,00,6e,00,63,00,5c,00,54,00,79,00,f6,00,70,00,f6,\
  00,79,00,74,00,e4,00,00,00
"Personal"=hex(2):25,00,55,00,53,00,45,00,52,00,50,00,52,00,4f,00,46,00,49,00,4c,00,45,00,25,\
  00,5c,00,4f,00,6e,00,65,00,44,00,72,00,69,00,76,00,65,00,5c,00,44,00,6f,00,\
  63,00,75,00,6d,00,65,00,6e,00,74,00,73,00,00,00
"{374DE290-123F-4565-9164-39C4925E467B}"=hex(2):25,00,75,00,73,00,65,00,72,00,70,00,72,00,6f,00,66,00,69,00,6c,00,65,00,25,\
  00,5c,00,44,00,6f,00,77,00,6e,00,6c,00,6f,00,61,00,64,00,73,00,00,00
"My Pictures"="E:\\Photos"
"My Music"=hex(2):25,00,4e,00,4f,00,53,00,55,00,43,00,48,00,56,00,41,00,52,00,25,00,5c,00,4d,\
  00,75,00,73,00,69,00,63,00,00,00
"My Video"="Videos"
"{B7BEDE81-DF94-4682-A7D8-57A52620B86F}"="D:\\Sync\\Pictures\\Screenshots"
`.replace(/\n/g, '\r\n');

test('on Windows the folders come from User Shell Folders with %VARIABLES% expanded', () => {
  assert.deepEqual(shellFolderPaths(SHELL_FOLDERS, { USERPROFILE: 'C:\\Users\\ada' }), {
    desktop: 'D:\\Sync\\Työpöytä',
    documents: 'C:\\Users\\ada\\OneDrive\\Documents',
    downloads: 'C:\\Users\\ada\\Downloads',
    pictures: 'E:\\Photos',
    screenshots: 'D:\\Sync\\Pictures\\Screenshots'
    // music names an unknown variable and videos is not absolute: both fall back.
  });
});

test("on Windows a home that is not the user's own keeps every folder under it", async () => {
  const where = { os: 'win32' as const, env: {}, home: 'C:\\Personas\\ada' };
  assert.equal(await userFolder('desktop', where), 'C:\\Personas\\ada\\Desktop');
  assert.equal(await userFolder('videos', where), 'C:\\Personas\\ada\\Videos');
  assert.equal(await userFolder('screenshots', where), 'C:\\Personas\\ada\\Pictures\\Screenshots');
});

const USER_DIRS = `# This file is written by xdg-user-dirs-update
XDG_DESKTOP_DIR="$HOME/Bureau"
XDG_DOWNLOAD_DIR="/data/ada/Downloads"
XDG_MUSIC_DIR="$HOME/"
XDG_TEMPLATES_DIR="$HOME/Templates"
XDG_VIDEOS_DIR="Videos"
`;

test('on Linux the folders come from user-dirs.dirs, a folder set to home meaning none', () => {
  assert.deepEqual(userDirsPaths(USER_DIRS, '/home/ada'), {
    desktop: '/home/ada/Bureau',
    downloads: '/data/ada/Downloads'
  });
});

test('on Linux without user-dirs.dirs every folder is in its usual place', async () => {
  const where = { os: 'linux' as const, env: {}, home: '/nonexistent/ada' };
  assert.equal(await userFolder('documents', where), '/nonexistent/ada/Documents');
  assert.equal(await userFolder('videos', where), '/nonexistent/ada/Videos');
});

test(
  'on Linux a synthetic home is read from its own .config/user-dirs.dirs',
  // A Windows temp path is not a POSIX absolute path, so this runs on macOS and Linux only.
  { skip: process.platform === 'win32' },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'uuli-dirs-'));
    try {
      mkdirSync(join(home, '.config'));
      writeFileSync(join(home, '.config', 'user-dirs.dirs'), USER_DIRS);
      const where = { os: 'linux' as const, env: {}, home };
      assert.equal(await userFolder('desktop', where), posix.join(home, 'Bureau'));
      assert.equal(await userFolder('pictures', where), posix.join(home, 'Pictures'));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
);
