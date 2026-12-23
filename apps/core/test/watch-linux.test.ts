// No contact with a real session, its windows or the login home. Both GNOME and X11 may
// report no active window. That ends a stretch without fabricating time or a title.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import * as platform from '@uuli/platform';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('watch-linux', { scan: true });
let app: string | null;
let idleMs = 0;
let queries = 0;
let readTitle: () => Promise<string>;
const titles: string[] = [];
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    os: 'linux',
    machine: 'computer',
    available: (key: platform.FeatureId, os: platform.Os = 'linux') => platform.available(key, os),
    frontApp: async (onIdle?: (ms: number) => void) => {
      queries++;
      if (idleMs) {
        onIdle?.(idleMs);
        return null;
      }
      return app;
    },
    frontWindowTitle: async (args: Parameters<typeof platform.frontWindowTitle>[0]) => {
      assert.equal(args.allowedOnLinux, true);
      assert.equal(args.allowedOnWindows, false);
      assert.equal(args.expectedApp, app);
      titles.push(args.expectedApp!);
      return readTitle();
    }
  }
});

const { memory } = await import('@uuli/memory');
const { FRONT_MS, sampleFront, currentFront, discardFront } =
  await import('#lib/server/sources/front.ts');
const { setWatch, setTitles } = await import('#lib/server/watch/sweep.ts');
const { GET: readWatch } = await import('../src/routes/api/watch/+server.ts');
const { PATCH: patchSource } = await import('../src/routes/api/sources/+server.ts');
async function changeSource(change: { source: string } | { detail: string }, on: boolean) {
  const response = await patchSource({
    request: new Request('http://127.0.0.1/api/sources', {
      method: 'PATCH',
      body: JSON.stringify({ ...change, on })
    })
  });
  assert.equal(response.status, 200);
}
const { saveState } = await import('#lib/server/watch/state.ts');
const state = { on: true, pausedUntil: null, aiSort: false, aiSortChosen: true };
const setAccess = async (apps: boolean, browser = false, searches = false) =>
  (await memory()).setSetting('access', {
    privateMode: true,
    sources: { apps, browser },
    folders: [],
    deep: { searches }
  });
const events = async () => (await memory()).events({ sources: ['apps.front'] });
let clock = 0;
async function sample(identity: string | null) {
  app = identity;
  await sampleFront(undefined, []);
  clock += FRONT_MS;
}

afterEach(() => mock.restoreAll());
beforeEach(async () => {
  discardFront();
  await emptyMemory();
  await saveState(state);
  await setAccess(true);
  titles.length = 0;
  queries = 0;
  idleMs = 0;
  clock = Date.now();
  mock.method(Date, 'now', () => clock);
  readTitle = async () => 'Orchard notes';
});

test('task draft controls follow global, profile and private access without preventing simple chat', async () => {
  const { profileId } = await import('#lib/server/mcp-grants.ts');
  const mem = await memory();
  const agent = { cli: 'claude', profileDir: '/home/fictional/.claude' } as const;
  const base = { agent, sources: {}, folders: [], aiReadsText: true };
  const controls = async () => {
    const { chatSetup, taskLimit } = await (await readWatch()).json();
    return [chatSetup, taskLimit];
  };
  await mem.setSetting('access', { ...base, aiReadsText: false });
  assert.deepEqual(await controls(), [undefined, 'full-text']);
  await mem.setSetting('access', base);
  assert.deepEqual(await controls(), [undefined, undefined]);
  await mem.setSetting('profile-text:' + profileId(agent), false);
  assert.deepEqual(await controls(), [undefined, 'profile-access']);
  await mem.setSetting('access', { ...base, privateMode: true });
  assert.deepEqual(await controls(), ['private-mode', undefined]);
  await mem.setSetting('access', { ...base, privateMode: true, agent: { cli: 'ollama' } });
  assert.deepEqual(await controls(), [undefined, undefined]);
  await mem.setSetting('access', { ...base, agent: undefined });
  assert.deepEqual(await controls(), ['connect', undefined]);
});

test('Your day can offer titles only when the app source is selected and collection is active', async () => {
  const stateForOffer = async () => {
    const { daySource, collecting } = await (await readWatch()).json();
    return { daySource, collecting };
  };
  assert.deepEqual(await stateForOffer(), { daySource: 'apps', collecting: true });
  await setWatch('pause', 30);
  assert.deepEqual(await stateForOffer(), { daySource: 'apps', collecting: false });
  await setAccess(false, true);
  assert.deepEqual(await stateForOffer(), { daySource: 'other', collecting: false });
  await setWatch('off');
  await setAccess(false);
  assert.deepEqual(await stateForOffer(), { daySource: 'none', collecting: false });
  assert.equal(queries, 0);
  assert.deepEqual(titles, []);
});

test('no app lookup without both consents, or during a breather', async () => {
  await setAccess(false);
  await sample('org.gnome.Nautilus');
  await setAccess(true);
  await setWatch('off');
  await sample('org.gnome.Nautilus');
  await setWatch('pause');
  await sample('org.gnome.Nautilus');
  assert.equal(queries, 0);
  assert.equal(currentFront(), null);
  assert.deepEqual(await events(), []);
});

test('GNOME and X11 identities group under one name, titles start off, unknown focus ends a stretch', async () => {
  await sample('org.gnome.Nautilus');
  await sample('nautilus');
  assert.equal(currentFront()?.app, 'Files');
  await sample(null);
  assert.equal(currentFront(), null);
  assert.deepEqual(titles, []);
  assert.deepEqual(
    (await events()).map((e) => [e.kind, e.body.app, e.body.minutes]),
    [['focus', 'Files', (2 * FRONT_MS) / 60000]]
  );
});

test('an untouched window does not add five minutes when GNOME declares idle', async () => {
  await setTitles(true);
  for (let i = 0; i < 15; i++) await sample('nautilus');
  idleMs = 300_000;
  await sample(null);
  assert.equal(currentFront(), null);
  assert.deepEqual(await events(), []);
});

test('GNOME idle cuts app time and each title at the last input, including a partial sample', async () => {
  await setTitles(true);
  for (let i = 0; i < 5; i++) await sample('gnome-text-editor');
  readTitle = async () => 'Window changed while away';
  for (let i = 0; i < 15; i++) await sample('gnome-text-editor');
  idleMs = 310_000;
  await sample(null);
  const noted = await events();
  assert.equal(noted.length, 2);
  assert.equal(noted.find((e) => e.kind === 'focus')?.body.minutes, 1.5);
  const window = noted.find((e) => e.kind === 'window');
  assert.equal(window?.body.title, 'Orchard notes');
  assert.equal(window?.body.minutes, 1.5);
  assert.equal(currentFront(), null);
});

test('titles are tied to the raw identity, with a separate opt-in for browser pages', async () => {
  await setTitles(true);
  await sample('gnome-text-editor');
  await sample('org.mozilla.firefox');
  await setAccess(true, true, false);
  await sample('Firefox');
  await setAccess(true, false, true);
  await sample('Chromium');
  await setAccess(true, true, true);
  await sample('org.mozilla.firefox');
  await sample(null);
  assert.deepEqual(titles, ['gnome-text-editor', 'org.mozilla.firefox']);
  assert.deepEqual(
    (await events())
      .filter((e) => e.kind === 'window')
      .map((e) => e.body.app)
      .sort(),
    ['Firefox', 'Text Editor']
  );
});

test('revoking titles or apps also drops uncommitted information', async () => {
  await setTitles(true);
  await sample('gnome-text-editor');
  await setTitles(false);
  await sample('org.gnome.Nautilus');
  await setAccess(false);
  await sample('org.gnome.Nautilus');
  assert.equal(currentFront(), null);
  assert.deepEqual(
    (await events()).map((e) => [e.kind, e.body.app]),
    [['focus', 'Text Editor']]
  );
  assert.ok(!JSON.stringify(await events()).includes('Orchard'));
});

test('pausing while a title query is in flight discards the answer', async () => {
  const ready = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<string>();
  readTitle = () => {
    ready.resolve();
    return pending.promise;
  };
  await setTitles(true);
  const reading = sample('gnome-text-editor');
  await ready.promise;
  await setWatch('pause', 15);
  pending.resolve('Orchard notes');
  await reading;
  assert.equal(currentFront(), null);
  assert.deepEqual(await events(), []);
});

test('turning off Installed apps clears the current stretch before the next sample', async () => {
  await setTitles(true);
  await sample('org.gnome.Nautilus');
  assert.equal(currentFront()?.app, 'Files');
  await changeSource({ source: 'apps' }, false);
  assert.equal(currentFront(), null);
  await changeSource({ source: 'apps' }, true);
  await sample(null);
  assert.deepEqual(await events(), []);
});

for (const change of [{ source: 'browser' }, { detail: 'searches' }]) {
  test(`revoking ${change.source ?? change.detail} drops pending browser titles but keeps allowed app time`, async () => {
    await setAccess(true, true, true);
    await setTitles(true);
    await sample('Firefox');
    assert.deepEqual(titles, ['Firefox']);
    await changeSource(change, false);
    await changeSource(change, true);
    await sample(null);
    assert.deepEqual(
      (await events()).map((e) => e.kind),
      ['focus']
    );
    await sample('gnome-text-editor');
    await changeSource(change, false);
    await sample(null);
    assert.deepEqual(
      (await events()).filter((e) => e.kind === 'window').map((e) => e.body.app),
      ['Text Editor']
    );
  });
}

test('a delayed browser title cannot come back after the permission is toggled', async () => {
  await setAccess(true, true, true);
  await setTitles(true);
  const ready = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<string>();
  readTitle = () => {
    ready.resolve();
    return pending.promise;
  };
  const reading = sample('Firefox');
  await ready.promise;
  await changeSource({ detail: 'searches' }, false);
  await changeSource({ detail: 'searches' }, true);
  pending.resolve('Orchard notes');
  await reading;
  await sample(null);
  assert.deepEqual(await events(), []);
});
