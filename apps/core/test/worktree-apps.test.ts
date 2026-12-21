import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appBundle, appChoices, preferredApp } from '../src/lib/chats/worktree-apps.ts';
import { findSettings, sectionFor } from '../src/lib/settings/catalog.ts';

test('worktree launches accept supported destinations only', () => {
  assert.equal(appBundle('Warp'), 'dev.warp.Warp-Stable');
  assert.equal(appBundle('VS Code'), 'com.microsoft.VSCode');
  assert.equal(appBundle('Finder'), 'com.apple.finder');
  for (const unsafe of [
    'toString',
    '__proto__',
    '/tmp/untrusted.app',
    'com.apple.Terminal',
    'Terminal -e'
  ])
    assert.equal(appBundle(unsafe), undefined);
  assert.deepEqual(
    appChoices([
      'dev.warp.Warp-Stable',
      'com.microsoft.VSCode',
      'com.apple.Terminal',
      'org.example.Other',
      'com.microsoft.VSCode'
    ]),
    { terminal: ['Terminal', 'Warp'], editor: ['VS Code'] }
  );
});
test('editor preferences survive an upgrade and never choose a terminal', () => {
  for (const name of ['VS Code', 'Cursor', 'Zed', 'Finder'])
    assert.equal(preferredApp('editor', name), name);
  assert.equal(preferredApp('terminal', 'Warp'), 'Warp');
  assert.equal(preferredApp('terminal', 'Cursor'), 'Terminal');
  assert.equal(preferredApp('editor', 'Warp'), 'VS Code');
  assert.equal(preferredApp('editor', null), 'VS Code');
});
test('default apps can be found in Mac Desktop settings', () => {
  assert.equal(sectionFor('developer-tools')[0], 'actions');
  for (const q of ['Warp', 'VS Code', 'default terminal', 'code editor']) {
    assert.equal(findSettings(q, false, 'darwin', true)[0]?.id, 'developer-tools');
    assert.ok(!findSettings(q, false, 'darwin', false).some((v) => v.id === 'developer-tools'));
  }
});
