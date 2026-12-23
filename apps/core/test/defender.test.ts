// Defender looks for broad browser extensions in the same Chromium browsers whose history
// Uuli reads, taken from that one list, under the names it showed before. Nothing here reads the
// real home folder.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { os } from '@uuli/platform';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
import { extensionFinding, extensionRoots } from '../src/lib/server/defender.ts';

test("Defender checks each Chromium browser's extensions in its own folder", () => {
  if (os === 'linux') {
    assert.deepEqual(extensionRoots('/home/ana'), [
      { browser: 'Microsoft Edge', base: '/home/ana/.config/microsoft-edge' },
      { browser: 'Google Chrome', base: '/home/ana/.config/google-chrome' },
      { browser: 'Brave', base: '/home/ana/.config/BraveSoftware/Brave-Browser' },
      { browser: 'Chromium', base: '/home/ana/.config/chromium' }
    ]);
    return;
  }
  assert.deepEqual(extensionRoots('/Users/ana'), [
    { browser: 'Microsoft Edge', base: '/Users/ana/Library/Application Support/Microsoft Edge' },
    { browser: 'Google Chrome', base: '/Users/ana/Library/Application Support/Google/Chrome' },
    {
      browser: 'Brave',
      base: '/Users/ana/Library/Application Support/BraveSoftware/Brave-Browser'
    },
    { browser: 'Vivaldi', base: '/Users/ana/Library/Application Support/Vivaldi' },
    { browser: 'Dia', base: '/Users/ana/Library/Application Support/Dia/User Data' },
    { browser: 'Comet', base: '/Users/ana/Library/Application Support/Comet' },
    { browser: 'Atlas', base: '/Users/ana/Library/Application Support/com.openai.atlas' },
    { browser: 'Arc', base: '/Users/ana/Library/Application Support/Arc/User Data' }
  ]);
});

test('Defender groups broad extensions by browser, counting an ID only once across profiles', () => {
  const home = useThrowawayHome('defender-groups');
  const [edge, chrome, brave] = extensionRoots(home);
  function add(
    browser: { base: string },
    id: string,
    name: string,
    profile = 'Default',
    wide = true
  ) {
    const dir = join(browser.base, profile, 'Extensions', id, '1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'manifest.json'),
      JSON.stringify({ name, host_permissions: wide ? ['<all_urls>'] : ['https://example.com/*'] })
    );
  }
  assert.equal(extensionFinding(home), undefined);
  add(brave, 'narrow', 'One site', 'Default', false);
  assert.equal(extensionFinding(home)?.level, 'good');
  add(edge, 'common', 'Zebra (Beta)');
  add(edge, 'common', 'Zebra (Beta)', 'Profile 1');
  add(edge, 'another', 'Alpine');
  add(chrome, 'common', 'Zebra (Beta)');
  const result = extensionFinding(home);
  assert.match(result!.title, /^3 browser extensions/);
  assert.deepEqual(result?.extensions, [
    { browser: 'Microsoft Edge', names: ['Alpine', 'Zebra (Beta)'] },
    { browser: 'Google Chrome', names: ['Zebra (Beta)'] }
  ]);
  assert.ok(!JSON.stringify(result).includes(home));
  for (let i = 0; i < 32; i++) add(brave, 'ext-' + i, 'Sample ' + i);
  assert.equal(extensionFinding(home)?.extensions?.[2].names.length, 32);
});
