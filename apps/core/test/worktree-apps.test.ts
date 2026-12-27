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
  assert.equal(preferredApp('terminal', 'Terminal'), 'Terminal');
  assert.equal(preferredApp('terminal', 'Cursor'), 'Uuli (built-in)');
  assert.equal(preferredApp('terminal', null), 'Uuli (built-in)');
  assert.equal(appBundle('Uuli (built-in)'), undefined);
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

const day = 86400000;
const now = new Date('2026-12-01T00:00:00Z');
const span = (app: string, ms: number, daysAgo = 2) => {
  const start = now.getTime() - daysAgo * day;
  return { app, start, end: start + ms };
};

test('highest 30-day share wins per category even if the last 15 days differ', () => {
  assert.deepEqual(
    onboardingApps(
      installed('iTerm', 'Terminal', 'Warp', 'Cursor', 'Visual Studio Code', 'Zed'),
      [
        span('iTerm2', 200, 25),
        span('Warp', 400),
        span('Terminal', 400),
        span('iTerm', 201, 24),
        span('Visual Studio Code', 10000),
        span('Cursor', 10001, 21),
        span('Ghostty', 50000),
        span('Other', 999999)
      ],
      now
    ),
    { terminal: 'iTerm2', editor: 'Cursor' }
  );
});

test('a 30-day tie uses the last 15 days, clipping a session across the cutoff', () => {
  assert.deepEqual(
    onboardingApps(
      installed('Terminal', 'Warp', 'Ghostty'),
      [span('Terminal', day, 15.5), span('Warp', day, 10), span('Ghostty', day - 1, 3)],
      now
    ),
    { terminal: 'Warp' }
  );
});

test('a second tie uses the latest recorded opening, then foreground activity if unavailable', () => {
  const list = installed('Cursor', 'Visual Studio Code');
  const usage = [span('Cursor', 20, 9), span('Visual Studio Code', 20, 1)];
  assert.deepEqual(
    onboardingApps(
      list.map((item, i) => ({ ...item, at: new Date(+now - (i + 1) * day).toISOString() })),
      usage,
      now
    ),
    { editor: 'Cursor' }
  );
  assert.deepEqual(onboardingApps(list, usage, now), { editor: 'VS Code' });
});

test('only visible apps qualify and a sole installed app needs no time history', () => {
  assert.deepEqual(onboardingApps([], [span('Cursor', 999)], now), {});
  assert.deepEqual(onboardingApps(installed('Warp', 'Zed'), [], now), {
    terminal: 'Warp',
    editor: 'Zed'
  });
});

test('only the first setup can save defaults and no usage data is returned', async () => {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  assert.deepEqual(await onboardingDefaults(mem), {});
  await saveOnboardingApps(mem, { editor: 'VS Code', terminal: 'Warp' });
  await saveOnboardingApps(mem, { editor: 'Cursor', terminal: 'Terminal' });
  assert.deepEqual(await onboardingDefaults(mem), { editor: 'VS Code', terminal: 'Warp' });
});
