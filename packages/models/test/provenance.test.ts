import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readManifest, shippingNames } from '../scripts/shipping.ts';
import { provenance } from '../scripts/provenance.ts';

test('the model receipt binds final file bytes to the source tree and pinned archives', async (t) => {
  const app = mkdtempSync(join(tmpdir(), 'uuli-bundle-'));
  t.after(() => rmSync(app, { recursive: true, force: true }));
  const dir = join(app, 'Contents/Resources/server/packages/models/assets');
  mkdirSync(dir, { recursive: true });
  const source = readManifest();
  const stamp = join(dir, 'RELEASE.json');
  writeFileSync(stamp, JSON.stringify({ tag: source.tag, files: shippingNames(source) }));
  const read = () => provenance(app, 'a'.repeat(40));
  writeFileSync(join(dir, 'weights'), 'abc');
  const first = await read();
  assert.equal(
    first.files.find((f) => f.path === 'weights')?.sha256,
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
  assert.deepEqual(first, await read());
  writeFileSync(join(dir, 'weights'), 'xyz');
  assert.notDeepEqual(first, await read());
  writeFileSync(stamp, '{}');
  await assert.rejects(read(), /Unexpected model source/);
});
