import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Reveal } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { revealProgress, setupProgress } from '#lib/flow/setup-progress.ts';
import { resumeScreen, type SetupDraft } from '#lib/flow/setup-draft.ts';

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
    pillSees: false,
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

test('an interrupted scan keeps the reviewed settings without granting access', async () => {
  const mem = await memory();
  await mem.resetGathered();
  const before = await mem.getSetting('access');
  assert.equal((await put({ ...sharing, scanning: true })).status, 200);
  const saved = await read();
  assert.equal(saved.scanning, true);
  assert.deepEqual(saved.picks, sharing.picks);
  assert.equal(saved.pending.deep.fullDisk, false);
  assert.equal((await put({ ...sharing, scanning: true, picks: undefined })).status, 400);
  assert.equal((await put({ ...disk, scanning: true })).status, 400);
  assert.deepEqual(await mem.getSetting('access'), before);
});

test('a ready reveal resumes until finish, including when the final script arrives late', async () => {
  const mem = await memory();
  await mem.resetGathered();
  const { FIXTURE_REVEAL: reveal } = await import('#lib/reveal/fixture.ts');
  const route = await import('../src/routes/api/reveal/+server.ts');
  const resume = async () => (await (await route.GET()).json()).resume;
  const move = (run: string, beat: string | null) =>
    route.PUT({
      request: new Request('http://localhost/api/reveal', {
        method: 'PUT',
        body: JSON.stringify({ run, beat })
      })
    });
  await put(disk);
  await mem.saveReveal('first', 'run1', reveal, true);
  assert.equal(await read(), null);
  assert.deepEqual(await resume(), { run: 'run1', beat: '' });
  const beat = reveal.script[2].id;
  assert.equal((await move('run1', 'unknown')).status, 400);
  assert.equal((await move('run1', beat)).status, 200);
  await mem.saveReveal('first', 'run1', { ...reveal, headline: 'Ready.' }, true);
  await move('different', null);
  assert.equal((await mem.latestReveal())?.headline, 'Ready.');
  assert.deepEqual(await resume(), { run: 'run1', beat });
  await move('run1', null);
  await move('run1', beat);
  await mem.saveReveal('first', 'run1', reveal, true);
  assert.equal(await resume(), undefined);
  await mem.saveReveal('second', 'run2', reveal);
  assert.equal(await resume(), undefined);
  await mem.resetGathered();
  assert.equal(await resume(), undefined);
  assert.equal(await mem.latestReveal(), null);
});

test('a fast skip waits for a pending beat and persists completion last', async () => {
  const sent: unknown[] = [];
  const first = Promise.withResolvers<Response>();
  const progress = revealProgress(async (path, init) => {
    assert.equal(path, '/api/reveal');
    sent.push(JSON.parse(String(init?.body)).beat);
    return sent.length === 1 ? first.promise : new Response();
  });
  void progress.save({ run: 'one', beat: 'intro' });
  const finished = progress.save({ run: 'one', beat: null });
  await Promise.resolve();
  assert.deepEqual(sent, ['intro']);
  first.resolve(new Response());
  assert.equal(await finished, true);
  assert.deepEqual(sent, ['intro', null]);
});

test('Go and Customize resume the exact profile and switches without a system grant', async () => {
  for (const screen of ['ready', 'access'] as const) {
    const draft = {
      ...sharing,
      screen,
      picks: { names: false, text: true, files: false, sort: false }
    };
    await put(draft);
    const restored = await read();
    assert.deepEqual(restored, {
      ...draft,
      pending: { ...draft.pending, deep: { ...draft.pending!.deep, fullDisk: false } }
    });
  }
  await put(null);
});

test('reopening setup restores review, never a folder prompt or an automatic restart', () => {
  for (const screen of ['ask', 'folders', 'ready', 'connect'] as const)
    assert.equal(resumeScreen({ ...sharing, screen }), 'ready');
  assert.equal(resumeScreen({ ...sharing, screen: 'access' }), 'access');
  assert.equal(resumeScreen({ ...sharing, scanning: true }), 'run');
});

test('choosing Home survives late enrichment, reopening and dismissal for this run only', async () => {
  const mem = await memory();
  const { FIXTURE_REVEAL: reveal } = await import('#lib/reveal/fixture.ts');
  const route = await import('../src/routes/api/reveal/+server.ts');
  const read = async () => (await route.GET()).json();
  const choose = async (run: string, action: string) =>
    (
      await route.POST({
        request: new Request('http://localhost/api/reveal', {
          method: 'POST',
          body: JSON.stringify({ run, action })
        })
      })
    ).status;
  await mem.resetGathered();
  await mem.saveReveal('checkpoint', 'example', { ...reveal, generatedBy: 'local' }, true);
  assert.equal(await choose('different', 'home'), 409);
  assert.equal(await choose('example', 'dismiss'), 409);
  assert.equal(await choose('example', 'home'), 200);
  assert.equal((await read()).resume, undefined);
  assert.deepEqual((await read()).home, { run: 'example', ready: true });
  await mem.saveReveal('checkpoint', 'example', reveal, true);
  assert.deepEqual((await read()).home, { run: 'example', ready: true });
  assert.equal(await choose('example', 'dismiss'), 200);
  await mem.saveReveal('checkpoint', 'example', reveal, true);
  assert.equal((await read()).home, undefined);
  assert.equal((await read()).resume, undefined);
  assert.equal(await choose('example', 'home'), 409);
  await mem.resetGathered();
});
