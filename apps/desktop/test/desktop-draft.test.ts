import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collect, packages, draftAssets, managedDesktopAsset } from '../scripts/desktop-draft.mjs';
import { assetsFor } from '../scripts/mac-draft.mjs';

test('only complete version-matched native builds may join the Mac draft', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'uuli-draft-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, 'inputs'),
    out = join(base, 'dist');
  mkdirSync(dir);
  const version = '0.0.17',
    id = '1234-2';
  const files = Object.values(packages(version)).flat();
  assert.equal(files.length, 6);
  const run = () => collect(version, id, dir, out);
  for (const file of files) {
    await assert.rejects(run, /installer set/);
    writeFileSync(join(dir, file), file);
  }
  await run();
  const names = draftAssets(version, id);
  assert.deepEqual(readdirSync(out).sort(), [...names].sort());
  assert.equal(
    readFileSync(join(out, names.at(-1)!), 'utf8')
      .trim()
      .split('\n').length,
    6
  );
  for (const name of names) assert.ok(managedDesktopAsset(name), name);
  const mac = 'Uuli-0.0.17-macOS-arm64-1234-1';
  const macFiles = [
    mac + '.dmg',
    'SHA256SUMS-1234-1.txt',
    mac + '.models.json',
    mac + '.app.tar.gz',
    mac + '.app.tar.gz.sig',
    'latest.json'
  ];
  assert.deepEqual(assetsFor([...names, ...macFiles], version, id), [
    ...macFiles.slice(0, -1),
    ...names,
    'latest.json'
  ]);
  assert.throws(() => assetsFor(macFiles, version, id));
  assert.throws(() => assetsFor([...names, ...macFiles], version, '1234-3'));
  assert.deepEqual(assetsFor(macFiles, version), macFiles);
  writeFileSync(join(dir, 'unreviewed.exe'), 'extra');
  await assert.rejects(run, /installer set/);
});
test('draft cleanup excludes hand-added files and foreign versions are refused', () => {
  for (const name of [
    'installer.exe',
    'Uuli_0.0.17_arm64.deb',
    'SHA256SUMS-user.txt',
    'notes.md',
    'latest.json'
  ])
    assert.ok(!managedDesktopAsset(name));
  assert.throws(() => packages('1.0.0/other'));
  assert.throws(() => draftAssets('1.0.0', 'other'));
});
