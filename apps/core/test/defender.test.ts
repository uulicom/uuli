// Defender looks for broad browser extensions in the same four Chromium browsers whose history
// Uuli reads, taken from that one list, under the names it showed before. Nothing here reads the
// real home folder.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionRoots } from '../src/lib/server/defender.ts';

test("Defender checks each Chromium browser's extensions under the same four names and folders", () => {
  assert.deepEqual(extensionRoots('/Users/ana'), [
    { browser: 'Microsoft Edge', base: '/Users/ana/Library/Application Support/Microsoft Edge' },
    { browser: 'Google Chrome', base: '/Users/ana/Library/Application Support/Google/Chrome' },
    {
      browser: 'Brave',
      base: '/Users/ana/Library/Application Support/BraveSoftware/Brave-Browser'
    },
    { browser: 'Arc', base: '/Users/ana/Library/Application Support/Arc/User Data' }
  ]);
});
