import { test } from 'node:test';
import assert from 'node:assert/strict';
import { destinations, launchEnvironment, openProjectApp } from '../src/lib/server/project-apps.ts';

test('desktop launchers keep the worktree in one argument and use fixed executables', async () => {
  const folder = '/home/me/Project A & B';
  for (const app of destinations('linux', {})) {
    assert.ok(app.file.startsWith('/usr/bin/') || app.file.startsWith('/snap/bin/'));
    assert.equal(app.args(folder).filter((arg) => arg.endsWith(folder)).length, 1);
  }
  const windows = destinations('win32', {
    LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files'
  });
  assert.deepEqual(windows[0].args('C:\\Test Folder'), ['-d', 'C:\\Test Folder']);
  assert.equal(destinations('win32', { LOCALAPPDATA: 'relative' }).length, 0);
  assert.deepEqual(destinations('darwin'), []);
  for (const app of ['__proto__', '/bin/bash', 'cmd.exe', 'code --exec', 'Terminal -e'])
    assert.equal(await openProjectApp(app, folder), false);
});
test('launchers pass the desktop session without inheriting tokens or node hooks', () => {
  const env = launchEnvironment('linux', {
    DISPLAY: ':0',
    NODE_OPTIONS: '--require ./unknown',
    UULI_SECRET: 'private',
    PATH: './bad',
    GH_TOKEN: 'private'
  });
  assert.deepEqual(env, { DISPLAY: ':0', PATH: '/usr/local/bin:/usr/bin:/bin' });
});
