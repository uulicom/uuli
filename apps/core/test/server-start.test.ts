// Server start: a ledger row left open when the server last stopped reads "No answer" once the
// server hooks have loaded, with the clocks stopped too, and a ledger that cannot be written does
// not stop the server from starting. A reply held for Undo when Uuli stopped is ready again. And the
// hooks' `handle` serves only requests addressed to this Mac that hold the Uuli window's key.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import type { Handle } from '@sveltejs/kit/hooks';
import type { EgressStart } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('server-start', { closeMemory: false });

const { memory } = await import('@uuli/memory');

const request: EgressStart = {
  purpose: 'reveal',
  to: 'claude',
  profile: null,
  model: null,
  tools: false,
  bytes: 4200,
  withheld: [],
  pieces: null
};

test('a request cut off when the server stopped reads as not answered once the server starts again', async () => {
  const mem = await memory();
  const cut = await mem.startEgress(request);
  const answered = await mem.startEgress(request);
  await mem.finishEgress(answered, { ok: true, tokens: 900, ms: 1500 });

  const { withHistory } = await import('#lib/server/diagnostics.ts');
  const { openHistory } = await import('#lib/server/diagnostic-store.ts');
  const history = openHistory(join(process.env.UULI_HOME!, 'start-steps'));
  await withHistory(history, () => import('../src/hooks.server.ts'));
  const steps = history
    .read(0)
    .filter((row) => row.event === 'startup.step')
    .map((row) => row.data);
  history.close();
  assert.deepEqual(
    steps,
    ['signIn', 'memory', 'requests', 'search', 'drafts', 'ready'].map((step) => ({ step }))
  );

  const ok = new Map((await mem.egress({ limit: 10 })).map((r) => [r.id, r.ok]));
  assert.equal(ok.get(cut), false);
  assert.equal(ok.get(answered), true);
});

test('a reply held for Undo when Uuli stopped is ready again once the server starts, and one handed to Messages then is never sent again', async () => {
  const mem = await memory();
  const at = new Date().toISOString();
  await mem.db.query(
    `insert into ready (id, item_id, channel, app, to_name, to_handle, text, draft, checks, status, send_at, created)
     values ('held', 'k1', 'messages', 'Messages', 'Nora', '+15550001111', 'On my way', 'On my way', '[]', 'sending', $1, $1),
            ('going', 'k2', 'messages', 'Messages', 'Nora', '+15550001111', 'See you', 'See you', '[]', 'going', $1, $1)`,
    [at]
  );

  // The hooks again, as a new start: the query makes it a module of its own.
  await import(new URL('../src/hooks.server.ts?held', import.meta.url).href);

  const rows = await mem.db.query<{ id: string; status: string; result: string | null }>(
    `select id, status, result from ready order by id`
  );
  assert.deepEqual(rows.rows, [
    { id: 'going', status: 'failed', result: 'unknown' },
    { id: 'held', status: 'ready', result: null }
  ]);
});

test('a hot reload does not consume a reset scheduled for the next start', async () => {
  const mem = await memory();
  await mem.setSetting('clear-memory-on-start', true);
  try {
    await import(new URL('../src/hooks.server.ts?reload', import.meta.url).href);
    assert.equal(await mem.getSetting('clear-memory-on-start'), true);
  } finally {
    await mem.setSetting('clear-memory-on-start', false);
  }
});

test('Allow once reaches a waiting browser card during a managed preview only from a preexisting window', async () => {
  const { handle } = await import('../src/hooks.server.ts');
  const { boxRunning } = await import('#lib/server/live/guard.ts');
  const { openPermitCall, closePermitCall, askLocal, permitAsks } =
    await import('#lib/server/ai/permits.ts');
  const { POST } = await import('../src/routes/api/permits/[id]/+server.ts');
  const jar = new Map([['uuli_key_4610', ownKey()]]);
  const window = {
    get: (name: string) => jar.get(name),
    set: (name: string, value: string) => jar.set(name, value)
  };
  const host = '127.0.0.1:4610';
  const page = new URL('http://' + host + '/chats/demo');
  await handle({
    event: {
      url: page,
      request: new Request(page, { headers: { host, accept: 'text/html' } }),
      cookies: window
    },
    resolve: async () => new Response('ok')
  } as unknown as Parameters<Handle>[0]);
  const stop = boxRunning('/tmp/fixture');
  const call = openPermitCall({ scope: 'chat:demo', chat: 'demo', where: 'A chat' }, [], true);
  try {
    const pending = askLocal(
      call,
      { preview: 'open-preview', title: 'Open the preview?', detail: 'Local page' },
      { Address: 'http://127.0.0.1:4321/' },
      new AbortController().signal
    );
    const [card] = permitAsks();
    assert.ok(card);
    const click = (cookies: Pick<typeof window, 'get'>) => {
      const url = new URL('/api/permits/' + card.id, page);
      const request = new Request(url, {
        method: 'POST',
        headers: { host, 'content-type': 'application/json' },
        body: JSON.stringify({ allow: true, code: card.code })
      });
      return handle({
        event: { url, request, cookies },
        resolve: () => POST({ request, params: { id: card.id } } as never)
      } as unknown as Parameters<Handle>[0]);
    };
    assert.equal(
      (await click({ get: (n) => (n === 'uuli_key_4610' ? ownKey() : undefined) })).status,
      403
    );
    assert.equal(permitAsks().length, 1);
    assert.equal((await click(window)).status, 200);
    assert.equal(await pending, true);
    assert.equal(permitAsks().length, 0);
  } finally {
    closePermitCall(call);
    stop();
  }
});

test('the server still starts when the ledger cannot be written, and logs only the error category', async () => {
  const errors = mock.method(console, 'error', () => {});
  await (await memory()).close();

  // A second load of the hooks, as `vite dev` does on a code change, now meets a closed database.
  // The query makes it a module of its own, so the hooks run again.
  await import(new URL('../src/hooks.server.ts?closed', import.meta.url).href);

  const said = errors.mock.calls.map((c) => String(c.arguments[0]));
  const startup = errors.mock.calls.filter((c) => c.arguments[0] === 'uuli: startup failed');
  assert.ok(startup.every((c) => c.arguments.length === 1));
  errors.mock.restore();
  assert.ok(said.includes('uuli: startup failed'), `logged: ${JSON.stringify(said)}`);
});

/** The key this process made for itself, with no shell: the hooks keep it in the data folder. */
const ownKey = () => readFileSync(join(process.env.UULI_HOME!, 'sign-in-key'), 'utf8').trim();

/** Sends one request through the hooks' `handle`, and says whether a route ran. */
async function send(
  host: string | null,
  opts: { cookie?: string; path?: string; accept?: string } = {}
) {
  const { handle } = await import('../src/hooks.server.ts');
  let resolved = false;
  const headers = new Headers(host === null ? {} : { host });
  if (opts.accept) headers.set('accept', opts.accept);
  const url = new URL(`http://127.0.0.1:4600${opts.path ?? '/api/overlay'}`);
  // The lock reads its cookie by the port's name; the command guard reads the page cookie.
  const port = host ? (URL.parse(`http://${host}`)?.port ?? '') : '';
  const jar = new Map(opts.cookie ? [[`uuli_key_${port || '80'}`, opts.cookie]] : []);
  const cookies = { get: (n: string) => jar.get(n), set: () => {} };
  const event = { request: new Request(url, { headers }), url, cookies };
  const res = await handle({
    event,
    resolve: async () => {
      resolved = true;
      return new Response('ok');
    }
  } as unknown as Parameters<Handle>[0]);
  return { status: res.status, body: await res.text(), resolved };
}

test('a request whose Host is not this Mac is refused before any route runs', async () => {
  const cookie = ownKey();
  assert.deepEqual(await send('evil.example:4600', { cookie }), {
    status: 403,
    body: 'forbidden',
    resolved: false
  });
  assert.equal((await send('127.0.0.1.evil.example', { cookie })).resolved, false);
  assert.equal((await send(null, { cookie })).resolved, false, 'a missing Host is refused');
  for (const host of ['127.0.0.1:4600', 'localhost:4600', '[::1]:4600'])
    assert.deepEqual(
      await send(host, { cookie }),
      { status: 200, body: 'ok', resolved: true },
      host
    );
});

test('with no shell the server makes its own key, keeps it 0600 in its data folder and in no variable', () => {
  const key = ownKey();
  assert.match(key, /^[0-9a-f]{64}$/);
  const file = join(process.env.UULI_HOME!, 'sign-in-key');
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!Object.values(process.env).some((v) => v?.includes(key)), 'the key is in process.env');
});

test('a request to this Mac without the window key is refused, the page with a short word', async () => {
  assert.deepEqual(await send('127.0.0.1:4600'), {
    status: 401,
    body: 'unauthorized',
    resolved: false
  });
  assert.equal((await send('127.0.0.1:4600', { cookie: 'a'.repeat(64) })).status, 401);
  const page = await send('127.0.0.1:4600', { path: '/today', accept: 'text/html' });
  assert.equal(page.status, 401);
  assert.ok(page.body.includes('sign-in link'), page.body);
});

test('a trusted developer preview leaves new authenticated pages available during its run', async () => {
  const { boxRunning } = await import('#lib/server/live/guard.ts');
  const preview = boxRunning('/tmp/demo', true);
  const host = '127.0.0.1:4600';
  const page = { path: '/chats', accept: 'text/html', cookie: ownKey() };
  try {
    assert.equal((await send(host, page)).status, 200);
    assert.equal((await send(host, { ...page, cookie: undefined })).status, 401);
    const command = boxRunning();
    try {
      assert.equal((await send(host, page)).status, 403);
    } finally {
      command();
    }
    assert.equal((await send(host, page)).status, 200);
  } finally {
    preview();
  }
});
