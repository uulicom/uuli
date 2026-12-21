import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('unfinished', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const mem = await memory();
const { GET, POST } = await import('../src/routes/api/unfinished/+server.ts');
const { POST: create } = await import('../src/routes/api/chats/+server.ts');
const { getChat, deleteChat } = await import('#lib/server/chats.ts');

function request(body: unknown) {
  return new Request('http://localhost/api/unfinished', {
    method: 'POST',
    body: JSON.stringify(body)
  });
}
async function save(slot: string, body: string | null, original?: string) {
  await POST({ request: request({ slot, body, original }) } as Parameters<typeof POST>[0]);
}
async function drafts() {
  const response = await GET();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return Object.fromEntries(
    (await response.json()).map((r: { slot: string; body: string }) => [r.slot, r.body])
  );
}

test('Home, two empty chats and two cards keep separate drafts outside history and export', async () => {
  await mem.db.query(
    "insert into chats(id,title,updated_at) select id,'New chat',now()-interval '1 hour' from unnest(array['a','b','empty']) as id"
  );
  const fields = {
    home: 'Ask about Monday',
    'chat:a': 'First line\nNext line',
    'chat:b': 'Tuesday instead?',
    'card:a:m:1': 'First reply',
    'card:a:m:2': 'Second reply'
  };
  for (const [slot, text] of Object.entries(fields)) await save(slot, text);
  assert.deepEqual(await drafts(), fields);
  assert.deepEqual((await getChat('a'))?.messages, []);
  const { exportBody } = await import('#lib/server/export.ts');
  assert.ok(!JSON.stringify(await exportBody()).includes('Second reply'));
  await create({ request: request({}) } as Parameters<typeof create>[0]);
  assert.equal(await getChat('empty'), null);
  assert.ok(await getChat('b'));
  await save('home', null);
  await deleteChat('a');
  assert.deepEqual(await drafts(), { 'chat:b': 'Tuesday instead?' });
});

test('chat drafts accept direct input, notes stay screened and a reset clears both', async () => {
  const example = 'Your login code is 123456';
  await save('make', example);
  assert.equal((await drafts()).make, example);
  await save('note:one', 'Call the bakery');
  await assert.rejects(save('note:one', example), { status: 422 });
  assert.equal((await drafts())['note:one'], undefined);
  await mem.resetGathered({ personal: true });
  assert.deepEqual(await drafts(), {});
});
