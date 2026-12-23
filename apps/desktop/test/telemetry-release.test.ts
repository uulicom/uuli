import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { draftAssets } from '../scripts/desktop-draft.mjs';
import {
  buildMap,
  publishedTargets,
  register,
  scopedToken,
  target
} from '../scripts/telemetry-release.mjs';

const commit = '0123456789abcdef'.repeat(2) + '00000000';
const version = '0.0.16';
const release = target(version, commit, 'macos');
test('token scope matches the collector and refuses missing release identity', () => {
  const master = 'x'.repeat(32);
  const key = scopedToken(release, master, 'ABCDEF1234');
  assert.equal(key, createHmac('sha256', master).update('0.0.16:0123456789ab:macos').digest('hex'));
  assert.notEqual(key, scopedToken(target(version, commit, 'linux'), master, ''));
  assert.throws(() => target(version, commit, 'mac'));
  assert.throws(() => target(version, 'short', 'linux'));
  assert.throws(() => scopedToken(release, master, ''));
  assert.throws(() => scopedToken(target(version, commit, 'windows'), master, 'unsigned'));
});
test('registration sends no sources and refuses redirects or non-204 responses', async () => {
  const data = { ...release, active: true, releasedAt: new Date().toISOString() };
  const key = 'y'.repeat(32);
  await register(data, key, async (url: string, opts: RequestInit) => {
    assert.equal(url, 'https://telemetry.uuli.com/v1/admin/builds/register');
    assert.equal(opts.redirect, 'error');
    assert.equal(new Headers(opts.headers).get('authorization'), 'Bearer ' + key);
    assert.deepEqual(JSON.parse(String(opts.body)), data);
    return new Response(null, { status: 204 });
  });
  await assert.rejects(register(data, key, async () => new Response(null, { status: 409 })));
});
test('private index maps only unambiguous names and rejects mismatches and traversal', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'symbol-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const native = 'apps/desktop/src-tauri/src';
  mkdirSync(join(root, native), { recursive: true });
  writeFileSync(join(root, native, 'main.rs'), '');
  mkdirSync(join(root, 'server'));
  const manifest = (path: string) =>
    writeFileSync(
      join(root, 'symbols.json'),
      JSON.stringify({ version, commit, files: { abcdef123456: path } })
    );
  manifest('server/a.js.map');
  const change = (sources: string[]) =>
    writeFileSync(
      join(root, 'server/a.js.map'),
      JSON.stringify({ sources, sourcesContent: ['not-for-upload'] })
    );
  change(['../../src/one.ts']);
  const symbols = buildMap(root, version, commit, root);
  const hash = createHash('sha256')
    .update(native + '/main.rs')
    .digest('hex')
    .slice(0, 12);
  assert.deepEqual(symbols, { abcdef123456: 'apps/core/src/one.ts', [hash]: native + '/main.rs' });
  change(['../../src/one.ts', '/Users/private/two.ts']);
  assert.equal(buildMap(root, version, commit, root).abcdef123456, 'apps/core/build/server/a.js');
  assert.throws(() => buildMap(root, '1.0.0', commit, root));
  manifest('server/../secret.js.map');
  assert.throws(() => buildMap(root, version, commit, root));
});

test('published assets select exactly the staged platforms, with a stable build ID per CPU', () => {
  const mac = [{ name: 'Uuli-' + version + '-macOS-arm64-1234-1.dmg' }];
  const all = [...mac, ...draftAssets(version, '1234-2').map((name) => ({ name }))];
  assert.deepEqual(publishedTargets(version, commit, mac), [release]);
  const targets = publishedTargets(version, commit, all);
  const x64 = createHash('sha256')
    .update(commit + ':x64')
    .digest('hex')
    .slice(0, 12);
  assert.deepEqual(targets, [
    release,
    { ...release, platform: 'windows' },
    { ...release, platform: 'windows', build: x64 },
    { ...release, platform: 'linux' },
    { ...release, platform: 'linux', build: x64 }
  ]);
  const tokens = targets.map((identity) =>
    scopedToken(
      identity,
      'x'.repeat(32),
      identity.platform === 'macos' ? 'ABCDEF1234' : 'New Altitude, Inc.'
    )
  );
  assert.equal(new Set(tokens).size, targets.length);
  assert.throws(() => publishedTargets(version, commit, all.slice(1)), /Mac installer/);
  assert.throws(() => publishedTargets(version, commit, all.slice(0, -1)), /Incomplete/);
  assert.throws(
    () => publishedTargets(version, commit, [...all, { name: 'SHA256SUMS-desktop-1234-1.txt' }]),
    /mixed/
  );
  assert.throws(() => target(version, commit, 'windows', 'arm'));
  assert.throws(() => target(version, commit, 'macos', 'x64'));
  assert.throws(() =>
    scopedToken(target(version, commit, 'windows'), 'x'.repeat(32), 'New Altitude')
  );
});
