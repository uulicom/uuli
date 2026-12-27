import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  artifactFamilies,
  artifactSession,
  readArtifact,
  type ArtifactRequest
} from '@uuli/remote-protocol';
import { livePreview } from '#lib/chats/artifact-client.ts';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('artifacts', { scan: true, tmp: true });
const { memory } = await import('@uuli/memory');
const { createChat, getChat } = await import('#lib/server/chats.ts');
const { artifacts, artifactProgress, progressRequest, artifactRequest } =
  await import('#lib/server/artifacts.ts');
const { creations, saveCreation } = await import('#lib/server/creations.ts');
const { restoredSources } = await import('#lib/server/inline-creations.ts');
const mem = await memory();
await mem.setSetting('access', { sources: {}, privateMode: false, folders: [] });

test('Saved pages and per-key edits survive reopen across the encrypted phone channel', async (t) => {
  const { id: chat } = await createChat({});
  const line = crypto.randomUUID();
  const source =
    '<html><title>Forest checklist</title><script>window.Uuli.store({})</script><body>' +
    '🌿'.repeat(9000) +
    '</body></html>';
  async function reply(id: string, html: string) {
    await mem.db.query("insert into chat_messages(chat_id,id,role,text) values($1,$2,'uuli',$3)", [
      chat,
      id,
      'Here you go.\n\n~~~html\n' + html + '\n~~~'
    ]);
  }
  await reply(line, source);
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
  const call: ArtifactRequest = (action) => mobile.send(id, action);
  const ref = (await mobile.send(id, { type: 'chats.read', chatId: chat })).messages?.at(-1)
    ?.media?.[0]?.artifact;
  assert.ok(ref);
  await call({ type: 'artifacts.save', chatId: chat, ...ref });
  await artifacts({ type: 'artifacts.save', chatId: chat, ...ref });
  const list = await call({ type: 'artifacts.list' });
  assert.equal(list.artifacts?.length, 1);
  const item = list.artifacts![0];
  assert.ok(item.live);
  assert.equal(ref.id, item.id);
  const versions = (
    await call({ type: 'artifacts.versions', chatId: chat, line, index: ref.index })
  ).versions!;
  assert.equal(versions[0].id, item.id);
  await call({ type: 'artifacts.save', chatId: chat, line, index: ref.index, title: 'Hiking kit' });
  assert.equal((await call({ type: 'artifacts.list' })).artifacts?.[0].title, 'Hiking kit');
  await assert.rejects(
    call({ type: 'artifacts.save', chatId: chat, line, index: ref.index, title: ' ' })
  );
  await assert.rejects(
    call({
      type: 'artifacts.export',
      chatId: chat,
      line,
      index: ref.index,
      id: '0'.repeat(64),
      confirmed: true
    })
  );
  const part = await call({
    type: 'artifacts.draft',
    chatId: chat,
    line,
    index: ref.index,
    id: item.id,
    offset: 0
  });
  assert.ok(part.artifactPart?.text.startsWith('<html>'));
  assert.equal(await readArtifact(item, call), source);
  // Only run the injected bridge and the known fixture code in the test VM.
  function bridgeScript(page: string, original: string) {
    assert.ok(page.startsWith('<script>') && page.endsWith('</script>' + original));
    return page.slice('<script>'.length, -('</script>'.length + original.length));
  }
  async function client(request: ArtifactRequest, card = false) {
    const session = card ? await livePreview(item, request) : artifactSession(item, request);
    const page = 'source' in session ? session.source : await session.prepare(source);
    const script = bridgeScript(page, source);
    const context: any = { crypto };
    context.parent = context.window = context;
    runInNewContext(script, context);
    const store = context.Uuli.store({ tent: false });
    return {
      store,
      tick: () => session.tick(async (packet) => context.__artifactExchange(JSON.parse(packet)))
    };
  }
  const left = await client(artifacts, true),
    right = await client(call);
  const changes: boolean[] = [];
  right.store.subscribe('tent', (value: boolean) => changes.push(value));
  left.store.set('tent', true);
  right.store.set('bag', 2);
  await left.tick();
  await right.tick();
  await right.tick();
  await right.tick();
  assert.deepEqual(changes, [false, true]);
  const reopened = await client(artifacts);
  assert.equal(reopened.store.get('tent'), true);
  assert.equal(reopened.store.get('bag'), 2);
  const chatCard = await client(artifacts, true);
  assert.equal(chatCard.store.get('bag'), 2);
  assert.equal(chatCard.store.get('tent'), true);
  reopened.store.remove('bag');
  await reopened.tick();
  assert.equal((await client(call)).store.get('bag'), null);
  assert.ok(packets.every((p) => !p.includes('Forest checklist') && !p.includes('tent')));
  // A revision has a new title and new bytes. Only explicit desktop review can
  // copy the earlier progress. Both copies remain accessible on an existing phone.
  const newer = crypto.randomUUID();
  const setup = 'window.packed=window.Uuli?.store({tent:false,coat:false})';
  const revised = `<html><title>Weekend packing list</title><script>${setup}</script></html>`;
  await reply(newer, revised);
  const page = { chatId: chat, line: newer, index: 1 };
  const versionsOf = async () => (await call({ type: 'artifacts.versions', ...page })).versions!;
  const child = (await versionsOf())[0].id;
  assert.notEqual(child, item.id);
  const target = { ...page, id: child };
  const review = async () => {
    const preview = await artifactProgress({ type: 'artifacts.progress', ...target });
    assert.ok(preview.sources);
    assert.deepEqual(
      preview.sources.map((x) => x.id),
      [item.id]
    );
    assert.deepEqual(Object.keys(preview.sources[0]).sort(), ['id', 'revision', 'saved', 'title']);
    return {
      type: 'artifacts.continue',
      ...target,
      confirmed: true,
      from: preview.sources[0]
    } as const;
  };
  const old = await review();
  assert.equal(artifactRequest.safeParse(old).success, false);
  assert.equal(progressRequest.safeParse({ ...old, confirmed: false }).success, false);
  right.store.set('boots', true);
  await right.tick();
  await right.tick();
  await assert.rejects(artifactProgress(old));
  const approved = await review();
  await artifactProgress(progressRequest.parse(approved));
  await assert.rejects(artifactProgress(approved));
  const listed = (await call({ type: 'artifacts.list' })).artifacts!;
  const copy = listed.find((a) => a.id === child)!;
  assert.equal(copy.familyId, item.id);
  assert.deepEqual(
    artifactFamilies(listed).map((group) => group.map((v) => v.id)),
    [[child, item.id]]
  );
  assert.equal(artifactFamilies([...listed, { ...copy, chatId: crypto.randomUUID() }]).length, 2);
  assert.equal(copy.title, 'Weekend packing list');
  assert.equal(await readArtifact(copy, call), revised);
  const newClient = async (request: ArtifactRequest) => {
    const session = await livePreview(copy, request);
    const context: any = { crypto };
    context.parent = context.window = context;
    runInNewContext(bridgeScript(session.source, revised), context);
    runInNewContext(setup, context);
    return {
      store: context.packed,
      tick: () => session.tick(async (packet) => context.__artifactExchange(JSON.parse(packet)))
    };
  };
  const revisedPhone = await newClient(call);
  assert.equal(revisedPhone.store.get('tent'), true);
  assert.equal(revisedPhone.store.get('boots'), true);
  assert.equal(revisedPhone.store.get('coat'), false);
  revisedPhone.store.set('tent', false);
  await revisedPhone.tick();
  assert.equal((await newClient(artifacts)).store.get('tent'), false);
  assert.equal((await client(call)).store.get('tent'), true);
  assert.deepEqual(
    (await versionsOf()).map((v) => v.id),
    [child, item.id]
  );
  assert.deepEqual((await creations(chat, page)).map((v) => v.id).sort(), [child, item.id].sort());
  await saveCreation(chat, item.id, child);
  assert.equal((await creations(chat, page)).find((v) => v.current)?.id, item.id);
  const restored = restoredSources((await getChat(chat))!.messages).get(newer)!;
  assert.ok(restored.endsWith(source));
  assert.doesNotMatch(restored, /boots|tent|Hiking kit/);
  await saveCreation(chat, child, item.id);
  assert.equal((await creations(chat, page)).find((v) => v.current)?.id, child);
  assert.ok(packets.every((p) => !p.includes('Weekend packing') && !p.includes('tent')));
  // Removing a saved intermediate version must not split a renamed chain.
  const last = crypto.randomUUID();
  await reply(last, revised.replace('Weekend packing list', 'Expedition checklist'));
  const end = { chatId: chat, line: last, index: 1 };
  const leaf = (await call({ type: 'artifacts.versions', ...end })).versions![0].id;
  const updated = { ...end, id: leaf };
  const candidates = await artifactProgress({ type: 'artifacts.progress', ...updated });
  const from = candidates.sources!.find((v) => v.id === child)!;
  await artifactProgress({ type: 'artifacts.continue', ...updated, from, confirmed: true });
  const history = async () =>
    artifactFamilies((await call({ type: 'artifacts.list' })).artifacts!).map((group) =>
      group.map((v) => v.id)
    );
  assert.deepEqual(await history(), [[leaf, child, item.id]]);
  await artifacts({ type: 'artifacts.remove', id: child, chatId: chat });
  assert.equal((await client(call)).store.get('tent'), true);
  assert.deepEqual(await history(), [[leaf, item.id]]);
  await artifacts({ type: 'artifacts.remove', id: leaf, chatId: chat });
  const second = crypto.randomUUID();
  await reply(second, '<html><title>Forest checklist</title><body>A static page</body></html>');
  const legacy = (await creations(chat, { line: second, index: 1 })).find(
    (v) => v.line === second
  )!;
  const plain = { chatId: chat, line: second, id: legacy.id, index: 1 };
  assert.deepEqual(await artifactProgress({ type: 'artifacts.progress', ...plain }), {
    live: false,
    sources: []
  });
  await assert.rejects(artifactProgress({ ...approved, ...plain }));
  await artifacts({ type: 'artifacts.save', chatId: chat, line: second, index: 1 });
  const other = (await call({ type: 'artifacts.list' })).artifacts!.find((e) => e.id !== item.id)!;
  assert.equal(other.live, false);
  await assert.rejects(
    artifacts({ type: 'artifacts.sync', chatId: chat, id: other.id, revision: 0, edits: [] })
  );
  await assert.rejects(readArtifact({ ...item, chatId: crypto.randomUUID() }, call));
  await mem.db.query('update chats set title_private=true where id=$1', [chat]);
  await assert.rejects(artifactProgress(approved));
  assert.deepEqual((await call({ type: 'artifacts.list' })).artifacts, []);
  await assert.rejects(readArtifact(item, call));
  await mem.db.query('delete from chats where id=$1', [chat]);
  assert.equal((await mem.db.query('select id from saved_artifacts')).rows.length, 0);
});

test('Matching titles never grant access to another page, chat or stale version', async () => {
  const first = (await createChat({})).id;
  const other = (await createChat({})).id;
  const html = '<html><title>My packing list</title><script>window.Uuli.store({})</script></html>';
  async function make(chatId: string, created: string) {
    const line = crypto.randomUUID();
    await mem.db.query(
      "insert into chat_messages(chat_id,id,role,text,created_at) values($1,$2,'uuli',$3,$4)",
      [chatId, line, 'Here you go.\n\n~~~html\n' + html + '\n~~~', created]
    );
    const page = { chatId, line, index: 1 };
    const id = (await creations(chatId, page)).find((v) => v.line === line)!.id;
    return { ...page, id };
  }
  // Adjacent database writes can share a timestamp. Only older pages qualify.
  const parent = await make(first, '2026-01-01T12:00:00Z');
  const tied = await make(first, '2026-01-01T12:00:00Z');
  const target = await make(first, '2026-01-01T12:00:01Z');
  const unrelated = await make(other, '2026-01-01T12:00:01Z');
  async function pinParent() {
    await artifacts({ type: 'artifacts.save', ...parent });
    await artifacts({
      type: 'artifacts.sync',
      chatId: first,
      id: parent.id,
      revision: 0,
      edits: [{ key: 'tent', value: 'true' }]
    });
    const { sources } = await artifactProgress({ type: 'artifacts.progress', ...target });
    assert.equal(sources?.length, 1);
    return { type: 'artifacts.continue', ...target, from: sources[0], confirmed: true } as const;
  }
  const stale = await pinParent();
  for (const page of [parent, tied, unrelated]) {
    assert.deepEqual((await artifactProgress({ type: 'artifacts.progress', ...page })).sources, []);
    await assert.rejects(artifactProgress({ ...stale, ...page }));
  }
  await artifacts({ type: 'artifacts.remove', id: parent.id, chatId: first });
  await assert.rejects(artifactProgress(stale));
  const approved = await pinParent();
  await assert.rejects(artifactProgress(stale));
  await assert.rejects(artifactProgress({ ...approved, id: parent.id }));
  await mem.db.query("update chat_messages set text='Updated answer' where id=$1", [parent.line]);
  await assert.rejects(artifactProgress(approved));
  await artifacts({ type: 'artifacts.save', ...target });
  assert.equal(
    artifactFamilies((await artifacts({ type: 'artifacts.list' })).artifacts!).length,
    2
  );
  const fresh = await artifacts({
    type: 'artifacts.sync',
    id: target.id,
    chatId: first,
    revision: -1,
    edits: []
  });
  assert.equal(fresh.artifactState!.revision, 0);
  assert.deepEqual(Object.keys(fresh.artifactState!.values), []);
  await mem.db.query('delete from chats where id in ($1,$2)', [first, other]);
});
