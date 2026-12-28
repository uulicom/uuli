import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('restart-review', { closeMemory: true });
process.env.UULI_UPDATER = '0.0.19';
const { startSignIn } = await import('../src/lib/server/sign-in.ts');
const { updateGate } = await import('../src/lib/server/updates.ts');
const { POST } = await import('../src/routes/api/updates/+server.ts');
const key = randomBytes(32).toString('hex');
const stdin = new PassThrough();
const started = startSignIn({ env: { UULI_APP: '1' }, stdin });
stdin.write(key + '\n');
await started;
const version = '0.0.20';
async function post(body: object, shell = false) {
  const request = new Request('http://127.0.0.1:4600/api/updates', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(shell ? { 'x-uuli-shell': key } : {}) },
    body: JSON.stringify({ version, ...body })
  });
  const response = await POST({ request } as Parameters<typeof POST>[0]);
  return response.json();
}

test('Install only opens review while busy and a close reply cannot also authorize installation', async () => {
  const tab = { chat: 'chat-a', kind: 'terminal', number: 1, key: 'tab-a' };
  const ready = { phase: 'ready', terminals: 1, tabs: [tab] };
  await assert.rejects(post(ready), { status: 403 });
  await post(ready, true);
  const first = await post({ action: 'now' });
  assert.equal(first.now, false);
  assert.deepEqual(first.work, [{ chat: tab.chat, kind: tab.kind, key: tab.key, stoppable: true }]);
  assert.equal((await post({ action: 'wait' })).now, true);
  assert.deepEqual(await post(ready, true), {});
  assert.equal((await post({ action: 'later' })).now, false);
  await assert.rejects(post({ action: 'stop-all', keys: ['wrong'] }), { status: 409 });
  assert.equal((await post({ action: 'stop-all', keys: [tab.key] })).now, true);
  assert.deepEqual(await post(ready, true), { stopFor: version, endTerminals: [tab.key] });
  const idle = { phase: 'ready', terminals: 0, tabs: [] };
  updateGate.writes++;
  assert.deepEqual(await post(idle, true), {});
  updateGate.writes--;
  assert.deepEqual(await post(idle, true), { install: version });
  await post({ action: 'later' });
  assert.deepEqual(await post({ phase: 'confirm', terminals: 0 }, true), {});
  assert.equal((await post({ action: 'now' })).now, true);
  assert.deepEqual(await post({ phase: 'confirm', terminals: 0 }, true), { install: version });
  assert.ok(updateGate.restartingUntil > 0);
});
