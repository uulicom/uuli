import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, realpathSync, statSync, existsSync } from 'node:fs';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '#lib/server/live/turn.ts';
useThrowawayHome('connections', { scan: true });
const { memory } = await import('@uuli/memory');
const { draft, keys, connectionSummary, directory, effective, importServer, serverNames } =
  await import('#lib/connections.ts');
const { add, accounts, vault, remove, environment } =
  await import('#lib/server/connections/store.ts');
const { classify, discover } = await import('#lib/server/connections/catalog.ts');
const { resolveConnections, dispatch } = await import('#lib/server/connections/gateway.ts');
const { run, shutdown } = await import('#lib/server/connections/hub.ts');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { handleLocalMcp } = await import('#lib/server/live/server.ts');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { permitAsks, answerPermit } = await import('#lib/server/ai/permits.ts');
async function rpc(turn: LiveTurn, name: string, args: Record<string, unknown>) {
  const res = await handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer ' + turn.token,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    })
  );
  assert.equal(res.status, 200);
  return (await res.json()).result;
}
const token = 'fictional' + '-account-credential';
test('import selects one original name and isolates its credentials before normalizing the kind', () => {
  const servers = {
    GitHub: { url: 'https://example.invalid/mcp', headers: { Authorization: token } },
    my_server: { command: 'node', env: { LANG: 'en' } },
    unsupported: { command: null }
  };
  const raw = JSON.stringify({ mcpServers: servers });
  assert.deepEqual(serverNames(raw), Object.keys(servers));
  assert.throws(() => importServer(raw));
  assert.throws(() => importServer(raw, 'missing'));
  assert.throws(() => importServer(raw, 'unsupported'));
  const remote = importServer(raw, 'GitHub');
  assert.equal(remote.draft.kind, 'github');
  assert.equal(remote.draft.label, 'GitHub');
  assert.deepEqual(remote.secrets, { Authorization: token });
  assert.ok(!JSON.stringify(remote.draft).includes(token));
  const local = importServer(raw, 'my_server');
  assert.equal(local.draft.kind, 'my-server');
  assert.deepEqual(local.secrets, { LANG: 'en' });
  assert.deepEqual(
    importServer(JSON.stringify({ mcp_servers: { my_server: servers.my_server } })),
    local
  );
});

test('presets, import and role limits', () => {
  assert.equal(directory.length, 11);
  for (const row of directory) draft.parse(row);
  const parsed = importServer(
    JSON.stringify({
      mcpServers: {
        mail: { command: 'node', args: ['mail.js'], env: { API_KEY: token, LANG: 'en' } }
      }
    })
  );
  assert.ok(!JSON.stringify(parsed.draft).includes(token));
  assert.equal(parsed.secrets.API_KEY, token);
  assert.throws(() =>
    importServer(
      JSON.stringify({ mcpServers: { mail: { url: 'https://example.invalid/?key=' + token } } })
    )
  );
  assert.equal(effective('write', 'mail', { role: 'review' }), 'read');
  assert.equal(
    effective('write', 'mail', {
      role: 'build',
      connections: { defaultAccess: 'follow_folder', byKind: { mail: 'none' } }
    }),
    undefined
  );
  assert.equal(effective('write', 'mail', undefined, 'plan'), 'read');
  assert.equal(effective(undefined, 'mail'), undefined);
  const tools = classify(
    Array.from({ length: 20 }, (_, i) => ({ name: 'tool' + i, inputSchema: {} })),
    []
  );
  assert.deepEqual(discover(tools, false), { total: 0, tools: [] });
  tools[19].description = 'List open\nissues';
  const summary = discover(tools, true);
  assert.ok('total' in summary);
  assert.equal(summary.total, 20);
  assert.deepEqual(summary.tools[19], { name: 'tool19', description: 'List open issues' });
  const hits = discover(tools, true, 'list my issues tool');
  assert.ok(Array.isArray(hits));
  assert.equal(hits.length, 12);
  assert.deepEqual(hits[0], tools[19]);
  tools[17].accessOverride = 'read';
  assert.deepEqual(discover(tools, false, 'tool 17'), [tools[17]]);
});
test('AI drafts accept only package launches and reject shell commands', async () => {
  const { aiDraft } = await import('#lib/server/connections/assist.ts');
  const proposal = (command: string, args: string[]) =>
    aiDraft.safeParse({
      ...directory[0],
      config: { command, args, docsUrl: 'https://orchard.example/docs' }
    }).success;
  assert.ok(!proposal('sh', ['-c', 'echo orchard']));
  assert.ok(!proposal('sh', ['orchard']));
  assert.ok(!proposal('npx', ['-c', 'echo orchard']));
  assert.ok(proposal('npx', ['@orchard/mcp']));
  assert.ok(proposal('uvx', ['orchard-mcp']));
});
test('isolated accounts and inherited grants reach only authorized provider turns', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', { aiReadsText: true });
  const create = (slug: string) =>
    add({
      kind: 'linear',
      label: slug,
      slug,
      description: 'Tickets',
      config: { url: 'https://example.invalid/mcp', auth: 'bearer' },
      secrets: { token: token + slug }
    });
  const a = await create('personal'),
    b = await create('work');
  assert.notEqual((await vault(a)).values.token, (await vault(b)).values.token);
  assert.ok(!JSON.stringify(await accounts()).includes(token));
  const home = await environment(a, {}),
    other = await environment(b, {});
  assert.equal(home.PATH, await (await import('@uuli/platform')).pathList());
  assert.notEqual(home.HOME, other.HOME);
  assert.equal(statSync(home.HOME).mode & 0o777, 0o700);
  assert.equal(other.XDG_CACHE_HOME, other.HOME);
  await mem.db.query(
    "insert into chat_folders(id,name,parent_id) values('a','Personal',null),('b','Work',null),('c','Both','a')"
  );
  await mem.db.query(
    "insert into chats(id,title,folder_id,context) values('one','One','a','agent:builtin-pm'),('two','Two','b','agent:builtin-pm'),('three','Three','c','agent:builtin-reviewer')"
  );
  for (const [folder, id] of [
    ['a', a],
    ['b', b],
    ['c', b]
  ])
    await mem.setSetting('folder-defaults:' + folder, { mcp: { [id]: 'write' } });
  const { resolvedFolder, saveDefaults, folderAccess } =
    await import('#lib/server/folder-defaults.ts');
  const child = await resolvedFolder(mem.db, 'c');
  assert.deepEqual(child.defaults, {});
  const access = await folderAccess('c');
  assert.equal(access.entries.find((e) => e.id === a)?.from, 'Personal');
  assert.equal(access.entries.find((e) => e.id === b)?.from, 'Both');
  assert.ok(!JSON.stringify(access).includes(token));
  await saveDefaults('c', { ...child.defaults, connectors: true }, child.defaults);
  assert.deepEqual((await resolvedFolder(mem.db, 'c')).grants, { [a]: 'write', [b]: 'write' });
  t.mock.method(Client.prototype, 'connect', async () => {});
  t.mock.method(Client.prototype, 'listTools', async () => ({
    tools: [
      {
        name: 'list',
        description: token + 'personal',
        inputSchema: {},
        annotations: { readOnlyHint: true }
      },
      { name: 'change', inputSchema: {} }
    ]
  }));
  const call = t.mock.method(Client.prototype, 'callTool', async () => ({
    content: [{ text: 'hello' }]
  }));
  try {
    await run(a);
    assert.ok(!JSON.stringify(await accounts(a)).includes(token));
    for (const cli of ['claude', 'codex', 'ollama', 'lmstudio', 'agy', 'grok'] as const) {
      const scope = await resolveConnections('one', cli, 'ask');
      const part = connectionSummary(scope);
      assert.equal(part.who, 'Connected apps');
      assert.match(part.theirs, /personal .*Tickets/);
      assert.ok(!('yours' in part));
      assert.ok(!part.theirs.includes('work'));
      assert.deepEqual(
        scope.map((x) => [x.slug, x.access]),
        [['personal', 'write']]
      );
      assert.deepEqual(
        (await resolveConnections('two', cli)).map((x) => x.slug),
        ['work']
      );
      const scout = await resolveConnections('three', cli);
      assert.deepEqual(
        scout.map((x) => x.access),
        ['read', 'read']
      );
      const turn = {
        chat: 'three',
        access: { aiReadsText: true },
        agent: { cli },
        connections: scout,
        signal: new AbortController().signal
      } as LiveTurn;
      const schemas = await dispatch(turn, { connection: 'personal' });
      assert.ok(JSON.stringify(schemas).includes('list'));
      assert.ok(!JSON.stringify(schemas).includes('change'));
      assert.ok((await dispatch(turn, { connection: 'personal', tool: 'change' })).refused);
      assert.equal(
        (await dispatch(turn, { connection: 'personal', tool: 'list' })).lines.length,
        1
      );
    }
    assert.equal(call.mock.callCount(), 6);
    const { workers } = await import('#lib/server/workflows/active.ts');
    workers.set('one', {
      task: { agent_id: 'builtin-reviewer', target: { mode: 'ask' } },
      run: { folder_id: 'a', stages: [{ role: 'review' }], current_stage_index: 0 }
    } as import('#lib/server/workflows/active.ts').Worker);
    try {
      assert.equal((await resolveConnections('one', 'codex', 'auto'))[0]?.access, 'read');
    } finally {
      workers.delete('one');
    }
    for (const cli of ['claude', 'codex', 'ollama'] as const) {
      const turn = openTurn({
        chat: 'one',
        agent: { cli },
        access: { aiReadsText: true, liveReads: true, sources: {}, folders: [] },
        mode: 'ask',
        now: new Date(),
        firstLine: 1
      })!;
      try {
        turn.connections = await resolveConnections('one', cli, 'ask');
        const { localCatalog } = await import('#lib/server/ai/local-catalog.ts');
        const compact = await localCatalog(turn, true);
        for (const name of ['connection_tools', 'connection_call'])
          assert.equal(compact?.spec.tools.find((t) => t.name === name)?.deferLoading, false);
        assert.match(
          JSON.stringify(await rpc(turn, 'connection_tools', { connection: 'personal' })),
          /change/
        );
        const read = await rpc(turn, 'connection_call', { connection: 'personal', tool: 'list' });
        assert.match(JSON.stringify(read), /their_words_.*hello/);
        const rows = await mem.egress({ limit: 5 });
        for (const purpose of ['live:connection_tools', 'live:connection_call'])
          assert.ok(
            rows.some((row) => row.purpose === purpose),
            purpose
          );
        turn.mode = 'plan';
        assert.match(
          JSON.stringify(
            await rpc(turn, 'connection_call', { connection: 'personal', tool: 'change' })
          ),
          /read only/
        );
        turn.mode = 'ask';
        const write = rpc(turn, 'connection_call', {
          connection: 'personal',
          tool: 'change',
          arguments: { title: 'Apricot' }
        });
        for (let i = 0; i < 100 && !permitAsks().length; i++)
          await new Promise((resolve) => setTimeout(resolve, 10));
        const [card] = permitAsks();
        assert.ok(card?.local?.connectionWrite);
        assert.match(JSON.stringify(card.fields), /Apricot/);
        assert.ok(answerPermit(card.id, card.code, true));
        const changed = await write;
        assert.match(JSON.stringify(changed), /hello/);
        assert.equal(changed._meta['uuli/outcome'], 'changed');
      } finally {
        closeTurn(turn);
      }
    }
    assert.equal(call.mock.callCount(), 12);
    const { startSession, setPreset, stopSession } = await import('#lib/server/live/session.ts');
    const { developerIdentity } = await import('#lib/server/folder-defaults.ts');
    const { idOf } = await import('#lib/server/chat-models.ts');
    const path = realpathSync(process.env.UULI_SCAN_HOME!) + '/Orchard';
    mkdirSync(path + '/.git', { recursive: true });
    const identity = developerIdentity('a', path, undefined, true);
    const agent = { cli: 'codex' as const };
    const profile = idOf(agent);
    await mem.setSetting('folder-defaults:a', {
      mcp: { [a]: 'write' },
      project: path,
      isolated: false,
      developer: { scope: 'folder', identity, connections: [] }
    });
    const session = startSession('one', path, { folders: [] }, Date.now(), undefined, true, {
      identity,
      path: ['a']
    });
    assert.ok(session.ok);
    assert.ok(setPreset('one', session.session.id, profile, 'auto'));
    const auto = openTurn({
      chat: 'one',
      agent,
      access: { aiReadsText: true, liveReads: true, sources: {}, folders: [] },
      mode: 'auto',
      now: new Date(),
      firstLine: 1,
      signal: AbortSignal.timeout(2500)
    })!;
    try {
      auto.connections = await resolveConnections('one', 'codex', 'auto');
      const automatic = await rpc(auto, 'connection_call', {
        connection: 'personal',
        tool: 'change'
      });
      assert.equal(automatic._meta?.['uuli/outcome'], 'changed');
      assert.equal(call.mock.callCount(), 13);
    } finally {
      closeTurn(auto);
      stopSession('one');
    }
    const turn = openTurn({
      chat: 'one',
      agent,
      access: { aiReadsText: true, liveReads: true, sources: {}, folders: [] },
      mode: 'ask',
      now: new Date(),
      firstLine: 1,
      signal: AbortSignal.timeout(15000)
    })!;
    try {
      turn.connections = await resolveConnections('one', 'codex', 'ask');
      const invoke = (tool = 'change') =>
        rpc(turn, 'connection_call', { connection: 'personal', tool });
      const version = turn.connections[0].updated_at;
      for (const code of [-32602, -32001]) {
        call.mock.mockImplementationOnce(async () => {
          throw Object.assign(Error(), { code });
        });
        assert.equal((await invoke('list'))._meta['uuli/outcome'], 'failed');
        const [current] = await accounts(a);
        assert.deepEqual(current.updated_at, version);
        assert.equal(current.status, 'connected');
        assert.match(JSON.stringify(await invoke('list')), /hello/);
      }
      call.mock.mockImplementationOnce(async () => ({
        isError: true,
        content: [{ text: 'Missing fruit ' + token + 'personal' }]
      }));
      const failed = await invoke('list');
      assert.equal(failed._meta['uuli/outcome'], 'failed');
      assert.match(JSON.stringify(failed), /their_words_.*Missing fruit/);
      assert.ok(!JSON.stringify(failed).includes(token));

      const homes = await import('#lib/server/homes.ts');
      t.mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
      const { POST } = await import('../src/routes/api/connections/+server.ts');
      const approve = async (choice: 'session' | 'always') => {
        const pending = invoke();
        for (let i = 0; i < 200 && !permitAsks().length; i++)
          await new Promise((resolve) => setTimeout(resolve, 10));
        const [card] = permitAsks();
        assert.ok(card?.local?.connectionWrite);
        assert.ok(answerPermit(card.id, card.code, true, undefined, undefined, choice));
        assert.equal((await pending)._meta['uuli/outcome'], 'changed');
      };
      for (const choice of ['session', 'always'] as const) {
        for (const action of ['bind', 'rename', 'sync']) {
          await approve(choice);
          call.mock.mockImplementationOnce(async () => ({
            content: [{ text: 'a'.repeat(51000) }]
          }));
          const large = await invoke();
          assert.equal(large._meta['uuli/outcome'], 'changed');
          assert.match(JSON.stringify(large), /Result truncated/);
          const request = new Request('http://localhost/api/connections', {
            method: 'POST',
            body: JSON.stringify({
              action,
              id: a,
              folder: 'a',
              access: 'write',
              label: 'Orchard ' + choice,
              slug: 'personal'
            })
          });
          assert.equal((await POST({ request } as Parameters<typeof POST>[0])).status, 200);
          const previous = turn.connections[0].updated_at;
          turn.connections = await resolveConnections('one', 'codex', 'ask');
          assert.notDeepEqual(turn.connections[0].updated_at, previous);
        }
      }
      await approve('session');
      call.mock.mockImplementationOnce(async () => {
        throw Object.assign(Error(), { code: 401 });
      });
      await invoke('list');
      assert.equal((await accounts(a))[0].status, 'needs_auth');
    } finally {
      closeTurn(turn);
    }
    assert.ok(
      (await mem.db.query("select * from egress where purpose='service-request'")).rows.length >= 10
    );
  } finally {
    await shutdown();
  }
  await remove(a);
  assert.ok(!existsSync(home.HOME));
  await assert.rejects(vault(a));
  assert.equal((await vault(b)).values.token, token + 'work');
  await remove(b);
});
test('a failed first test releases the slug and a retry keeps ordinary environment values intact', async (t) => {
  const homes = await import('#lib/server/homes.ts');
  t.mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
  const { POST } = await import('../src/routes/api/connections/+server.ts');
  const create = () =>
    POST({
      request: new Request('http://localhost/api/connections', {
        method: 'POST',
        body: JSON.stringify({
          action: 'create',
          account: {
            kind: 'orchard',
            label: 'Harvest',
            slug: 'harvest',
            description: 'Fruit',
            config: {
              command: 'orchard',
              args: [],
              envKeys: ['DEBUG', 'LOG_LEVEL', 'REGION'],
              secretEnvKeys: ['API_KEY']
            },
            secrets: { DEBUG: '1', LOG_LEVEL: 'info', REGION: 'orchard', API_KEY: token }
          }
        })
      })
    } as Parameters<typeof POST>[0]);
  const connect = t.mock.method(Client.prototype, 'connect', async () => {});
  connect.mock.mockImplementationOnce(async () => {
    throw Error();
  });
  const name = 'orchard_info1';
  const text = 'orchard info 1 ' + token;
  t.mock.method(Client.prototype, 'listTools', async () => ({
    tools: [{ name, description: text, inputSchema: {} }]
  }));
  t.mock.method(Client.prototype, 'callTool', async () => ({ content: [{ text }] }));
  await assert.rejects(create(), { status: 502 });
  assert.ok(!(await accounts()).some((a) => a.slug === 'harvest'));
  const { id } = await (await create()).json();
  try {
    await assert.rejects(create(), { status: 409 });
    const [a] = await accounts(id);
    assert.equal(a.tools[0].name, name);
    assert.equal(a.tools[0].description, 'orchard info 1 [hidden]');
    const out = await run(id, {
      name,
      arguments: {},
      signal: new AbortController().signal,
      version: JSON.stringify(a.updated_at),
      allowed: async () => true
    });
    assert.deepEqual(out.value, [{ text: 'orchard info 1 [hidden]' }]);
  } finally {
    await shutdown();
    await remove(id);
  }
});
test('OAuth registers with PKCE, consumes state once and refreshes only the selected account', async () => {
  const { oauth, SignIn, consume } = await import('#lib/server/connections/oauth.ts');
  const base = 'https://orchard.example';
  const url = base + '/mcp';
  const id = await add({
    label: 'Orchard',
    slug: 'orchard',
    kind: 'orchard',
    description: 'Harvest',
    config: { url, auth: 'oauth' },
    secrets: {}
  });
  for (const d of directory.filter((d) => ['gmail', 'slack'].includes(d.kind)))
    assert.deepEqual(keys(d.config), ['client_id', 'client_secret']);
  let requests = 0;
  const fake: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.startsWith('/.well-known/oauth-protected-resource'))
      return Response.json({ resource: url, authorization_servers: [base] });
    if (path.startsWith('/.well-known/'))
      return Response.json({
        issuer: base,
        authorization_endpoint: base + '/authorize',
        token_endpoint: base + '/token',
        registration_endpoint: base + '/register',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256']
      });
    if (path === '/register')
      return Response.json({
        client_id: 'orchard',
        redirect_uris: [JSON.parse(String(init?.body)).redirect_uris[0]],
        token_endpoint_auth_method: 'none'
      });
    assert.equal(path, '/token');
    requests++;
    assert.match(String(init?.body), requests === 1 ? /code_verifier=/ : /refresh_token=/);
    return Response.json({
      access_token: token + requests,
      refresh_token: token + 'renew',
      token_type: 'Bearer',
      expires_in: 10
    });
  };
  try {
    let link: URL | undefined;
    try {
      await oauth(id, url, await vault(id), true, undefined, fake);
    } catch (e) {
      if (!(e instanceof SignIn) || !e.link) throw e;
      link = new URL(e.link);
    }
    assert.equal(link?.searchParams.get('code_challenge_method'), 'S256');
    const state = link!.searchParams.get('state')!;
    const flow = consume(state)!;
    assert.equal(flow.id, id);
    assert.equal(consume(state), undefined);
    await oauth(
      id,
      url,
      await vault(id),
      false,
      { code: 'fictional', verifier: flow.verifier },
      fake
    );
    await oauth(id, url, await vault(id), false, undefined, fake);
    assert.equal((await vault(id)).tokens?.access_token, token + '2');
    assert.ok(!JSON.stringify(await accounts(id)).includes(token));
    await assert.rejects(
      oauth(
        id,
        url,
        { values: { client_id: 'registered', client_secret: token } },
        true,
        undefined,
        fake
      ),
      (e) =>
        e instanceof SignIn &&
        !!e.link &&
        new URL(e.link).searchParams.get('client_id') === 'registered' &&
        !e.link.includes(token)
    );
  } finally {
    await remove(id);
  }
});

test('Streamable HTTP falls back only for incompatible transports, and local clients close on shutdown', async (t) => {
  const { StreamableHTTPClientTransport } =
    await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { SSEClientTransport } = await import('@modelcontextprotocol/sdk/client/sse.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { checkedFetch } = await import('#lib/server/ai/connection-request.ts');
  await assert.rejects(checkedFetch('https://127.0.0.1/'));
  let fallback = 0,
    local = 0;
  t.mock.method(Client.prototype, 'connect', async (transport: unknown) => {
    if (transport instanceof StreamableHTTPClientTransport)
      throw Object.assign(Error(), { code: 405 });
    if (transport instanceof SSEClientTransport) fallback++;
    if (transport instanceof StdioClientTransport) local++;
  });
  const close = t.mock.method(Client.prototype, 'close', async () => {});
  t.mock.method(Client.prototype, 'listTools', async () => ({ tools: [] }));
  const ids: string[] = [];
  try {
    for (const slug of ['first', 'second', 'remote']) {
      const config =
        slug === 'remote'
          ? { url: 'https://orchard.example/mcp', auth: 'none' }
          : { command: 'orchard', args: [] };
      const id = await add({
        label: slug,
        kind: 'orchard',
        description: 'Harvest',
        slug,
        config,
        secrets: {}
      });
      ids.push(id);
      await run(id);
    }
    assert.equal(fallback, 1);
    assert.equal(local, 2);
    const count = close.mock.callCount();
    await shutdown();
    assert.equal(close.mock.callCount(), count + 3);
  } finally {
    await shutdown();
    for (const id of ids) await remove(id);
  }
});
test('Connections follows Agents on the rail and is searchable while provider settings keep their previous alias', async () => {
  const { railPlaces } = await import('#lib/shell/places.ts');
  const { findSettings, sections } = await import('#lib/settings/catalog.ts');
  const index = railPlaces.findIndex((p) => p.href === '/agents');
  assert.ok(index >= 0);
  const child = railPlaces[index + 1];
  assert.equal(child?.href, '/agents?tab=connections');
  assert.equal(child?.label, 'Connections');
  assert.ok(child?.words.includes('mcp'));
  assert.equal(sections.find((s) => s[0] === 'connect')?.[1], 'AI providers');
  assert.ok(findSettings('AI connections', false).length);
});

test('discovery ranks names and read overrides before descriptions and packs whole schemas', () => {
  const view = {
    type: 'object',
    properties: {
      id: { type: 'string', pattern: 'a'.repeat(5000) },
      state: { enum: ['open', 'closed'], description: 'Choose the issue state' }
    },
    required: ['id'],
    additionalProperties: false
  };
  const inputSchema = {
    $schema: 'draft',
    type: 'object',
    properties: { view: { $ref: '#/$defs/view' } },
    $defs: { view: { ...view, description: 'verbose'.repeat(10000) } },
    required: ['view'],
    additionalProperties: false
  };
  const tools = classify(
    [
      'other',
      'save_issue_view',
      'getIssueView',
      'get_issue_view',
      ...Array.from({ length: 169 }, (_, i) => 'issueView' + i)
    ].map((name) => ({ name, inputSchema, description: 'get issue view' })),
    []
  );
  tools[3].accessOverride = 'read';
  const hits = discover(tools, true, 'get issue view');
  assert.ok(Array.isArray(hits));
  assert.deepEqual(
    hits.slice(0, 2).map((t) => t.name),
    ['get_issue_view', 'getIssueView']
  );
  assert.ok(hits.length > 2 && hits.length < 12);
  assert.ok(JSON.stringify(hits).length <= 50000);
  for (const hit of hits)
    assert.deepEqual(hit.inputSchema, {
      type: 'object',
      properties: inputSchema.properties,
      $defs: {
        view: { ...view, description: inputSchema.$defs.view.description.slice(0, 511) + '…' }
      },
      required: ['view'],
      additionalProperties: false
    });
  const exact = discover(tools, true, 'getIssueView');
  assert.ok(Array.isArray(exact));
  assert.equal(exact[0].name, 'getIssueView');
  const read = discover(tools, false, 'getIssueView');
  assert.ok(Array.isArray(read));
  assert.deepEqual(
    read.map((t) => t.name),
    ['get_issue_view']
  );
  assert.ok(inputSchema.$defs.view.description);
  const large = discover(
    tools.map((t) => ({ ...t, name: t.name.repeat(100) })),
    true
  );
  assert.ok('total' in large && large.total === 173);
  assert.ok(JSON.stringify(large).length <= 50000);
});

test('a single oversized schema retains its shape or explicitly reports the limit', () => {
  const inputSchema = {
    type: 'object',
    properties: {
      view: { type: 'string', description: 'The view ID', pattern: 'a'.repeat(51000) }
    },
    required: ['view'],
    additionalProperties: false
  };
  const tools = classify([{ name: 'findView', inputSchema }], []);
  const hit = discover(tools, true, 'find_view');
  assert.ok(Array.isArray(hit));
  assert.match(hit[0].description, /Patterns omitted/);
  assert.deepEqual(hit[0].inputSchema, {
    ...inputSchema,
    properties: { view: { type: 'string', description: 'The view ID' } }
  });
  tools[0].inputSchema = { enum: ['x'.repeat(51000)] };
  const huge = discover(tools, true, 'findView');
  assert.ok(Array.isArray(huge));
  assert.equal(huge[0].inputSchema, null);
  assert.match(huge[0].description, /too large/);
  assert.ok(JSON.stringify(huge).length <= 50000);
});

test('discovery shortens long prose first and keeps short parameter hints', () => {
  const pattern = 'x'.repeat(49500);
  const priority = { type: 'integer', description: '0=None, 1=Urgent', enum: [0, 1] };
  const inputSchema = {
    properties: { priority, id: { pattern, description: 'Long explanation. '.repeat(50) } }
  };
  const result = discover(classify([{ name: 'priority', inputSchema }], []), true, 'priority');
  assert.ok(Array.isArray(result));
  assert.deepEqual(result[0].inputSchema, {
    properties: {
      priority,
      id: { pattern, description: inputSchema.properties.id.description.slice(0, 127) + '…' }
    }
  });
  assert.ok(JSON.stringify(result).length <= 50000);
});

test('discovery drops parameter prose before dropping constraints', () => {
  const pattern = 'x'.repeat(49800);
  const inputSchema = {
    properties: { priority: { pattern, description: '0=None, 1=Urgent. '.repeat(50) } }
  };
  const result = discover(classify([{ name: 'priority', inputSchema }], []), true, 'priority');
  assert.ok(Array.isArray(result));
  assert.deepEqual(result[0].inputSchema, { properties: { priority: { pattern } } });
  assert.ok(JSON.stringify(result).length <= 50000);
});
