import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('expire', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { maintainMemory, retention, expireText } = await import('#lib/server/expire.ts');
const { POST } = await import('../src/routes/api/retention/+server.ts');
const send = (body: unknown) =>
  POST({
    request: new Request('http://localhost/', { method: 'POST', body: JSON.stringify(body) })
  });

test('limits need confirmation, expire one source and survive a replay', async () => {
  const mem = await memory();
  const db = mem.db;
  const old = new Date(Date.now() - 8 * 86400000).toISOString();
  const files = {
    id: 'one',
    source: 'files',
    kind: 'document',
    text: 'invented',
    item: 'a',
    at: old
  };
  await mem.upsertPassages([
    files,
    { ...files, id: 'two', source: 'git' },
    { ...files, id: 'three', at: new Date().toISOString() }
  ]);
  await db.exec(`insert into writing (id,source,register,text,at) values ('a','documents','test','invented',now()-interval '8 days');
 insert into moments (id,at,source,kind,title) values ('a',now()-interval '8 days','files','test','invented');
 insert into events(id,at,seen,source,kind,body) values('e',now()-interval '8 days',now(),'files.local','test','{"text":"invented","n":1}')`);
  for (const body of [
    { source: 'files', days: 7 },
    { source: 'unknown', days: 7, confirm: true },
    { source: 'files', days: 1, confirm: true }
  ])
    assert.equal((await send({ action: 'limit', ...body })).status, 400);
  await maintainMemory();
  assert.equal((await db.query('select id from passages')).rows.length, 3);
  const r = await send({ action: 'limit', source: 'files', days: 7, confirm: true });
  assert.equal((await r.json()).count, 4);
  await mem.upsertPassages([files]);
  await db.exec(`update events set body='{"text":"again","n":1}';
 insert into writing (id,source,register,text,at) values ('a','documents','test','invented',now()-interval '8 days');
 insert into moments (id,at,source,kind,title) values ('a',now()-interval '8 days','files','test','invented')`);
  assert.deepEqual((await db.query('select body from events')).rows, [{ body: { n: 1 } }]);
  for (const table of ['writing', 'moments'])
    assert.deepEqual((await db.query('select id from ' + table)).rows, []);
  assert.deepEqual((await db.query('select id from passages order by id')).rows, [
    { id: 'three' },
    { id: 'two' }
  ]);
  await expireText({ source: 'files', days: 0 });
  await mem.upsertPassages([files]);
  assert.equal((await db.query('select id from passages')).rows.length, 3);
});
test('reset is cancellable and happens once before collection', async () => {
  const mem = await memory();
  await mem.db.exec(
    `insert into chats(id,title) values('a','invented');insert into chat_messages(id,chat_id,role,text) values('b','a','user','invented')`
  );
  await mem.setSetting('watch', { on: true });
  assert.equal((await send({ action: 'reset' })).status, 400);
  const { keepPreview, previewGeneration, hasPreviews } = await import('#lib/server/face-cache.ts');
  keepPreview('00000000-0000-0000-0000-000000000003', Buffer.from('fixture'), previewGeneration());
  const reset = { action: 'reset', confirm: 'DELETE' };
  await send(reset);
  assert.equal((await retention()).pending, true);
  await send({ action: 'cancel' });
  await maintainMemory();
  assert.equal(hasPreviews(), true);
  assert.equal((await mem.db.query('select id from chats')).rows.length, 1);
  await send(reset);
  await maintainMemory();
  assert.equal(hasPreviews(), false);
  assert.equal((await retention()).pending, false);
  assert.equal(await mem.getSetting('watch'), null);
  for (const table of ['chats', 'chat_messages', 'passages', 'events'])
    assert.deepEqual((await mem.db.query('select id from ' + table)).rows, []);
});

test('personal reset removes account credentials and directories and retries a locked vault', async (t) => {
  const { memorySecrets, useSecretStore } = await import('@uuli/platform');
  const { add, environment, key } = await import('#lib/server/connections/store.ts');
  const { existsSync } = await import('node:fs');
  const store = memorySecrets();
  useSecretStore(store);
  t.after(() => useSecretStore(null));
  const mem = await memory();
  const ids = [];
  for (const slug of ['orchard-one', 'orchard-two']) {
    const id = await add({
      kind: 'orchard',
      slug,
      label: 'Grove',
      description: 'Harvest',
      config: { url: 'https://orchard.example/mcp', auth: 'headers', headerNames: ['X-Orchard'] },
      secrets: { 'X-Orchard': 'sample' }
    });
    ids.push({ id, dir: (await environment(id, {})).HOME });
    assert.ok(await store.read(key(id)));
  }
  const [first, locked] = ids;
  useSecretStore({
    ...store,
    read: async (item) => {
      if (item.account === locked.id) throw Error('locked');
      return store.read(item);
    }
  });
  await mem.db.query(
    "insert into phone_alerts(device,pairing,item,kind) values('device','sample','seed','chat')"
  );
  await send({ action: 'reset', confirm: 'DELETE' });
  await maintainMemory();
  for (const table of ['mcp_connections', 'phone_alerts'])
    assert.equal((await mem.db.query('select * from ' + table)).rows.length, 0);
  assert.equal(await store.read(key(first.id)), null);
  assert.equal(existsSync(first.dir), false);
  assert.ok(await store.read(key(locked.id)));
  useSecretStore(store);
  await maintainMemory();
  assert.equal(await store.read(key(locked.id)), null);
  assert.equal(existsSync(locked.dir), false);
});
