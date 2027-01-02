import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('chat-resources');
let desktop = false;
const mac = await import('../src/lib/server/live/mac-command.ts');
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => desktop }
});
const server = { chat: '', session: 'one', port: 4321, token: 'abc', ready: true };
const dev = await import('../src/lib/server/live/dev-server.ts');
mock.module('../src/lib/server/live/dev-server.ts', {
  exports: { ...dev, previewRows: () => [server] }
});
const session = {
  id: server.session,
  folder: '/garden',
  worktree: { folder: '/garden', source: '/source' },
  commandsFine: true
};
const mode = await import('../src/lib/server/live/mode.ts');
mock.module('../src/lib/server/live/mode.ts', {
  exports: { ...mode, effectiveSession: async () => structuredClone(session) }
});
const opened: string[] = [];
let revoke = false;
const browser = await import('../src/lib/server/live/preview-browser.ts');
const openPreview: typeof browser.openPreview = (id, port, token, name, _, allowed) =>
  browser.openPreview(
    id,
    port,
    token,
    name,
    {
      previewToken: () => server.token,
      readyUrl: async () => {
        if (revoke) session.commandsFine = false;
        return 'http://127.0.0.1:4321/';
      },
      openItem: async (url) => {
        opened.push(url);
        return true;
      },
      openApp: async () => false
    },
    allowed
  );
mock.module('../src/lib/server/live/preview-browser.ts', { exports: { ...browser, openPreview } });
const { GET } = await import('../src/routes/api/chats/+server.ts');
const { POST } = await import('../src/routes/api/chats/[id]/work/+server.ts');
const { createChat } = await import('../src/lib/server/chats.ts');
const { linkPull } = await import('../src/lib/server/live/resources.ts');
const { save } = await import('../src/lib/server/live/pull-watch.ts');

test('chat resources and stop watching work on Mac without a Dev build and stay private elsewhere', async () => {
  const { id } = await createChat({});
  server.chat = id;
  const pull = { repo: 'orchard/garden', number: 7, sha: 'a'.repeat(40) };
  const link = { ...pull, kind: 'published' as const };
  await linkPull(id, link);
  await save(id, {
    ...pull,
    state: 'waiting',
    branch: 'tree',
    base: 'main',
    merge: false,
    until: Date.now() + 60000,
    account: 'meadow',
    profile: 'local',
    auto: false
  });
  const read = async (query = 'pulls&resources') => {
    const response = await GET({ url: new URL('http://localhost/api/chats?' + query) });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  const stop = async (sha = pull.sha) =>
    (
      await POST({
        params: { id },
        request: new Request('http://localhost/api/chats/' + id + '/work', {
          method: 'POST',
          body: JSON.stringify({ pull: pull.number, sha, state: 'waiting' })
        })
      } as Parameters<typeof POST>[0])
    ).json();
  assert.deepEqual(await read(), { rows: {}, links: {}, servers: [] });
  assert.deepEqual(await stop(), { ok: false });
  desktop = true;
  const { rows, links, servers } = await read();
  assert.equal(rows[id].state, 'waiting');
  assert.equal('account' in rows[id], false);
  assert.deepEqual(await read('pulls'), rows);
  assert.deepEqual(links[id], [link]);
  assert.deepEqual(servers, [{ ...server, endpoints: [] }]);
  assert.deepEqual(await stop('b'.repeat(40)), { ok: false });
  assert.deepEqual(await stop(), { ok: true });
  const next = await read();
  assert.equal(next.rows[id].state, 'stopped');
  assert.deepEqual(next.links[id], [{ ...link, state: 'stopped' }]);
  assert.deepEqual(next.servers, servers);
});

test('only a ready service in this Mac chat opens and access is checked again after probing', async () => {
  const { id } = await createChat({});
  const open = async (token = server.token) =>
    (
      await POST({
        params: { id },
        request: new Request('http://localhost/api/chats/' + id + '/work', {
          method: 'POST',
          body: JSON.stringify({
            openPreview: true,
            session: server.session,
            port: server.port,
            token
          })
        })
      } as Parameters<typeof POST>[0])
    ).json();
  desktop = true;
  server.chat = 'another';
  assert.deepEqual(await open(), { ok: false });
  server.chat = id;
  desktop = false;
  assert.deepEqual(await open(), { ok: false });
  desktop = true;
  assert.deepEqual(await open('stale'), { ok: false });
  server.ready = false;
  assert.deepEqual(await open(), { ok: false });
  server.ready = true;
  assert.deepEqual(await open(), { ok: true });
  revoke = true;
  assert.deepEqual(await open(), { ok: false });
  assert.deepEqual(opened, ['http://127.0.0.1:4321/']);
});

test('log tabs follow fresh launch tokens, scoped to a chat, session and service', async () => {
  const { logId, logService } = await import('../src/lib/chats/resources.ts');
  const task = {
    chat: 'one',
    session: 'test',
    configuration: 'Guide',
    service: 'Site',
    token: 'starting',
    port: 0
  };
  const id = logId(task);
  const site = { ...task, port: 4700, token: 'listener', launchId: 'new-launch', ready: true };
  const resources = { links: {}, servers: [site], activity: [task] };
  assert.equal(logService(resources, id)?.token, 'new-launch');
  assert.equal(logService({ ...resources, servers: [] }, id)?.token, 'starting');
  for (const other of [{ chat: 'two' }, { session: 'other' }, { service: 'API' }])
    assert.equal(logService(resources, logId({ ...task, ...other })), undefined);
  assert.notEqual(
    logId({ ...task, configuration: undefined, port: 4700 }),
    logId({ ...task, configuration: undefined, port: 4800 })
  );
});
