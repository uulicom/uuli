import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Reveal } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { setupProgress } from '#lib/flow/setup-progress.ts';
import type { SetupDraft } from '#lib/flow/setup-draft.ts';

useThrowawayHome('setup-progress', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { GET, PUT } = await import('../src/routes/api/onboarding/+server.ts');

const disk: SetupDraft = {
  version: 1,
  screen: 'ask',
  mode: 'private',
  preview: 'private',
  agentKey: 'none',
  muted: true,
  askDetail: 'disk',
  answer: null,
  asksFolders: false,
  allowing: false,
  noteDay: false,
  pending: null,
  guardOn: {},
  pickedOn: 'ready'
};
const sharing: SetupDraft = {
  ...disk,
  screen: 'connect',
  mode: 'connected',
  preview: 'connected',
  agentKey: 'claude|/fiction/blue',
  pickedOn: 'access',
  guardOn: { money: true },
  noteDay: true,
  askDetail: null,
  answer: { yes: true },
  pending: {
    agent: { cli: 'claude', profileDir: '/fiction/blue' },
    folders: ['/fiction/art'],
    sources: { messages: true, calendar: false, files: true },
    deep: {
      documents: false,
      searches: false,
      aiPrompts: false,
      fullDisk: true,
      messages: true,
      calendar: false
    }
  },
  picks: { names: false, text: true, files: false, sort: false }
};
function put(value: unknown) {
  return PUT({
    request: new Request('http://localhost/api/onboarding', {
      method: 'PUT',
      body: JSON.stringify(value)
    })
  });
}
const read = async () => (await GET()).json();

test('a restart restores the disk question without activating access or reusing a system grant', async () => {
  const mem = await memory();
  assert.equal(await read(), null);
  const before = await mem.getSetting('access');
  assert.equal((await put(disk)).status, 200);
  assert.deepEqual(await read(), disk);
  assert.equal((await put(sharing)).status, 200);
  const saved = await read();
  const expected = structuredClone(sharing);
  expected.pending!.deep!.fullDisk = false;
  assert.deepEqual(saved, expected);
  assert.deepEqual(await mem.getSetting('access'), before);
  await put(null);
  assert.equal(await read(), null);
});

test('invalid drafts cannot start a scan, substitute a profile or replace a valid choice', async () => {
  await put(disk);
  for (const bad of [
    { ...disk, screen: 'run' },
    { ...disk, screen: 'reveal' },
    { ...disk, version: 0 },
    { ...disk, screen: 'access' },
    { ...disk, screen: 'connect' },
    { ...sharing, mode: 'private' },
    { ...sharing, agentKey: 'codex|/fiction/red' },
    { ...sharing, picks: { text: 'true' } },
    { ...sharing, pending: { ...sharing.pending, sources: { files: 'true' } } }
  ])
    assert.equal((await put(bad)).status, 400);
  assert.deepEqual(await read(), disk);
  const mem = await memory();
  await mem.setSetting('onboarding-draft', { screen: 'run' });
  assert.equal(await read(), null);
});

test('a reset or a completed reveal supersedes unfinished setup', async () => {
  const mem = await memory();
  await put(disk);
  await mem.resetGathered();
  assert.equal(await read(), null);
  await put(sharing);
  await mem.saveReveal('example-reveal', 'example-run', {
    headline: 'A fictional garden'
  } as Reveal);
  assert.equal(await read(), null);
  await put(disk);
  assert.equal(await mem.getSetting('onboarding-draft'), null);
});

test('opening Settings waits for the latest choice, even with an earlier write in flight', async () => {
  const seen: unknown[] = [];
  const first = Promise.withResolvers<Response>();
  const progress = setupProgress(async (_url, options) => {
    seen.push(JSON.parse(String(options?.body)));
    return seen.length === 1 ? first.promise : new Response();
  });
  void progress.save(disk);
  void progress.save(sharing);
  void progress.save(sharing);
  await Promise.resolve();
  assert.deepEqual(seen, [disk]);
  first.resolve(new Response());
  assert.equal(await progress.flush(), true);
  await progress.save(null);
  assert.deepEqual(seen, [disk, sharing, null]);
});

test('a refused save can be retried', async () => {
  let tries = 0;
  const progress = setupProgress(async () => {
    if (!tries++) throw new Error('restarting');
    return new Response();
  });
  assert.equal(await progress.save(disk), false);
  assert.equal(await progress.save(disk), true);
  progress.reset();
  assert.equal(await progress.save(disk), true);
  assert.equal(tries, 3);
});
