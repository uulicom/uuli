import { spawn, type ChildProcess } from 'node:child_process';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { os, run, spawnTool } from '../src/index.ts';
import { rootedWithoutDrive } from '../src/exec.ts';

const onWindows = { skip: os === 'win32' ? false : 'a Windows rule' };

/**
 * A temp folder holding `uuli-probe.exe`, a copy of Windows' own `whoami.exe`: a harmless
 * program that prints the account name, standing in for one another account planted.
 */
function standIn(t: TestContext): { dir: string; exe: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-exec-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const exe = join(dir, 'uuli-probe.exe');
  copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), exe);
  return { dir, exe };
}

/** `path` with its drive letter taken off: `\Users\...`, read from the current drive's root. */
const withoutDrive = (path: string) => path.replace(/^[a-zA-Z]:/, '');

/** What a child said and did: whether it printed anything, then its error and close. */
function outcome(child: ChildProcess): Promise<{ printed: boolean; events: string[] }> {
  return new Promise((resolve) => {
    let printed = false;
    const events: string[] = [];
    child.stdout?.on('data', () => (printed = true));
    child.on('error', (e: NodeJS.ErrnoException) => events.push(`error ${e.code}`));
    child.on('close', (code) => {
      events.push(`close ${code}`);
      resolve({ printed, events });
    });
  });
}

test('only on Windows, and only a path with no drive and no share, counts as from the drive root', () => {
  for (const file of ['/usr/bin/mdls', '/opt/homebrew/bin/brew', '\\usr\\bin\\mdls', '//usr/bin'])
    assert.equal(rootedWithoutDrive(file, 'win32'), true, file);
  for (const file of [
    'C:\\usr\\bin\\mdls.exe',
    'c:/tools/git.exe',
    '\\\\server\\share\\a.exe',
    'git'
  ])
    assert.equal(rootedWithoutDrive(file, 'win32'), false, file);
  // The Mac and Linux run every path as before.
  for (const o of ['darwin', 'linux'] as const)
    assert.equal(rootedWithoutDrive('/usr/bin/mdls', o), false, o);
});

test(
  'on Windows run never starts a program named from the drive root, though one is there',
  onWindows,
  async (t) => {
    const { dir, exe } = standIn(t);
    const ran = await run(exe, []);
    assert.ok(ran.ok && ran.stdout.trim(), 'the stand-in runs when its drive is named');
    const missing = await run(join(dir, 'not-there.exe'), []);
    assert.deepEqual(missing, { ok: false, stdout: '', stderr: '', code: null, timedOut: false });
    // `\Users\...\uuli-probe.exe` and `/Users/.../uuli-probe` name the same file on this drive.
    const noDrive = withoutDrive(exe);
    for (const file of [noDrive, noDrive.replaceAll('\\', '/').replace(/\.exe$/, '')])
      assert.deepEqual(await run(file, []), missing, file);
  }
);

test(
  'on Windows spawnTool starts nothing from the drive root and answers as a missing program',
  onWindows,
  async (t) => {
    const { dir, exe } = standIn(t);
    // Windows spells it `Path`; the child gets exactly one PATH.
    const env = (path: string) => ({
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH')
      ),
      PATH: path
    });
    const started = await outcome(spawnTool('uuli-probe', [], { env: env(dir) }));
    assert.deepEqual(
      started,
      { printed: true, events: ['close 0'] },
      'found on a PATH folder with its drive'
    );
    // Node's own answer for a program that is not there; nothing is started to get it.
    const missing = await outcome(spawn('uuli-no-such-program', [], { windowsHide: true }));
    assert.deepEqual(missing.events.slice(0, 1), ['error ENOENT']);
    assert.equal(missing.printed, false);
    const noDrive = withoutDrive(exe);
    assert.deepEqual(
      await outcome(spawnTool(noDrive, [])),
      missing,
      'named by a path with no drive'
    );
    assert.deepEqual(
      await outcome(spawnTool('uuli-probe', [], { env: env(withoutDrive(dir)) })),
      missing,
      'found only on a PATH folder with no drive'
    );
    assert.deepEqual(
      await outcome(spawnTool('uuli-probe', [], { env: env(join(dir, 'empty')), cwd: dir })),
      missing,
      'in the working folder only: Windows would look there for a name, Uuli does not'
    );
  }
);
