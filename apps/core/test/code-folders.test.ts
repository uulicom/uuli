// Finding folders of git repositories, in temp folders standing in for a home folder and a
// drive's root. Every name here is invented.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { os } from '@uuli/platform';
import { codeFoldersUnder, findCodeFolders, fixedDrives } from '../src/lib/server/code-folders.ts';

const root = mkdtempSync(join(tmpdir(), 'uuli-code-folders-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** A git repository at `parts` under `base`. */
function repo(base: string, ...parts: string[]): void {
  mkdirSync(join(base, ...parts, '.git'), { recursive: true });
}

const home = join(root, 'home');
const drive = join(root, 'drive');
repo(home, 'projects', 'orchard');
repo(home, 'Windows', 'tiles');
repo(drive, 'code', 'alpha');
repo(drive, 'Mac', 'Home', 'garden');
repo(drive, 'code', 'team', 'beta');
repo(drive, 'code', 'team', 'gamma');
repo(drive, 'Windows', 'System32');
repo(drive, 'Program Files', 'Tool');
repo(drive, 'Users', 'sam', 'orchard');
repo(drive, '$Recycle.Bin', 'old');

test("a folder of repositories at a drive's root is offered, and Windows' own folders are not", async () => {
  const until = Date.now() + 3000;
  const found = await codeFoldersUnder([
    { path: drive, drive: true, until },
    { path: home, drive: false, until }
  ]);
  assert.deepEqual(found, [
    { name: 'code', path: join(drive, 'code'), repos: 3 },
    { name: 'projects', path: join(home, 'projects'), repos: 1 },
    { name: 'Windows', path: join(home, 'Windows'), repos: 1 }
  ]);
});

test(
  "on Windows, repositories in the home folder's AppData are never offered as code",
  { skip: os === 'win32' ? false : 'AppData is a Windows folder; the Mac skips Library' },
  async () => {
    const profile = join(root, 'profile');
    repo(profile, 'AppData', 'Local', 'Temp', 'cloned-by-a-tool');
    repo(profile, 'AppData', 'Roaming', 'editor', 'extension');
    repo(profile, 'code', 'garden');
    const found = await codeFoldersUnder([
      { path: profile, drive: false, until: Date.now() + 3000 }
    ]);
    assert.deepEqual(found, [{ name: 'code', path: join(profile, 'code'), repos: 1 }]);
  }
);

test("each folder's walk stops once its own time is up", async () => {
  const found = await codeFoldersUnder([
    { path: drive, drive: true, until: Date.now() - 1 },
    { path: home, drive: false, until: Date.now() + 3000 }
  ]);
  assert.deepEqual(
    found.map((f) => f.name),
    ['projects', 'Windows']
  );
});

test(
  'the drive list comes from Windows PowerShell itself, never a powershell.exe earlier on PATH',
  { skip: os === 'win32' ? false : 'drives are listed on Windows only' },
  async (t) => {
    // A copy of whoami.exe named powershell.exe stands in for a program planted on PATH: it
    // prints an account name, never a drive.
    const planted = join(root, 'planted');
    mkdirSync(planted);
    copyFileSync(
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'),
      join(planted, 'powershell.exe')
    );
    const path = process.env.PATH;
    process.env.PATH = `${planted}${delimiter}${path ?? ''}`;
    t.after(() => (process.env.PATH = path));
    const drives = await fixedDrives(20_000);
    assert.ok(
      drives.includes(`${process.env.SystemDrive ?? 'C:'}\\`),
      'the system drive is listed'
    );
  }
);

test('a folder the walk must not open is never opened', async () => {
  const found = await codeFoldersUnder([
    {
      path: home,
      drive: false,
      until: Date.now() + 3000,
      skip: (d) => d === join(home, 'projects')
    }
  ]);
  assert.deepEqual(
    found.map((f) => f.name),
    ['Windows']
  );
});

test('callers that arrive while a walk is running share it, and a finished walk is kept', async () => {
  let walks = 0;
  let finish: () => void = () => {};
  const walk = () => {
    walks++;
    return new Promise<{ name: string; path: string; repos: number }[]>((resolve) => {
      finish = () => resolve([{ name: 'code', path: join(root, 'code'), repos: 1 }]);
    });
  };
  const first = findCodeFolders(walk);
  const second = findCodeFolders(walk);
  // Each caller first reads which folders macOS allows; then the walk starts.
  await new Promise((r) => setImmediate(r));
  finish();
  assert.deepEqual(await first, await second);
  assert.equal(walks, 1);
  await findCodeFolders(walk);
  assert.equal(walks, 1, 'the answer is kept for ten minutes');
});
