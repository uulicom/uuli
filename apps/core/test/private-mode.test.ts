import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('private-mode', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { accessAfterRun } = await import('#lib/server/pipeline.ts');
const { POST: leave } = await import('../src/routes/api/private-mode/+server.ts');
const { POST: connect } = await import('../src/routes/api/connect/+server.ts');
const { GET: selected, POST: pick } = await import('../src/routes/api/agent-tools/+server.ts');
const { POST: share } = await import('../src/routes/api/ai-access/+server.ts');
const { elevenVoiceList } = await import('#lib/server/ai/eleven.ts');
const url = new URL('http://localhost:4600/api/connect');
const event = (body: unknown) => ({
  request: new Request(url, { method: 'POST', body: JSON.stringify(body) }),
  url
});

test('the chat header gets only the selected AI and respects Private mode', async () => {
  const mem = await memory();
  for (const privateMode of [false, true]) {
    await mem.setSetting('access', {
      agent: { cli: 'codex', profileDir: '/fixture/login' },
      privateMode
    });
    const response = await selected({
      url: new URL('http://localhost/api/agent-tools?selection')
    } as Parameters<typeof selected>[0]);
    assert.deepEqual(await response.json(), { agent: privateMode ? null : 'codex', privateMode });
  }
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

test('a profile limit applies independently to incoming lookups and outgoing chat, with a global ceiling', async () => {
  const {
    provision,
    changeGrant,
    profileId,
    caller,
    grantFor,
    profilesForSettings,
    fullTextAllowed,
    sharingSignal
  } = await import('#lib/server/mcp-grants.ts');
  const { openGate } = await import('#lib/server/gate/index.ts');
  const { POST: change } = await import('../src/routes/api/mcp-profiles/+server.ts');
  const mem = await memory();
  const work = { cli: 'claude' as const, profileDir: '/fixture/work' };
  const personal = { cli: 'claude' as const, profileDir: '/fixture/personal' };
  const access = {
    agent: personal,
    aiReadsText: true,
    aiSaves: true,
    agentTools: true,
    sources: { messages: true },
    folders: [],
    photos: true
  };
  await mem.setSetting('access', access);
  for (const agent of [work, personal]) {
    await provision(agent);
    await changeGrant(profileId(agent), 'read');
  }
  const set = (id: string, fullText: unknown) =>
    change({
      url,
      request: new Request(url, {
        method: 'POST',
        headers: { origin: url.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ id, fullText })
      })
    } as never);
  await assert.rejects(set(profileId(work), 'false'), { status: 400 });
  await assert.rejects(set('unknown', true), { status: 404 });
  assert.equal((await set(profileId(work), false)).status, 200);
  assert.equal(await fullTextAllowed(access, work), false);
  assert.equal(await fullTextAllowed(access, personal), true);
  const incoming = async (agent: typeof personal) =>
    caller.run(
      (await grantFor(profileId(agent)))!,
      async () => (await openGate('mcp:read_text')).fullText
    );
  assert.deepEqual(await Promise.all([incoming(work), incoming(personal)]), [false, true]);
  assert.equal((await openGate('chat')).fullText, true);
  await mem.mergeSetting('access', { agent: work });
  assert.equal((await openGate('chat')).fullText, false);
  await mem.mergeSetting('access', { aiReadsText: false });
  assert.equal(await incoming(personal), false);
  await mem.mergeSetting('access', { aiReadsText: true });
  const signal = sharingSignal();
  assert.equal((await leave(event({ enterPrivate: true }))).status, 200);
  assert.equal(signal.aborted, true);
  const saved = await mem.getSetting<typeof access & { privateMode: boolean }>('access');
  assert.equal(saved?.privateMode, true);
  assert.equal(saved?.agent, null);
  assert.equal(saved?.aiSaves, false);
  assert.equal(saved?.photos, true);
  assert.equal(saved?.sources.messages, true);
  await assert.rejects(set(profileId(work), true), { status: 403 });
  assert.equal((await leave(event({ leavePrivate: true }))).status, 200);
  assert.ok((await profilesForSettings()).every((g) => g.level === 'pending'));
  assert.equal((await openGate('chat')).fullText, false);
  await mem.mergeSetting('access', { agent: personal, aiReadsText: true });
  assert.equal(await fullTextAllowed(access, work), false);
  assert.equal((await set(profileId(work), true)).status, 200);
  assert.equal(await fullTextAllowed(access, work), true);
});
