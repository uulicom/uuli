import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

test('the app uses styled pickers instead of native select controls', () => {
  const cwd = join(import.meta.dirname, '../src');
  const native = globSync('**/*.svelte', { cwd }).filter((file) =>
    /<select(?=[\s>])/i.test(readFileSync(join(cwd, file), 'utf8'))
  );
  assert.deepEqual(
    native,
    [],
    'Use #lib/ui/Dropdown.svelte for app menus. Found native selects in ' + native.join(', ')
  );
});
