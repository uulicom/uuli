// The lock on Uuli's own server (docs/decisions/2026-12-10_only-the-uuli-window-opens-uuli.md).
// In the app the shell sends the key as the first line on stdin; the window signs in at
// `/sign-in?key=...&to=...`, which sets an HttpOnly, SameSite=Strict cookie. Every other request
// without the cookie is refused, except the MCP endpoints (each has its own token) and the build's
// immutable files.
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('sign-in');

const { appPreviewGrant, fromShell, keyFrom, lock, onThisServer, startSignIn } =
  await import('../src/lib/server/sign-in.ts');

// This file's process is the app: the shell's key arrives on a stdin of the test's own.
const KEY = randomBytes(32).toString('hex');
const stdin = new PassThrough();
const started = startSignIn({ env: { UULI_APP: '1' }, stdin });
stdin.write(`${KEY}\n`);
await started;

/** A request as the hooks give it to the lock, on port 4600. */
function ev(
  path: string,
  opts: { cookie?: string; accept?: string; method?: string; host?: string } = {}
) {
  const url = new URL(`http://127.0.0.1:4600${path}`);
  const host = opts.host ?? '127.0.0.1:4600';
  const headers = new Headers({ host, ...(opts.accept ? { accept: opts.accept } : {}) });
  const name = `uuli_key_${URL.parse(`http://${host}`)?.port || '80'}`;
  return {
    url,
    request: new Request(url, { method: opts.method ?? 'GET', headers }),
    cookies: { get: (n: string) => (n === name ? opts.cookie : undefined) }
  };
}

test('with the window key a request goes on', () => {
  assert.equal(lock(ev('/api/keepers', { cookie: KEY })), null);
  assert.equal(lock(ev('/today', { cookie: KEY, accept: 'text/html' })), null);
  assert.equal(lock(ev('/today/__data.json', { cookie: KEY })), null);
});

test('without the key, or with a wrong one, every page and route is refused', async () => {
  for (const cookie of [undefined, '', 'a'.repeat(64), KEY.slice(1), `${KEY}0`]) {
    const res = lock(ev('/api/ready', { cookie, method: 'POST' }));
    assert.equal(res?.status, 401, String(cookie));
    assert.equal(await res?.text(), 'unauthorized');
  }
  const page = lock(ev('/', { accept: 'text/html,application/xhtml+xml' }));
  assert.equal(page?.status, 401);
  assert.equal(page?.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.ok((await page?.text())?.includes('Open Uuli from its window.'));
  assert.equal(lock(ev('/today/__data.json'))?.status, 401);
  assert.equal(lock(ev('/api/health'))?.status, 401);
});

test('the sign-in with the right key sets the cookie and goes on to the page asked for', () => {
  const res = lock(ev(`/sign-in?key=${KEY}&to=${encodeURIComponent('/panel')}`));
  assert.equal(res?.status, 303);
  assert.equal(res?.headers.get('location'), '/panel');
  assert.equal(
    res?.headers.get('set-cookie'),
    `uuli_key_4600=${KEY}; Path=/; HttpOnly; SameSite=Strict`
  );
  assert.equal(res?.headers.get('cache-control'), 'no-store');
  // With no `to`, Home; on another port, a cookie named for that port.
  const other = lock(ev(`/sign-in?key=${KEY}`, { host: '127.0.0.1:4610' }));
  assert.equal(other?.headers.get('location'), '/');
  assert.match(other?.headers.get('set-cookie') ?? '', /^uuli_key_4610=/);
});

test('the sign-in with a wrong or missing key, or not a GET, sets nothing', () => {
  for (const path of ['/sign-in', `/sign-in?key=${'0'.repeat(64)}`, `/sign-in?key=${KEY}x`]) {
    const res = lock(ev(path, { accept: 'text/html' }));
    assert.equal(res?.status, 401, path);
    assert.equal(res?.headers.get('set-cookie'), null, path);
  }
  const post = lock(ev(`/sign-in?key=${KEY}`, { method: 'POST' }));
  assert.equal(post?.status, 401);
  assert.equal(post?.headers.get('set-cookie'), null);
});

test('the sign-in goes on only to a path on this server', () => {
  for (const to of [
    null,
    '',
    'https://evil.example/',
    '//evil.example/x',
    '/\\evil.example/x',
    '/\t/evil.example',
    'javascript:alert(1)',
    'today',
    `/sign-in?key=${KEY}`
  ])
    assert.equal(onThisServer(to), '/', String(to));
  assert.equal(onThisServer('/panel'), '/panel');
  assert.equal(onThisServer('/chats/a?b=1'), '/chats/a?b=1');
  assert.equal(onThisServer('/a/../today'), '/today');
  const res = lock(ev(`/sign-in?key=${KEY}&to=${encodeURIComponent('//evil.example')}`));
  assert.equal(res?.headers.get('location'), '/');
});

test('the MCP endpoints and the build files answer without the window key', () => {
  assert.equal(lock(ev('/mcp', { method: 'POST' })), null);
  assert.equal(lock(ev('/mcp/local', { method: 'POST' })), null);
  assert.equal(lock(ev('/mcp/ask', { method: 'POST' })), null);
  assert.equal(lock(ev('/_app/immutable/entry/start.js')), null);
  // Only those paths: nothing under or beside them.
  for (const path of ['/mcp/other', '/mcpx', '/mcp/local/x', '/_app/version.json', '/_app/env.js'])
    assert.equal(lock(ev(path))?.status, 401, path);
  // A path that walks out of them is read as where it lands.
  assert.equal(lock(ev('/mcp/../api/keepers'))?.status, 401);
  assert.equal(lock(ev('/_app/immutable/../../api/keepers'))?.status, 401);
});

test('the key never sits in the environment', () => {
  assert.ok(!Object.values(process.env).some((v) => v?.includes(KEY)));
});

test('the shell key is the first line on stdin, and only a key', async () => {
  const send = async (text: string | null, ms = 200) => {
    const s = new PassThrough();
    const got = keyFrom(s, ms);
    if (text !== null) s.write(text);
    return got;
  };
  assert.equal(await send(`${KEY}\n`), KEY);
  assert.equal(await send(`${KEY}\r\n`), KEY);
  assert.equal(await send(`${KEY}`), null, 'no line end before the wait is over');
  assert.equal(await send('not a key\n'), null);
  assert.equal(await send(`${KEY.toUpperCase()}\n`), null);
  assert.equal(await send(null), null, 'nothing within the wait');
  assert.equal(await send('a'.repeat(300)), null, 'too long without a line end');
  const ended = new PassThrough();
  const got = keyFrom(ended, 5_000);
  ended.end();
  assert.equal(await got, null, 'stdin closed first');
});

test('a release credential belongs to diagnostics alone and never changes the window key', async () => {
  const { readRelease, telemetryTarget } = await import('../src/lib/server/telemetry-release.ts');
  const token = randomBytes(32).toString('hex');
  const build = 'abcdef123456';
  const version = '0.0.17';
  const send = async (suffix: string) => {
    const pipe = new PassThrough();
    const got = keyFrom(pipe, 200, readRelease);
    pipe.write(KEY);
    pipe.end(` ${suffix}\n`);
    return got;
  };
  const previous = { ...process.env };
  try {
    process.env.UULI_APP = '1';
    delete process.env.VITE_UULI_DESKTOP_DEV;
    delete process.env.UULI_TELEMETRY_URL;
    assert.equal(telemetryTarget(), null);
    const suffix = `${token} ${build} ${version}`;
    assert.equal(await send(suffix + ' unexpected'), null);
    assert.equal(telemetryTarget(), null);
    assert.equal(await send(suffix), KEY);
    assert.deepEqual(telemetryTarget(), {
      endpoint: 'https://telemetry.uuli.com',
      channel: 'stable',
      token,
      version,
      build
    });
    assert.equal(telemetryTarget('http://127.0.0.1:8787'), null);
    assert.equal(lock(ev('/api/telemetry', { cookie: token }))?.status, 401);
    process.env.VITE_UULI_DESKTOP_DEV = 'daily';
    assert.equal(telemetryTarget(), null);
  } finally {
    for (const name of ['UULI_APP', 'VITE_UULI_DESKTOP_DEV', 'UULI_TELEMETRY_URL']) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});

test('the signed-in window alone cannot report a verified update', () => {
  const event = ev('/api/updates', { cookie: KEY, method: 'POST' });
  assert.equal(lock(event), null);
  assert.equal(fromShell(event.request), false);
  event.request.headers.set('x-uuli-shell', 'wrong');
  assert.equal(fromShell(event.request), false);
  event.request.headers.set('x-uuli-shell', KEY);
  assert.equal(fromShell(event.request), true);
});

test('only a successful shell sign-in restores a page during a command', async () => {
  const { boxRunning, restoreDevPage, whileCommandsRun } =
    await import('../src/lib/server/live/guard.ts');
  const stop = boxRunning();
  try {
    const tab = ev('/api/chats');
    const valid = ev('/sign-in?key=' + KEY);
    const invalid = ev('/sign-in?key=wrong');
    const refused = lock(invalid)!;
    restoreDevPage(invalid.url, refused);
    assert.equal(refused.headers.get('set-cookie'), null);
    const signed = lock(valid)!;
    restoreDevPage(valid.url, signed);
    const page = signed.headers.getSetCookie().find((s) => s.startsWith('uuli_page_4600='));
    assert.ok(page?.includes('HttpOnly'));
    const get = (name: string) =>
      name === 'uuli_page_4600' ? page?.split(';')[0].split('=')[1] : undefined;
    const set = () => {};
    assert.equal(whileCommandsRun({ ...tab, cookies: { get, set } }), null);
    assert.equal(whileCommandsRun({ ...tab, cookies: { get: () => undefined, set } })?.status, 403);
  } finally {
    stop();
  }
});

test('Dev reopens a single active chat, groups its services and leaves unrelated destinations alone', async () => {
  const { resumePage } = await import('../src/lib/server/runtime.ts');
  assert.equal(resumePage([], []), '/');
  assert.equal(resumePage(['a'], ['b']), '/chats/a');
  assert.equal(resumePage([], ['b', 'b']), '/chats/b');
  assert.equal(resumePage(['a', 'b'], []), '/home');
  assert.equal(resumePage([], ['../bad']), '/home');
});

test('desktop app preview grants are short lived and scoped separately from terminals', () => {
  const url = 'http://127.0.0.1:3000/test';
  const start = Date.now();
  const ticket = appPreviewGrant('garden', url);
  assert.ok(ticket);
  const { payload, signature, expires } = JSON.parse(ticket);
  assert.deepEqual(JSON.parse(payload), { chat: 'garden', url, expires });
  assert.ok(expires >= start + 10_000 && expires <= Date.now() + 10_000);
  assert.equal(
    signature,
    createHmac('sha256', KEY).update('uuli-preview-v1\0').update(payload).digest('base64')
  );
  assert.ok(!ticket.includes(KEY));
});

test('only the shell can check which terminal owners were archived or deleted', async () => {
  const { POST } = await import('../src/routes/api/runtime/+server.ts');
  const { createChat, deleteChat } = await import('#lib/server/chats.ts');
  const { archiveChats } = await import('#lib/server/chat-folders.ts');
  const ids = await Promise.all([1, 2, 3].map(async () => (await createChat({})).id));
  const flags = async (key: string) => {
    const request = new Request('http://127.0.0.1:4600/api/runtime', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-uuli-shell': key },
      body: JSON.stringify({ terminalOwners: ids })
    });
    return (await POST({ request } as Parameters<typeof POST>[0])).json();
  };
  await assert.rejects(flags('wrong'));
  assert.deepEqual(await flags(KEY), [false, false, false]);
  await archiveChats([ids[0]]);
  await deleteChat(ids[1]);
  assert.deepEqual(await flags(KEY), [true, true, false]);
});
