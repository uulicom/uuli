import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkoutName, checkoutSlug, registrationName } from '../src/actions/worktree-indexing.ts';

test('new checkout names preserve branch slugs and old registration names', () => {
  const old = 'orchard-123456abcdef';
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const name = checkoutName(old, platform);
    assert.equal(checkoutSlug(name, platform), old);
    assert.equal(checkoutSlug(old, platform), old);
    assert.equal(registrationName(old, platform), old);
    assert.equal(registrationName(name, platform), platform === 'linux' ? '-' + old : name);
    for (const invalid of [
      '../' + name,
      '.' + '.' + old,
      old + '.noindex.noindex',
      name + '/sub',
      '.git',
      'untagged',
      old + '.tmp'
    ])
      assert.equal(checkoutSlug(invalid, platform), undefined);
  }
  assert.equal(checkoutSlug('.' + old, 'darwin'), undefined);
  assert.equal(checkoutSlug(old + '.noindex', 'linux'), undefined);
});
