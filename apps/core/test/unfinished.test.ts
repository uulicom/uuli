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
  assert.ok(await getChat('empty'), 'creating a chat does not purge another window’s placeholder');
  assert.ok(await getChat('b'));
  await save('home', null);
  await deleteChat('a');
  assert.deepEqual(await drafts(), { 'chat:b': 'Tuesday instead?' });
});

test('drafts and notes accept codes and reset together', async () => {
  const example = 'Your login code is 123456';
  await save('make', example);
  assert.equal((await drafts()).make, example);
  await save('note:one', 'Call the bakery');
  await save('note:one', example);
  assert.equal((await drafts())['note:one'], example);
  await mem.resetGathered({ personal: true });
  assert.deepEqual(await drafts(), {});
});

test('unfinished workflows stay separate from saved workflows and clear individually', async () => {
  const { readDraft } = await import('../src/lib/chats/workflow-drafts.ts');
  const prompt = 'Draft a planting calendar';
  const draft = {
    folder: 'garden',
    prompt,
    steps: {
      name: '',
      stages: [{ id: 'start', name: 'Gather dates', goal: '', workspace: { mode: 'new_worktree' } }]
    }
  };
  await save('workflow:first', JSON.stringify(draft));
  await save('workflow:another', JSON.stringify({ folder: '', prompt }));
  assert.deepEqual(readDraft((await drafts())['workflow:first']), draft);
  assert.equal(readDraft('not json'), undefined);
  assert.equal(readDraft('{"folder":"","prompt":"","steps":{"name":"","stages":[]}}'), undefined);
  assert.equal((await mem.db.query('select 1 from workflows')).rows.length, 0);
  await save('workflow:first', null);
  assert.deepEqual(await drafts(), { 'workflow:another': JSON.stringify({ folder: '', prompt }) });
  await mem.resetGathered({ personal: true });
  assert.deepEqual(await drafts(), {});
});
