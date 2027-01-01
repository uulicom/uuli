import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('chat-commands');
const { GET, PUT } = await import('../src/routes/api/commands/+server.ts');
const update = (body: object) =>
  PUT({
    request: new Request('http://localhost/api/commands', {
      method: 'PUT',
      body: JSON.stringify(body)
    })
  } as Parameters<typeof PUT>[0]);
test('commands persist across chats and reject duplicates, stale edits and invalid names', async () => {
  const next = { name: 'brief', description: 'Short handoff', prompt: 'List open questions.' };
  assert.deepEqual(await (await GET()).json(), []);
  await update({ next });
  await assert.rejects(update({ next }), { status: 409 });
  await assert.rejects(update({ next: { ...next, name: '../bad' } }), { status: 400 });
  await assert.rejects(update({ next: { ...next, prompt: ' ' } }), { status: 400 });
  const renamed = { ...next, name: 'handoff' };
  await update({ previous: next, next: renamed });
  await assert.rejects(update({ previous: next }), { status: 409 });
  assert.deepEqual(await (await GET()).json(), [renamed]);
  await update({ previous: renamed });
  assert.deepEqual(await (await GET()).json(), []);
});
