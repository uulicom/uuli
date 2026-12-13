import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  mkdirSync,
  writeFileSync,
  existsSync,
  readFileSync,
  symlinkSync,
  renameSync,
  unlinkSync
} from 'node:fs';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('photos-consent', { scan: true, closeMemory: true });
const { memory, uuliHome } = await import('@uuli/memory');
const { peopleAccess, faceImage, readPeople } = await import('../src/lib/server/people.ts');
const { POST } = await import('../src/routes/api/people/+server.ts');
test('Full Disk Access alone cannot open Photos or cached faces, even after revocation', async () => {
  const mem = await memory();
  const id = '00000000-0000-0000-0000-000000000001';
  const dir = join(uuliHome(), 'faces');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, id + '-key.jpg'), 'preview');
  const set = (photos: boolean) =>
    POST({
      request: new Request('http://localhost/api/people', {
        method: 'POST',
        body: JSON.stringify({ photos })
      })
    } as never);
  await mem.setSetting('access', { deep: { fullDisk: true } });
  assert.equal(await peopleAccess(), 'off');
  assert.deepEqual(await readPeople(), []);
  assert.equal(await faceImage(id), null);
  await set(true);
  assert.equal((await faceImage(id))?.toString(), 'preview');
  await set(false);
  assert.equal(await faceImage(id), null);
  assert.equal(await peopleAccess(), 'off');
  assert.deepEqual(await mem.getSetting('access'), { deep: { fullDisk: true }, photos: false });
});

test('preview removal is optional, scoped, and cancels unfinished crops', async () => {
  const { keepPreview, previewGeneration, hasPreviews, clearFacePreviews } =
    await import('#lib/server/face-cache.ts');
  const mem = await memory();
  const dir = join(uuliHome(), 'faces');
  const id = '00000000-0000-0000-0000-000000000002';
  const path = join(dir, id + '-key.jpg');
  const original = join(uuliHome(), 'original.jpg');
  const started = previewGeneration();
  writeFileSync(original, 'original');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, 'preview');
  writeFileSync(join(dir, 'keep.txt'), 'keep');
  const request = (deletePreviews: unknown) =>
    POST({
      request: new Request('http://localhost/api/people', {
        method: 'POST',
        body: JSON.stringify({ deletePreviews })
      })
    } as never);
  await mem.mergeSetting('access', { photos: true });
  assert.equal((await request(true)).status, 409);
  await mem.mergeSetting('access', { photos: false });
  assert.equal((await request('true')).status, 400);
  assert.ok(hasPreviews());
  assert.equal((await request(true)).status, 200);
  assert.equal(hasPreviews(), false);
  assert.equal(keepPreview(id, Buffer.from('late'), started), false);
  assert.equal(existsSync(path), false);
  assert.equal(readFileSync(original, 'utf8'), 'original');
  assert.equal(readFileSync(join(dir, 'keep.txt'), 'utf8'), 'keep');
  assert.equal((await request(true)).status, 200);
  if (process.platform !== 'win32') {
    const safe = join(uuliHome(), 'untouched');
    renameSync(dir, safe);
    writeFileSync(join(safe, id + '-key.jpg'), 'original');
    symlinkSync(safe, dir);
    clearFacePreviews();
    assert.equal(readFileSync(path, 'utf8'), 'original');
    unlinkSync(dir);
    renameSync(safe, dir);
  }
});
