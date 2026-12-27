import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('phone-media', { scan: true, tmp: true });
const { memory } = await import('@uuli/memory');
const { saveGeneratedImage } = await import('#lib/server/chat-media.ts');
const { createChat, getChat } = await import('#lib/server/chats.ts');
const { addItem, newSet } = await import('#lib/server/live/changes.ts');
const { keepImage } = await import('#lib/server/live/journal.ts');
const { mediaChunk, mediaForChat } = await import('#lib/server/remote/media.ts');
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

async function setup(text = 'Here are the files.', trail: object = {}) {
  const mem = await memory();
  await mem.setSetting('access', { sources: {}, folders: [], privateMode: false });
  const { id: chat } = await createChat({});
  const line = crypto.randomUUID();
  await mem.db.query(
    "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli',$3,$4::jsonb)",
    [line, chat, text, JSON.stringify(trail)]
  );
  const set = newSet(chat, 'ask');
  set.message = line;
  function attach(ext: string, bytes: Buffer) {
    return addItem(set, {
      kind: 'create',
      path: join(root, 'private', 'Preview.' + ext),
      root,
      shown: 'folder/Preview.' + ext,
      state: 'applied',
      last: keepImage(bytes),
      added: 1,
      removed: 0,
      binary: true,
      doc: { name: 'Preview', source: '', bytes: bytes.length }
    });
  }
  const cards = async () =>
    (await mediaForChat(chat, (await getChat(chat))!.messages)).get(line) ?? [];
  return { mem, chat, line, set, attach, cards };
}

async function download(chat: string, id: string, page = 1) {
  const parts: Buffer[] = [];
  let offset = 0;
  let size = 0;
  let pages: number | undefined;
  do {
    const piece = await mediaChunk(chat, id, offset, page);
    if (!offset) {
      size = piece.size;
      pages = piece.pages;
    }
    assert.equal(piece.size, size);
    assert.equal(piece.pages, pages);
    const bytes = Buffer.from(piece.chunk, 'base64');
    assert.equal(bytes.length, Math.min(size - offset, 72 * 1024));
    parts.push(bytes);
    offset += bytes.length;
  } while (offset < size);
  return { bytes: Buffer.concat(parts), pages };
}

test('the phone receives supported file snapshots, with only their base name and an opaque handle', async () => {
  const { chat, attach, cards } = await setup();
  const files: [string, string, Buffer][] = [
    ['png', 'image/png', png],
    ['jpeg', 'image/jpeg', Buffer.from('ffd8ffe00001ffd9', 'hex')],
    ['gif', 'image/gif', Buffer.from('GIF89a')],
    ['webp', 'image/webp', Buffer.from('RIFF1234WEBPVP8 ')],
    ['svg', 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['html', 'text/html', Buffer.from('<html><body>Garden party</body></html>')],
    ['mp4', 'video/mp4', Buffer.from('000000106674797069736f6d00000000', 'hex')],
    ['mov', 'video/quicktime', Buffer.from('00000010667479707174202000000000', 'hex')],
    ['m4v', 'video/mp4', Buffer.from('00000010667479704d34562000000000', 'hex')],
    ['webm', 'video/webm', Buffer.from('1a45dfa34282847765626d0000000000', 'hex')],
    ['wav', 'audio/wav', Buffer.from('RIFF1234WAVEfmt ')]
  ];
  for (const [ext, , bytes] of files) attach(ext, bytes);
  attach('zip', png);
  const results = await cards();
  assert.equal(results.length, files.length);
  for (const [ext, mime, expected] of files) {
    const found = results.find((m) => m.name === 'Preview.' + ext);
    assert.ok(found);
    assert.deepEqual(found, { name: 'Preview.' + ext, mime, id: found.id });
    assert.match(found.id, /^[a-zA-Z0-9_-]{43}$/);
    assert.deepEqual((await download(chat, found.id)).bytes, expected);
  }
});

test(
  'PDF snapshots return rasterized pages, with stable page counts and bounds',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { chat, attach, cards } = await setup();
    const pdf = await PDFDocument.create();
    for (const text of ['A trail', 'A river']) pdf.addPage().drawText(text, { x: 56, y: 720 });
    attach('pdf', Buffer.from(await pdf.save()));
    const [preview] = await cards();
    assert.equal(preview.mime, 'application/pdf');
    const p1 = await download(chat, preview.id),
      p2 = await download(chat, preview.id, 2);
    for (const p of [p1, p2]) {
      assert.equal(p.pages, 2);
      assert.deepEqual(p.bytes.subarray(0, 8), png.subarray(0, 8));
    }
    assert.notDeepEqual(p1.bytes, p2.bytes);
    for (const page of [0, 1.5, 3, 1001])
      await assert.rejects(mediaChunk(chat, preview.id, 0, page));
  }
);

test('every chunk rechecks ownership, private mode, archived chats and file revisions', async () => {
  const { chat, mem, line, attach, cards, set } = await setup();
  const other = await setup();
  const large = Buffer.concat([png, Buffer.alloc(170000, 8)]);
  const item = attach('png', large);
  const [card] = await cards();
  assert.deepEqual((await download(chat, card.id)).bytes, large);
  assert.equal((await mediaForChat(other.chat, (await getChat(chat))!.messages)).size, 0);
  await assert.rejects(mediaChunk(other.chat, card.id, 0));
  await assert.rejects(mediaChunk(chat, item.path, 0));
  await assert.rejects(mediaChunk(chat, card.id, 0, 2));
  for (const n of [-1, 0.5, Number.MAX_SAFE_INTEGER])
    await assert.rejects(mediaChunk(chat, card.id, n));
  await mediaChunk(chat, card.id, 0);
  const next = () => mediaChunk(chat, card.id, 72 * 1024);
  await mem.mergeSetting('access', { privateMode: true });
  await assert.rejects(next());
  await mem.mergeSetting('access', { privateMode: false });
  await mem.db.query('update chats set title_private=true where id=$1', [chat]);
  await assert.rejects(next());
  await assert.rejects(cards());
  await mem.db.query('update chats set title_private=false,archived_at=now() where id=$1', [chat]);
  await assert.rejects(next());
  await mem.db.query('update chats set archived_at=null where id=$1', [chat]);
  set.message = other.line;
  await assert.rejects(next());
  set.message = line;
  item.last = keepImage(png);
  await assert.rejects(next());
  const [fresh] = await cards();
  assert.notEqual(fresh.id, card.id);
  assert.deepEqual((await download(chat, fresh.id)).bytes, png);
  item.state = 'undone';
  await assert.rejects(mediaChunk(chat, fresh.id, 0));
  assert.deepEqual(await cards(), []);
});

test('generated images, HTML and SVG belong to the specific assistant answer', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="30"/></svg>';
  const html = '<html><body>Tea at three</body></html>';
  const { chat, line, mem, cards } = await setup(
    ['```svg', svg, '```', '```html', html, '```'].join('\n')
  );
  const image = await saveGeneratedImage(chat, png);
  await mem.db.query('update chat_messages set trail=$1::jsonb where id=$2', [
    JSON.stringify({ images: [image] }),
    line
  ]);
  const previews = await cards();
  assert.equal(previews.length, 3);
  for (const [i, expected] of [png, Buffer.from(svg), Buffer.from(html)].entries())
    assert.deepEqual((await download(chat, previews[i].id)).bytes, expected);
  await mem.db.query("update chat_messages set trail=null,text='Changed' where id=$1", [line]);
  for (const preview of previews) await assert.rejects(mediaChunk(chat, preview.id, 0));
});

test('internal prompts, stale sets, unrecognized formats and mislabeled snapshots stay off the phone', async () => {
  const hidden = await setup('Internal', { internalPrompt: true });
  hidden.attach('png', png);
  assert.deepEqual(await hidden.cards(), []);
  const { chat, attach, cards, set } = await setup();
  attach('jpeg', png);
  attach('pdf', png);
  attach('mov', Buffer.from('invalid'));
  const docs = await cards();
  assert.equal(docs.length, 3);
  for (const doc of docs) await assert.rejects(mediaChunk(chat, doc.id, 0));
  set.at = new Date(0).toISOString();
  assert.deepEqual(await cards(), []);
});

test(
  'paired phones receive media over the existing encrypted channel on demand',
  { timeout: 10000 },
  async (t) => {
    const { chat, attach } = await setup();
    const bytes = Buffer.concat([png, Buffer.alloc(86000, 12)]);
    attach('png', bytes);
    const { RemoteClient } = await import('@uuli/remote-protocol');
    const { desktopBridge } = await import('#lib/server/remote/bridge.ts');
    const bridge = desktopBridge(
      () => true,
      async () => {}
    );
    const ready = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    const shared = {
      mode: 'direct' as const,
      load: async () => null,
      save: async () => {}
    };
    const tag = Buffer.alloc(32).toString('base64url');
    const packets: string[] = [];
    const desktop = new RemoteClient({
      ...shared,
      kind: 'desktop',
      label: 'Desktop',
      direct: { url: 'https://studio.test:4615', pin: tag },
      io: { request: async () => assert.fail(), connect: async () => assert.fail() },
      action: bridge.action,
      changed(status) {
        if (status.pending) pending.resolve();
      }
    });
    const mobile = new RemoteClient({
      ...shared,
      kind: 'mobile',
      label: 'Phone',
      changed(status) {
        if (status.peers[0]?.connected) ready.resolve();
      },
      io: {
        request: async () => assert.fail(),
        async connect(_url, _options, receiver) {
          const server = desktop.accept({
            blobToken: tag,
            send(frame) {
              packets.push(frame);
              receiver.message(frame);
            },
            close() {}
          });
          return { send: (frame) => server.message(frame), close() {} };
        }
      }
    });
    t.after(() => {
      mobile.stop();
      desktop.stop();
      bridge.close();
    });
    await desktop.start();
    await mobile.start();
    await mobile.pair(desktop.offer());
    await pending.promise;
    await desktop.confirm(mobile.status().deviceId);
    await ready.promise;
    const id = desktop.status().deviceId;
    // The v4 reply carries both public keys, the encapsulation and two signatures.
    // Bound that single bootstrap packet separately from the ready and chat frames.
    assert.equal(JSON.parse(packets[0]).seq, 0);
    assert.ok(packets[0].length < 20_000);
    const beforeRead = packets.length;
    const thread = await mobile.send(id, { type: 'chats.read', chatId: chat });
    const media = thread.messages?.at(-1)?.media?.[0];
    assert.equal(media?.name, 'Preview.png');
    assert.ok(packets.length > beforeRead);
    assert.ok(packets.slice(1).every((p) => JSON.parse(p).seq > 0 && p.length < 10000));
    const parts: Buffer[] = [];
    for (let offset = 0; offset < bytes.length; offset += 72 * 1024) {
      const result = await mobile.send(id, {
        type: 'media.read',
        chatId: chat,
        mediaId: media.id,
        offset
      });
      assert.equal(result.size, bytes.length);
      assert.ok(result.chunk);
      parts.push(Buffer.from(result.chunk, 'base64'));
    }
    assert.deepEqual(Buffer.concat(parts), bytes);
    assert.ok(
      packets.every((p) => !p.includes('Preview.png') && !p.includes('Here are the files.'))
    );
  }
);
