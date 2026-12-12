// The one PowerShell runner. A copy of Windows' own whoami.exe, named powershell.exe and put
// first on PATH, stands in for one another program planted there: it must never be started.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { os, powershellJson } from '../src/index.ts';

const onWindows = { skip: os === 'win32' ? false : 'Windows PowerShell is on Windows only' };

/** Puts a stand-in powershell.exe first on PATH until the test ends. */
function plantOnPath(t: TestContext): void {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uuli-powershell-test-')));
  copyFileSync(
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'),
    join(dir, 'powershell.exe')
  );
  const path = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${path ?? ''}`;
  t.after(() => {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  });
}

test(
  'PowerShell is started by its full path, never a powershell.exe earlier on PATH',
  onWindows,
  async (t) => {
    plantOnPath(t);
    // whoami would print an account name or an error, never this JSON.
    assert.deepEqual(await powershellJson("ConvertTo-Json -Compress @('Työpöytä', 2)", 20_000), [
      'Työpöytä',
      2
    ]);
  }
);

test('a script that prints no JSON or fails answers null', onWindows, async () => {
  assert.equal(await powershellJson("Write-Output 'not json'", 20_000), null);
  assert.equal(await powershellJson("throw 'stopped'", 20_000), null);
});
