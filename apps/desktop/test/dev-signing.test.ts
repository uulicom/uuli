import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildOnly, devIdentity, requireDevClosed } from '../scripts/dev-signing.mjs';

test('Dev uses its configured development certificate across installs and never picks a release identity', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dev-sign-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'identity');
  const dev = 'A'.repeat(40);
  const other = 'B'.repeat(40);
  const release = 'C'.repeat(40);
  const list = () =>
    [
      '  1) ' + dev + ' "Apple Development: Example (ONE)"',
      '  2) ' + other + ' "Apple Development: Sample (TWO)"',
      '  3) ' + release + ' "Developer ID Application: Example (ONE)"',
      '     3 valid identities found'
    ].join('\n');
  assert.equal(devIdentity(undefined, file, list), '-');
  writeFileSync(file, dev.toLowerCase() + '\n');
  assert.equal(devIdentity(undefined, file, list), dev);
  assert.equal(devIdentity(other, file, list), other);
  assert.equal(devIdentity('-', file, list), '-');
  assert.throws(() => devIdentity(release, file, list));
  assert.throws(() => devIdentity(undefined, file, () => ''));
  writeFileSync(file, '');
  assert.throws(() => devIdentity(undefined, file, list));
});

test('Dev never replaces a running launcher or assumes a failed process check means closed', () => {
  assert.doesNotThrow(() => requireDevClosed({ status: 1 }));
  assert.throws(() => requireDevClosed({ status: 0 }), /Quit Uuli Dev/);
  for (const status of [2, 3, null]) assert.throws(() => requireDevClosed({ status }), /check/);
  assert.throws(
    () => requireDevClosed({ status: null, error: new Error('unavailable') }),
    /unavailable/
  );
});

test('Dev build-only verification is explicit and unknown options never install', () => {
  assert.equal(buildOnly([]), false);
  assert.equal(buildOnly(['--build-only']), true);
  assert.throws(() => buildOnly(['--build']));
  assert.throws(() => buildOnly(['--build-only', '--install']));
  assert.throws(() => requireDevClosed({ status: 0 }), /dev:build/);
});
