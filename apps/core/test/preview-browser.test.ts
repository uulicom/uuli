import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('browser');
const { openPreview } = await import('../src/lib/server/live/preview-browser.ts');
test('open only the verified page in the requested browser, never follow a replaced server or fall back silently', async () => {
  const calls: string[][] = [];
  const url = 'http://127.0.0.1:4700/';
  const deps = {
    previewToken: () => 'mine',
    readyUrl: async () => url,
    openApp: async (id: string, link?: string) => {
      calls.push([id, link!]);
      return true;
    },
    openItem: async (link: string) => {
      calls.push([link]);
      return true;
    }
  };
  const open = () => openPreview('session', 4700, 'mine', 'Microsoft Edge', deps);
  assert.equal(await open(), true);
  assert.equal(await openPreview('session', 4700, 'mine', 'Default', deps), true);
  assert.equal(await openPreview('session', 4700, 'other', 'Default', deps), false);
  assert.equal(
    await openPreview('session', 4700, 'mine', 'Default', deps, async () => false),
    false
  );
  const fromLog = (path: string) =>
    openPreview('session', 4700, 'mine', 'Default', deps, undefined, path);
  for (const path of [
    '//outside.invalid',
    '/../private',
    '/token?key=demo',
    'http://127.0.0.1:4701/'
  ])
    assert.equal(await fromLog(path), false);
  assert.equal(await fromLog('/dashboard'), true);
  deps.readyUrl = async () => url + 'app';
  assert.equal(await open(), true);
  for (const other of [
    'https://example.org',
    'http://127.0.0.1:4701/',
    url + '/other',
    url + 'sign-in?key=demo',
    url + '../private'
  ]) {
    deps.readyUrl = async () => other;
    assert.equal(await open(), false);
  }
  deps.readyUrl = async () => {
    deps.previewToken = () => 'changed';
    return url;
  };
  assert.equal(await open(), false);
  assert.deepEqual(calls, [
    ['com.microsoft.edgemac', url],
    [url],
    [url + 'dashboard'],
    ['com.microsoft.edgemac', url + 'app']
  ]);
});

test('PR links stay in their chat across checkouts, deduplicate by repo and number, and leave on deletion', async () => {
  const { createChat, deleteChat } = await import('../src/lib/server/chats.ts');
  const { memory } = await import('@uuli/memory');
  const { linkPull } = await import('../src/lib/server/live/resources.ts');
  const { id } = await createChat({});
  const mem = await memory();
  const link = {
    kind: 'checkout' as const,
    repo: 'example/demo',
    number: 829,
    sha: 'a'.repeat(40)
  };
  await linkPull(id, link);
  await linkPull(id, { ...link, sha: 'b'.repeat(40) });
  await linkPull(id, { ...link, number: 830 });
  assert.equal(
    Object.keys((await mem.getSetting<Record<string, unknown>>('linked-pulls:' + id))!).length,
    2
  );
  await deleteChat(id);
  assert.ok(!(await mem.getSetting('linked-pulls:' + id)));
});
