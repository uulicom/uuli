// Windows only: finding a tool there means reading real `.exe` and `.cmd` files in a
// Windows folder. On macOS and Linux a tool is found by name, as before the port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envPath, findTool, os, spawnTool, toolIn } from '../src/index.ts';

test('a PATH override takes precedence over inherited Windows Path, including an empty override', () => {
  assert.equal(envPath({ Path: 'inherited', PATH: 'selected' }), 'selected');
  assert.equal(envPath({ Path: 'inherited', PATH: '' }), '');
  assert.equal(envPath({ Path: 'inherited' }), 'inherited');
});

const skip = os !== 'win32' && 'finding .exe and .cmd tools only happens on Windows';

/** What npm writes as `<name>.cmd` for a package's command, pointing at `script`. */
const npmLauncher = (script: string) => `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*
`;

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-tools-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a Windows tool installed as an .exe is started directly', { skip }, (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'git.exe'), '');
  assert.deepEqual(toolIn(dir, 'git', 'win32'), { file: join(dir, 'git.exe'), args: [] });
});

test(
  'an npm .cmd launcher runs its script with this Node, never through cmd.exe',
  { skip },
  (t) => {
    const dir = tempDir(t);
    mkdirSync(join(dir, 'node_modules', 'pretend-tool'), { recursive: true });
    const script = join(dir, 'node_modules', 'pretend-tool', 'cli.js');
    writeFileSync(script, '');
    writeFileSync(join(dir, 'pretend.cmd'), npmLauncher('node_modules\\pretend-tool\\cli.js'));
    assert.deepEqual(toolIn(dir, 'pretend', 'win32'), { file: process.execPath, args: [script] });
  }
);

test('an npm launcher with a node.exe beside it uses that node.exe', { skip }, (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'cli.mjs'), '');
  writeFileSync(join(dir, 'node.exe'), '');
  writeFileSync(join(dir, 'pretend.cmd'), npmLauncher('cli.mjs'));
  assert.deepEqual(toolIn(dir, 'pretend', 'win32'), {
    file: join(dir, 'node.exe'),
    args: [join(dir, 'cli.mjs')]
  });
});

test('a batch file that is not an npm launcher counts as not installed', { skip }, (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'pretend.cmd'), '@ECHO off\r\necho %*\r\n');
  writeFileSync(join(dir, 'other.bat'), npmLauncher('missing\\cli.js'));
  assert.equal(toolIn(dir, 'pretend', 'win32'), null);
  assert.equal(toolIn(dir, 'other', 'win32'), null);
});

test('findTool takes the first folder that holds the tool', { skip }, (t) => {
  const first = tempDir(t);
  const second = tempDir(t);
  writeFileSync(join(second, 'git.exe'), '');
  writeFileSync(join(first, 'git.exe'), '');
  assert.equal(
    findTool('git', ['', join(first, 'none'), first, second], 'win32')?.file,
    join(first, 'git.exe')
  );
});

test(
  'spawnTool starts an npm launcher found on the PATH and passes arguments untouched',
  { skip },
  async (t) => {
    const dir = tempDir(t);
    writeFileSync(
      join(dir, 'cli.js'),
      'process.stdout.write(JSON.stringify(process.argv.slice(2)));'
    );
    writeFileSync(join(dir, 'echo-args.cmd'), npmLauncher('cli.js'));
    const args = ['a & b', 'line one\nline two', '%PATH%', '"quoted"'];
    // Windows spells the key Path; the tool must be found on it, and only on it.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH')
    );
    env.Path = dir;
    const child = spawnTool('echo-args', args, { env });
    let out = '';
    child.stdout?.on('data', (d) => (out += d));
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(code, 0);
    assert.deepEqual(JSON.parse(out), args);
  }
);
