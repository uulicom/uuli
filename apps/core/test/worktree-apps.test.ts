import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appBundle, appChoices, preferredApp } from '../src/lib/chats/worktree-apps.ts';
import { findSettings, sectionFor } from '../src/lib/settings/catalog.ts';

import { useThrowawayHome } from './home.ts';
import {
  onboardingApps,
  onboardingDefaults,
  saveOnboardingApps
} from '../src/lib/server/developer-apps.ts';

useThrowawayHome('worktree-apps');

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

const installed = (...names: string[]) =>
  names.map((label) => ({ kind: 'app', source: 'apps', label }) as const);

test('chooses the highest share within each category, including split names and close shares', () => {
  assert.deepEqual(
    onboardingApps(installed('iTerm', 'Terminal', 'Warp', 'Cursor', 'Visual Studio Code', 'Zed'), [
      { app: 'iTerm2', ms: 200 },
      { app: 'Warp', ms: 400 },
      { app: 'Terminal', ms: 400 },
      { app: 'iTerm', ms: 201 },
      { app: 'Visual Studio Code', ms: 10000 },
      { app: 'Cursor', ms: 10001 },
      { app: 'Ghostty', ms: 50000 },
      { app: 'Other', ms: 999999 }
    ]),
    { terminal: 'iTerm2', editor: 'Cursor' }
  );
});
test('only visible apps qualify and a tie or missing time uses a stable installed choice', () => {
  assert.deepEqual(onboardingApps([], [{ app: 'Cursor', ms: 999 }]), {});
  assert.deepEqual(onboardingApps(installed('Warp', 'Zed'), []), {
    terminal: 'Warp',
    editor: 'Zed'
  });
  assert.deepEqual(
    onboardingApps(installed('Warp', 'Terminal', 'Cursor', 'Visual Studio Code'), [
      { app: 'Terminal', ms: 9 },
      { app: 'Warp', ms: 9 },
      { app: 'Xcode', ms: 10 }
    ]),
    { terminal: 'Terminal', editor: 'VS Code' }
  );
});

test('only the first setup can save defaults and no usage data is returned', async () => {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  assert.deepEqual(await onboardingDefaults(mem), {});
  await saveOnboardingApps(mem, { editor: 'VS Code', terminal: 'Warp' });
  await saveOnboardingApps(mem, { editor: 'Cursor', terminal: 'Terminal' });
  assert.deepEqual(await onboardingDefaults(mem), { editor: 'VS Code', terminal: 'Warp' });
});
