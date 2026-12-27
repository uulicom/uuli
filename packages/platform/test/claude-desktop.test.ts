import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { combinePath } from '../src/path-list.ts';
import { desktopRuntime, windowsDesktopClaude } from '../src/claude-desktop.ts';

function setup(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'Uuli Test User ')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const local = join(home, 'AppData', 'Local');
  const roaming = join(home, 'AppData', 'Roaming');
  const modern = join(local, 'Claude-Data', 'claude_pzs8sxrjxfjjc', 'claude-code');
  const packaged = join(
    local,
    'Packages',
    'Claude_pzs8sxrjxfjjc',
    'LocalCache',
    'Roaming',
    'Claude',
    'claude-code'
  );
  const classic = join(roaming, 'Claude', 'claude-code');
  const file = (dir: string, name = 'claude.exe', data = 'fixture') => {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, name);
    writeFileSync(path, data);
    return path;
  };
  return {
    home,
    local,
    modern,
    packaged,
    classic,
    file,
    find: () => desktopRuntime(local, roaming)
  };
}

test('Desktop runtimes follow numeric version changes and ignore incomplete updates', (t) => {
  const { modern, packaged, classic, file, find } = setup(t);
  const first = file(join(classic, '2.1.9'));
  assert.equal(find(), first);
  const second = file(join(packaged, '2.1.99'));
  assert.equal(find(), second);
  const current = file(join(modern, '2.1.358', '012345abcdef'));
  file(join(modern, '2.1.359', 'deadcafe0001'), 'claude.exe', '');
  assert.equal(find(), current);
  rmSync(current);
  assert.equal(find(), second);
  const updated = file(join(modern, '2.1.359', 'deadcafe0001'));
  assert.equal(find(), updated);
});

test('Desktop discovery ignores GUI apps, other packages, arbitrary folders and launchers', (t) => {
  const { local, modern, file, find } = setup(t);
  file(join(local, 'Programs', 'Claude'), 'Claude.exe');
  file(join(local, 'Claude-Data', 'claude_wrong', 'claude-code', '3.0.0'));
  file(join(modern, 'latest'));
  file(join(modern, '3.0.0', 'plugins'));
  file(join(modern, '3.0.0', '123456789abc'), 'claude.cmd');
  file(join(modern, '3.0.0'), 'codex.exe');
  assert.equal(find(), null);
});

test('a linked version cannot redirect discovery outside Desktop', (t) => {
  const { local, modern, file, find } = setup(t);
  const other = join(local, 'other');
  file(other);
  mkdirSync(modern, { recursive: true });
  symlinkSync(other, join(modern, '2.1.358'), 'junction');
  assert.equal(find(), null);
});

test(
  'only the normal Windows provider search can use a bundled CLI',
  { skip: process.platform !== 'win32' },
  (t) => {
    const { home, local, modern, file } = setup(t);
    const cli = file(join(modern, '2.1.358', '012345abcdef'));
    const env = { USERPROFILE: home, LOCALAPPDATA: local };
    const dirs = combinePath('win32', '', home, env);
    assert.equal(windowsDesktopClaude(dirs, env), cli);
    assert.equal(windowsDesktopClaude([], env), null);
    assert.equal(windowsDesktopClaude(dirs, { ...env, UULI_SANDBOX: '1' }), null);
    assert.equal(windowsDesktopClaude(dirs, { ...env, LOCALAPPDATA: 'relative' }), null);
  }
);
