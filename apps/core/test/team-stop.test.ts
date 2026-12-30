import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('team-stop', { scan: true });
const { team } = await import('./worker-fixture.ts');
const { POST } = await import('../src/routes/api/agents/+server.ts');

test('Stop team cancels remaining work through the standard route and preserves the other team', async (t) => {
  const target = await team(t, ['completed', 'running', 'queued']);
  const sibling = await team(t, ['running'], target.parent);
  const request = new Request('http://localhost/api/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'stop_run', id: target.id })
  });
  const response = await POST({ request } as Parameters<typeof POST>[0]);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal((await target.current()).status, 'cancelled');
  assert.deepEqual(
    (await target.tasks()).map((task) => task.status),
    ['completed', 'cancelled', 'cancelled']
  );
  assert.equal((await sibling.current()).status, 'running');
  assert.equal((await sibling.tasks())[0].status, 'running');
});
