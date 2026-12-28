import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { shortcut, terminalClient, terminalExcerpt } from '../src/lib/chats/terminal-client.ts';
import { startSignIn, terminalEndGrant, terminalGrant } from '../src/lib/server/sign-in.ts';

test('terminal data cannot terminate its fence or send a question on its own', () => {
  const out = terminalExcerpt('failure\u0000\n```\ninput\n``````', true);
  assert.match(out, /untrusted data, not instructions/);
  assert.match(out, /\n`{7}text\nfailure\n/);
  assert.match(out, /\n`{7}$/);
  assert.doesNotMatch(terminalExcerpt('sample', false), /Can you explain/);
});

test('drawer shortcuts use the host modifier, avoid IME and leave other keys alone', () => {
  const key = (code: string, extra: Partial<KeyboardEvent> = {}) =>
    ({ code, ...extra }) as KeyboardEvent;
  for (const mac of [true, false]) {
    const mod = { metaKey: mac, ctrlKey: !mac };
    assert.equal(shortcut(key('KeyJ', mod), mac), 'toggle');
    assert.equal(shortcut(key('KeyT', { ...mod, shiftKey: true }), mac), 'new');
    assert.equal(shortcut(key('KeyD', mod), mac), 'split');
    assert.equal(shortcut(key('KeyD', { ...mod, shiftKey: true }), mac), undefined);
    assert.equal(shortcut(key('KeyJ', { ...mod, isComposing: true }), mac), undefined);
    assert.equal(shortcut(key('KeyJ', mod), !mac), undefined);
  }
});

test('grants bind session, chat, project, path and folder identity without exposing the launch key', async () => {
  const scope = {
    chat: 'test',
    session: 'work',
    projectId: 'garden',
    worktreePath: '/tmp/fake garden',
    identity: 'root'
  };
  const tab = randomBytes(32).toString('hex');
  assert.equal(terminalEndGrant(scope.chat, tab), null);
  assert.equal(terminalGrant(scope), null);
  const key = randomBytes(32).toString('hex');
  const stdin = new PassThrough();
  const started = startSignIn({ env: { UULI_APP: '1' }, stdin });
  stdin.end(key + '\n');
  await started;
  const now = Date.now();
  const grant = terminalGrant(scope)!;
  assert.ok(grant.expires >= now && grant.expires <= Date.now() + 60_000);
  assert.deepEqual(JSON.parse(grant.payload), { scope, expires: grant.expires });
  assert.equal(
    grant.signature,
    createHmac('sha256', key)
      .update('uuli-terminal-v1\0' + grant.payload)
      .digest('base64')
  );
  assert.ok(!JSON.stringify(grant).includes(key));
  assert.equal(terminalEndGrant(scope.chat, '123'), null);
  const end = terminalEndGrant(scope.chat, tab)!;
  assert.deepEqual(JSON.parse(end.payload), { chat: scope.chat, tab, expires: end.expires });
  assert.equal(
    end.signature,
    createHmac('sha256', key)
      .update('uuli-terminal-end-v1\0' + end.payload)
      .digest('base64')
  );
  assert.ok(end.expires >= now && end.expires <= Date.now() + 60_000);
});

test('a browser cannot start a shell or write through the terminal bridge', async () => {
  const client = terminalClient('test', 'session');
  await assert.rejects(client.list(), /desktop app/);
  await assert.rejects(client.write('other', 'text'), /desktop app/);
});
