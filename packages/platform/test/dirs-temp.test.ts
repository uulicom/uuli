// A sandbox never reads the signed-in user's actual shell folders. Even when
// testing the live branch, stand in for reg.exe with a fictional UTF-16 export.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

let sandbox = true;
let calls = 0;
mock.module('../src/sandbox.ts', { exports: { isSandboxed: () => sandbox } });
mock.module('../src/exec.ts', {
  exports: {
    run: async (_exe: string, args: string[]) => {
      calls++;
      const path = args[2]!;
      await writeFile(path, '"Personal"="Q:\\\\Demo\\\\My Documents"\r\n', 'utf16le');
      return { ok: true };
    }
  }
});
const { redirectedFolder, userFolder } = await import('../src/dirs.ts');

test('a Windows folder outside the profile needs a choice, even on a local drive', async () => {
  const home = 'C:\\Users\\Fictional';
  for (const path of [
    '\\\\host\\Home\\Downloads',
    'C:\\Mac\\Home\\Documents',
    'D:\\Files',
    'C:\\Users\\Fictional2',
    'C:\\Users\\Fictional\\..\\Desktop',
    home
  ]) {
    assert.equal(await redirectedFolder(path, home, 'win32'), true, path);
  }
  assert.equal(
    await redirectedFolder('C:\\Users\\Fictional\\OneDrive\\Documents', home, 'win32'),
    false
  );
  assert.equal(await redirectedFolder('/Users/demo/Documents', '/Users/demo', 'darwin'), false);
});

test(
  'a junction inside a Windows profile may redirect a child to a share',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'uuli-redirect-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const home = join(root, 'user');
    await mkdir(home);
    await mkdir(join(root, 'host'));
    await symlink(join(root, 'host'), join(home, 'shared'), 'junction');
    assert.equal(await redirectedFolder(join(home, 'shared', 'Desktop'), home), true);
    assert.equal(await redirectedFolder(join(home, 'Documents'), home), false);
  }
);

test(
  'Windows ignores registry redirects in a sandbox, retries a failed export, and shares one successful lookup',
  { skip: process.platform !== 'win32' },
  async () => {
    const fallback = join(homedir(), 'Documents');
    assert.equal(await userFolder('documents'), fallback);
    assert.equal(calls, 0);
    sandbox = false;
    const saved = {
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      UULI_SCAN_HOME: process.env.UULI_SCAN_HOME
    };
    try {
      process.env.UULI_SCAN_HOME = homedir();
      assert.equal(await userFolder('documents'), fallback);
      assert.equal(calls, 0);
      delete process.env.UULI_SCAN_HOME;
      const missing = join(tmpdir(), 'uuli-no-such-temp-' + process.pid);
      process.env.TEMP = missing;
      process.env.TMP = missing;
      assert.equal(await userFolder('documents'), fallback);
      assert.equal(calls, 0);
      Object.assign(process.env, { TEMP: saved.TEMP, TMP: saved.TMP });
      const found = await Promise.all([userFolder('documents'), userFolder('documents')]);
      assert.deepEqual(found, ['Q:\\Demo\\My Documents', 'Q:\\Demo\\My Documents']);
      assert.equal(calls, 1);
      sandbox = true;
      assert.equal(await userFolder('documents'), fallback);
    } finally {
      sandbox = true;
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }
);
