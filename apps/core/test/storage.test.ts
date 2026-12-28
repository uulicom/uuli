import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('storage');
const { memory, uuliHome } = await import('@uuli/memory');
const { GET, POST } = await import('../src/routes/api/storage/+server.ts');
test('storage reports sizes only and requires confirmation before reclaiming space', async () => {
  const { db } = await memory();
  const privateName = 'fictional-contact@example.invalid';
  const folder = join(uuliHome(), 'models');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, privateName), 'abcd');
  if (process.platform !== 'win32') symlinkSync(root, join(folder, 'link'));
  await db.query(
    "insert into app_history select i::text,now(),now(), 'app', $1 from generate_series(1,2000) i",
    [privateName]
  );
  await db.query("delete from app_history where id <> '1'");
  const response = await GET();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = await response.json();
  assert.equal(data.models, 4);
  assert.ok(data.history > 0);
  assert.equal(data.media, 0);
  assert.ok(!JSON.stringify(data).includes(privateName));
  const post = (value: string) =>
    POST({
      request: new Request('http://localhost/api/storage', {
        method: 'POST',
        headers: { 'x-uuli-optimize': value }
      })
    } as Parameters<typeof POST>[0]);
  assert.equal((await post('')).status, 400);
  assert.deepEqual(await (await post('confirmed')).json(), { result: 'done' });
  assert.deepEqual((await db.query('select app from app_history')).rows, [{ app: privateName }]);
  assert.ok((await (await GET()).json()).history < data.history);
});
