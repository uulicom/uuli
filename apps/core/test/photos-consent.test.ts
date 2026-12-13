import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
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
