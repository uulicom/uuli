import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('private-mode', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { accessAfterRun } = await import('#lib/server/pipeline.ts');
const { POST: leave } = await import('../src/routes/api/private-mode/+server.ts');
const { POST: connect } = await import('../src/routes/api/connect/+server.ts');
const { POST: pick } = await import('../src/routes/api/agent-tools/+server.ts');
const { POST: share } = await import('../src/routes/api/ai-access/+server.ts');
const { elevenVoiceList } = await import('#lib/server/ai/eleven.ts');
const url = new URL('http://localhost:4600/api/connect');
const event = (body: unknown) => ({
  request: new Request(url, { method: 'POST', body: JSON.stringify(body) }),
  url
});

test('Private survives a repeat scan, blocks connection and leaves only on a separate click', async () => {
  const mem = await memory();
  const base = { sources: {}, folders: [], privateMode: true };
  const access = accessAfterRun(
    { ...base, privateMode: false, aiReadsText: true, agent: { cli: 'codex' } },
    base
  );
  assert.equal(access.agent, undefined);
  assert.equal(access.privateMode, true);
  assert.equal(access.aiReadsText, false);
  await mem.setSetting('access', access);
  assert.equal(
    (await connect(event({ cli: 'codex' }) as Parameters<typeof connect>[0])).status,
    403
  );
  await assert.rejects(pick(event({ agent: { cli: 'codex' } }) as Parameters<typeof pick>[0]), {
    status: 403
  });
  await assert.rejects(share(event({ readsText: true }) as Parameters<typeof share>[0]), {
    status: 403
  });
  assert.equal(await elevenVoiceList('unused'), null);
  assert.equal((await leave(event({}))).status, 400);
  assert.equal((await leave(event({ leavePrivate: true }))).status, 200);
  assert.deepEqual(await mem.getSetting('access'), {
    ...JSON.parse(JSON.stringify(access)),
    privateMode: false,
    agent: null
  });
  assert.equal((await leave(event({ leavePrivate: true }))).status, 400);
});
