import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { stat, readdir, rm, writeFile } from 'node:fs/promises';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('chat-media', { scan: true, closeMemory: true });
const { memory, uuliHome } = await import('@uuli/memory');
const { decodeGeneratedImage, saveGeneratedImage } =
  await import('../src/lib/server/chat-media.ts');
const { createChat, deleteChat } = await import('../src/lib/server/chats.ts');
const { createFolder, deleteFolder, archiveChats, deleteChats } =
  await import('../src/lib/server/chat-folders.ts');
const { GET } = await import('../src/routes/api/chats/[id]/media/[image]/+server.ts');
const pixel =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const png = Buffer.from(pixel, 'base64');
const folder = (id: string) => join(uuliHome(), 'chat-media', id);
test('strict base64, PNG header, JPEG and WebP signatures and size limits', async () => {
  for (const input of [
    undefined,
    '',
    '!!!=',
    pixel + '====',
    pixel.slice(0, -4) + '!!==',
    'data:image/png;base64,' + Buffer.from('<html>').toString('base64'),
    Buffer.from('<svg/>').toString('base64'),
    png.subarray(0, 12).toString('base64'),
    'A'.repeat(28_000_000)
  ])
    assert.equal(decodeGeneratedImage(input), undefined);
  assert.deepEqual(decodeGeneratedImage('data:image/jpeg;base64,' + pixel), png);
  const { id } = await createChat({});
  try {
    const jpeg = await saveGeneratedImage(id, Buffer.from('ffd8ffe00001ffd9', 'hex'));
    const webp = await saveGeneratedImage(id, Buffer.from('RIFF1234WEBPVP8 '));
    assert.equal(jpeg.mime, 'image/jpeg');
    assert.equal(webp.mime, 'image/webp');
    await assert.rejects(saveGeneratedImage('../invalid', png));
    await assert.rejects(saveGeneratedImage(id, Buffer.from('<svg/>')));
  } finally {
    await deleteChat(id);
  }
});

async function get(id: string, image: string, download = false) {
  const url = new URL(
    'http://localhost/api/chats/' + id + '/media/' + image + (download ? '?download=1' : '')
  );
  return GET({ params: { id, image }, url } as Parameters<typeof GET>[0]);
}
test('only the owning chat can display or download a referenced image, including after archive', async () => {
  const { id } = await createChat({});
  const other = await createChat({});
  const image = await saveGeneratedImage(id, png);
  const path = join(folder(id), image.id + '.png');
  assert.equal(image.width, 1);
  assert.equal(image.height, 1);
  const dir = await stat(folder(id));
  const file = await stat(path);
  assert.ok(dir.isDirectory() && file.isFile());
  // Windows reports synthetic mode bits. Exercise the owning-chat checks on both systems.
  if (process.platform !== 'win32') {
    assert.equal(dir.mode & 0o777, 0o700);
    assert.equal(file.mode & 0o777, 0o600);
  }
  assert.deepEqual(await readdir(folder(id)), [image.id + '.png']);
  assert.equal((await get(id, image.id)).status, 404);
  const { db } = await memory();
  await db.query(
    "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli','Done',$3::jsonb)",
    [crypto.randomUUID(), id, JSON.stringify({ images: [image] })]
  );
  for (const [chat, key] of [
    [other.id, image.id],
    ['../', image.id],
    [id, '../'],
    [id, crypto.randomUUID()]
  ])
    assert.equal((await get(chat, key)).status, 404);
  const response = await get(id, image.id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('cache-control'), 'private, max-age=3600');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  await archiveChats([id]);
  const download = await get(id, image.id, true);
  assert.equal(download.status, 200);
  assert.match(
    download.headers.get('content-disposition')!,
    /^attachment; filename="uuli-image-[a-f0-9]{8}\.png"$/
  );
  await writeFile(path, '<html>');
  assert.equal((await get(id, image.id)).status, 404);
  await rm(path);
  assert.equal((await get(id, image.id)).status, 404);
  await deleteChat(id);
  await assert.rejects(stat(folder(id)), { code: 'ENOENT' });
  await deleteChat(other.id);
});

test('single, bulk and folder deletion remove only the affected media', async () => {
  const f = await createFolder('Pictures');
  const first = await createChat({}),
    second = await createChat({}),
    third = await createChat({ folder: f!.id });
  for (const chat of [first, second, third]) await saveGeneratedImage(chat.id, png);
  await deleteChat(first.id);
  await assert.rejects(stat(folder(first.id)), { code: 'ENOENT' });
  await deleteChats([second.id]);
  await assert.rejects(stat(folder(second.id)), { code: 'ENOENT' });
  assert.equal((await readdir(folder(third.id))).length, 1);
  await deleteFolder(f!.id, { chats: 'delete' });
  await assert.rejects(stat(folder(third.id)), { code: 'ENOENT' });
});

test('live previews belong to one chat and expire on interruption or release', async () => {
  const { stageImage } = await import('../src/lib/server/chat-media.ts');
  const { id } = await createChat({});
  const other = await createChat({});
  const stop = new AbortController();
  const staged = stageImage(id, png, stop.signal, 'Mobile')!;
  const second = stageImage(id, png, stop.signal)!;
  try {
    const response = await get(id, staged.image.id);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    assert.equal((await get(other.id, staged.image.id)).status, 404);
    await assert.rejects(stat(folder(id)), { code: 'ENOENT' });
    second.release();
    assert.equal((await get(id, second.image.id)).status, 404);
    stop.abort();
    assert.equal((await get(id, staged.image.id)).status, 404);
  } finally {
    staged.release();
    second.release();
    await deleteChat(id);
    await deleteChat(other.id);
  }
});

test('worker image receipts are scoped, live and safe for concurrent loads', async () => {
  const { stageImage } = await import('../src/lib/server/chat-media.ts');
  const { POST } = await import('../src/routes/api/chats/[id]/media/[image]/+server.ts');
  const { id } = await createChat({});
  const other = await createChat({});
  const staged = Array.from({ length: 21 }, () =>
    stageImage(id, png, new AbortController().signal, 'preview', true)!
  );
  const post = async (chat: string, index: number, status: string) =>
    (
      await POST({
        params: { id: chat, image: staged[index].image.id },
        request: new Request('http://localhost/', {
          method: 'POST',
          headers: { 'x-uuli-image': status }
        })
      } as Parameters<typeof POST>[0])
    ).status;
  assert.equal(await post(other.id, 0, 'rendered'), 404);
  assert.equal(await post(id, 0, 'invalid'), 400);
  assert.equal(await post(id, 0, 'rendered'), 204);
  assert.equal(await post(id, 0, 'failed'), 204);
  assert.equal(staged[0].image.delivery, 'rendered');
  const images = await Promise.all(staged.map((i) => i.save()));
  const { db } = await memory();
  const line = crypto.randomUUID();
  await db.query(
    "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli','review',$3)",
    [line, id, JSON.stringify({ images })]
  );
  staged.forEach((i) => i.release());
  assert.equal(await post(other.id, 1, 'rendered'), 404);
  await Promise.all(
    images.map(async (_, i) =>
      assert.equal(await post(id, i, i === 5 ? 'failed' : 'rendered'), 204)
    )
  );
  const read = async () =>
    (
      await db.query<{ images: typeof images }>(
        "select trail->'images' images from chat_messages where id=$1",
        [line]
      )
    ).rows[0].images;
  assert.equal((await read()).filter((i) => i.delivery === 'rendered').length, 20);
  await post(id, 5, 'rendered');
  assert.equal(await post(id, 5, 'failed'), 204);
  assert.ok((await read()).every((i) => i.delivery === 'rendered'));
  await deleteChat(id);
  await deleteChat(other.id);
});
