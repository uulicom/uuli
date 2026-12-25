import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

test('Keep Awake is available on every desktop and only from the main app', () => {
  const folder = new URL('../src-tauri/capabilities/', import.meta.url);
  const grants = readdirSync(folder)
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(new URL(file, folder), 'utf8')))
    .filter((capability) =>
      capability.permissions.some((name: string) => name.startsWith('allow-awake-'))
    );
  assert.equal(grants.length, 1);
  const [grant] = grants;
  assert.equal(grant.platforms, undefined);
  assert.deepEqual(grant.windows, ['main']);
  assert.equal(grant.local, false);
  assert.deepEqual(grant.remote.urls, ['http://127.0.0.1:*']);
  assert.deepEqual(grant.permissions.sort(), [
    'allow-awake-extend',
    'allow-awake-start',
    'allow-awake-status',
    'allow-awake-stop',
    'allow-awake-update'
  ]);
});
