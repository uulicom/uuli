import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('oauth', { scan: true });

test('registered clients survive reconnect and rejected refresh grants, with each destination recorded first', async (t) => {
  const { memory } = await import('@uuli/memory');
  const mem = await memory();
  const { withHistory } = await import('#lib/server/diagnostics.ts');
  const { openHistory } = await import('#lib/server/diagnostic-store.ts');
  const history = openHistory(root + '/diagnostics');
  t.after(() => history.close());
  const url = 'https://fruit.example/mcp';
  const issuer = 'https://identity.example';
  const secret = 'fictional' + '-credential';
  let revoked = false;
  let challenges = 0;
  let rejected = false;
  let attempts = 0;
  let requests = 0;
  const rows = async () =>
    (
      await mem.db.query(
        "select * from egress where purpose='service-request' and to_ai='web:identity.example'"
      )
    ).rows;
  const fake: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const { origin, pathname } = new URL(req.url);
    if (revoked && req.url === url) {
      assert.equal(req.headers.get('authorization'), 'Bearer ' + secret);
      challenges++;
      return new Response(null, { status: 401 });
    }
    if (origin === 'https://fruit.example')
      return Response.json({ resource: url, authorization_servers: [issuer] });
    assert.equal(origin, issuer);
    const ledger = await rows();
    assert.equal(ledger.length, ++requests);
    assert.ok(!JSON.stringify(ledger).includes(secret));
    if (pathname.startsWith('/.well-known/'))
      return Response.json({
        issuer,
        authorization_endpoint: (revoked ? 'https://accounts.google.com' : issuer) + '/authorize',
        token_endpoint: issuer + '/token',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256']
      });
    assert.equal(pathname, '/token');
    const body = new URLSearchParams(await req.text());
    assert.equal(body.get('client_secret'), secret);
    assert.equal(body.get('client_id'), 'orchard');
    if (rejected) {
      attempts++;
      assert.equal(body.get('grant_type'), 'refresh_token');
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    return Response.json({
      access_token: secret + 'access',
      refresh_token: secret + 'refresh',
      token_type: 'Bearer',
      expires_in: 5
    });
  };
  t.mock.module('#lib/server/ai/connection-request.ts', { exports: { checkedFetch: fake } });
  const homes = await import('#lib/server/homes.ts');
  t.mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const connect = t.mock.method(Client.prototype, 'connect', async () => {});
  t.mock.method(Client.prototype, 'listTools', async () => ({ tools: [] }));
  const { add, accounts, vault, save, remove } = await import('#lib/server/connections/store.ts');
  const { run, stop } = await import('#lib/server/connections/hub.ts');
  const { SignIn, consume } = await import('#lib/server/connections/oauth.ts');
  const { POST } = await import('../src/routes/api/connections/+server.ts');
  const { directory } = await import('#lib/connections.ts');
  assert.equal(
    directory.find((d) => d.kind === 'gmail')?.config.url,
    'https://gmailmcp.googleapis.com/mcp/v1'
  );
  const id = await add({
    kind: 'fruit',
    slug: 'fruit',
    label: 'Fruit',
    description: 'Harvest',
    config: { url, auth: 'oauth' },
    secrets: {},
    client: { client_id: 'orchard', client_secret: secret }
  });
  const post = async (action: string) =>
    (
      await POST({
        request: new Request('http://localhost/api/connections', {
          method: 'POST',
          body: JSON.stringify({ action, id, values: {} })
        })
      } as Parameters<typeof POST>[0])
    ).json();
  try {
    for (const chat of [true, false]) {
      rejected = false;
      const link = new URL((await withHistory(history, () => post('auth'))).link);
      const actions = history.read(0).filter((row) => row.event === 'connection.action');
      assert.equal(actions.length, chat ? 1 : 2);
      assert.ok(
        actions.every(
          ({ data }) => 'operation' in data && data.operation === 'auth' && 'ok' in data && data.ok
        )
      );
      assert.equal(link.searchParams.has('prompt'), false);
      assert.equal(link.searchParams.has('access_type'), false);
      assert.equal(link.searchParams.get('client_id'), 'orchard');
      const flow = consume(link.searchParams.get('state')!)!;
      await run(id, undefined, { code: 'fictional', verifier: flow.verifier });
      const [account] = await accounts(id);
      assert.ok(!JSON.stringify(account).includes(secret));
      rejected = true;
      if (chat)
        await assert.rejects(
          run(id, {
            name: 'pick',
            arguments: {},
            signal: new AbortController().signal,
            version: JSON.stringify(account.updated_at),
            allowed: async () => true
          }),
          SignIn
        );
      else assert.equal(new URL((await post('sync')).link).origin, issuer);
      assert.equal((await accounts(id))[0].status, 'needs_auth');
      const data = await vault(id);
      assert.equal(data.tokens, undefined);
      assert.equal(data.expires, undefined);
      assert.equal(data.client?.client_secret, secret);
    }
    assert.equal(attempts, 2);
    connect.mock.restore();
    revoked = true;
    for (const expires of [undefined, Date.now() + 3600000]) {
      await save(id, {
        ...(await vault(id)),
        tokens: { access_token: secret, token_type: 'Bearer' },
        expires
      });
      const link = new URL((await post('sync')).link);
      assert.equal(link.origin, 'https://accounts.google.com');
      assert.equal(link.searchParams.get('access_type'), 'offline');
      assert.equal(link.searchParams.get('prompt'), 'consent');
      assert.equal(consume(link.searchParams.get('state')!)?.id, id);
      assert.equal((await accounts(id))[0].status, 'needs_auth');
      assert.equal((await vault(id)).tokens, undefined);
    }
    assert.equal(challenges, 2);
    const before = requests;
    const start = mem.startEgress.bind(mem);
    t.mock.method(
      Object.getPrototypeOf(mem),
      'startEgress',
      async (row: Parameters<typeof start>[0]) => {
        if (row.to === 'web:identity.example') throw Error();
        return start(row);
      }
    );
    await assert.rejects(run(id));
    assert.equal(requests, before);
  } finally {
    await stop(id);
    await remove(id);
  }
});
