import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Reveal } from '@uuli/contract';
import { useThrowawayHome, emptyMemory } from './home.ts';

useThrowawayHome('activity-count');
const { memory } = await import('@uuli/memory');
const { dailyStatus, setDaily, countDay, dailyNotice, answerDailyNotice } =
  await import('#lib/server/activity-count.ts');

test('only a new Fully connected setup may confirm the daily count default', async (t) => {
  const original = process.env;
  process.env = {
    ...original,
    VITE_UULI_DESKTOP_DEV: 'fresh',
    UULI_TELEMETRY_URL: '',
    UULI_SCAN_HOME: ''
  };
  t.after(() => {
    process.env = original;
  });
  const db = await memory();
  assert.equal((await dailyStatus()).fresh, true);
  assert.equal(await setDaily(true, true), false);
  const draft = { mode: 'connected', daily: true, scanning: true };
  for (const other of [
    { mode: 'private' },
    { mode: 'balanced' },
    { daily: false },
    { daily: undefined },
    { scanning: false }
  ]) {
    await db.setSetting('onboarding-draft', { ...draft, ...other });
    assert.equal(await setDaily(true, true), false);
  }
  const { PUT, GET } = await import('../src/routes/api/onboarding/+server.ts');
  const response = await PUT({
    request: new Request('http://localhost/api/onboarding', {
      method: 'PUT',
      body: JSON.stringify({
        ...draft,
        version: 1,
        screen: 'connect',
        preview: 'connected',
        agentKey: 'claude|',
        muted: false,
        askDetail: null,
        answer: null,
        asksFolders: false,
        allowing: false,
        noteDay: true,
        pending: {
          agent: { cli: 'claude' },
          folders: [],
          sources: {},
          deep: { documents: true, searches: true, aiPrompts: true, fullDisk: false }
        },
        guardOn: {},
        pickedOn: 'ready',
        picks: { names: true, text: true, files: true, sort: true }
      })
    })
  });
  assert.equal(response.status, 200);
  assert.equal((await (await GET()).json()).daily, true);
  await db.setSetting('access', { privateMode: false });
  assert.equal((await dailyStatus()).fresh, false);
  assert.equal(await setDaily(true, true), false);
  await db.db.query("delete from settings where key='access'");
  assert.equal(await setDaily(true, true), true);
  assert.equal(await countDay(), false);
  await db.setSetting('access', { privateMode: false });
  assert.equal(await countDay(), true);
  assert.equal(await setDaily(false, false), true);
  await db.db.query("delete from settings where key='access'");
  assert.equal(await setDaily(true, true), false);
  assert.equal((await dailyStatus()).enabled, false);
  process.env.VITE_UULI_DESKTOP_DEV = '';
  assert.equal((await dailyStatus()).mode, 'off');
  assert.equal(await setDaily(true, true), false);
});

test('the update notice appears only after setup and remembers either answer', async (t) => {
  const original = process.env;
  process.env = {
    ...original,
    VITE_UULI_DESKTOP_DEV: 'daily',
    UULI_TELEMETRY_URL: '',
    UULI_SCAN_HOME: ''
  };
  t.after(() => {
    process.env = original;
  });
  const db = await memory();
  for (const enabled of [false, true]) {
    await emptyMemory();
    assert.equal(await dailyNotice(), null);
    await db.setSetting('access', { privateMode: false });
    assert.equal(await dailyNotice(), null);
    await db.saveReveal('first', 'run', { headline: 'A fictional garden' } as Reveal, true);
    assert.equal(await dailyNotice(), null);
    await db.setRevealBeat('run', null);
    await db.setSetting('access', { privateMode: true });
    assert.equal(await dailyNotice(), null);
    assert.equal(await answerDailyNotice(true), false);
    await db.setSetting('access', { privateMode: false });
    process.env.UULI_SCAN_HOME = '/fiction/sample';
    assert.equal(await dailyNotice(), null);
    assert.equal(await answerDailyNotice(true), false);
    process.env.UULI_SCAN_HOME = '';
    assert.equal(await dailyNotice(), 'preview');
    assert.equal(await countDay(), false);
    assert.equal((await dailyStatus()).today, false);
    assert.equal(await answerDailyNotice(enabled), true);
    assert.equal(await dailyNotice(), null);
    assert.equal(await answerDailyNotice(!enabled), false);
    assert.equal((await dailyStatus()).enabled, enabled);
    assert.equal(await countDay(), enabled);
    assert.equal(await dailyNotice(), null);
  }
});

test('a verified release sends only the build and a proof, once a day', async (t) => {
  const { readRelease } = await import('#lib/server/telemetry-release.ts');
  const original = process.env;
  process.env = {
    ...original,
    VITE_UULI_DESKTOP_DEV: '',
    UULI_TELEMETRY_URL: '',
    UULI_SCAN_HOME: '',
    UULI_APP: '1'
  };
  t.after(() => {
    process.env = original;
  });
  await emptyMemory();
  const db = await memory();
  await db.setSetting('access', { privateMode: false });
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return url.endsWith('/challenge')
      ? Response.json({
          nonce: '2'.repeat(32),
          issuedAt: Date.now(),
          difficulty: 8,
          sig: 'a'.repeat(64)
        })
      : new Response(null, { status: 204 });
  });
  assert.equal((await dailyStatus()).mode, 'off');
  assert.ok(readRelease(['a'.repeat(64), 'b'.repeat(64), 'aabbccddeeff', '0.0.19'].join(' ')));
  assert.equal((await dailyStatus()).mode, 'live');
  assert.equal(await countDay(), false);
  assert.equal(await setDaily(true, false), true);
  await db.setSetting('access', { privateMode: true });
  assert.equal(await countDay(), false);
  assert.equal(calls.length, 0);
  await db.setSetting('access', { privateMode: false });
  assert.equal(await countDay(), true);
  assert.equal(await countDay(), false);
  assert.deepEqual(
    calls.map((c) => c.url),
    ['https://telemetry.uuli.com/v1/active/challenge', 'https://telemetry.uuli.com/v1/active']
  );
  assert.deepEqual(Object.keys(JSON.parse(String(calls[0].init.body))).sort(), [
    'build',
    'platform',
    'version'
  ]);
  assert.equal(calls[1].init.body, undefined);
  assert.deepEqual(Object.keys(calls[1].init.headers as object).sort(), [
    'X-Uuli-Build',
    'X-Uuli-Challenge',
    'X-Uuli-Platform',
    'X-Uuli-Pow',
    'X-Uuli-Sig',
    'X-Uuli-Version'
  ]);
  for (const { init } of calls) assert.equal(init.credentials, 'omit');
  const rows = await db.egress({ limit: 10 });
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal(row.purpose, 'telemetry');
});

for (const reason of ['offline', 'captive portal']) {
  test('foreground check-in returns uncounted when ' + reason, async (t) => {
    const original = process.env;
    process.env = {
      ...original,
      UULI_APP: '1',
      VITE_UULI_DESKTOP_DEV: '',
      UULI_SCAN_HOME: '',
      UULI_TELEMETRY_URL: ''
    };
    t.after(() => {
      process.env = original;
    });
    const { readRelease } = await import('#lib/server/telemetry-release.ts');
    assert.ok(readRelease(['a'.repeat(64), 'b'.repeat(64), 'aabbccddeeff', '0.0.19'].join(' ')));
    const { POST } = await import('../src/routes/api/telemetry/+server.ts');
    const { withHistory } = await import('#lib/server/diagnostics.ts');
    const { openHistory } = await import('#lib/server/diagnostic-store.ts');
    const log = openHistory(process.env.UULI_HOME + '/reports');
    t.after(() => log.close());
    await emptyMemory();
    await (await memory()).setSetting('access', { privateMode: false });
    await setDaily(true, false);
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
      if (reason === 'offline') throw new TypeError('fetch failed');
      return new Response('<html>Sign in</html>');
    });
    const response = await withHistory(log, () =>
      POST({
        request: new Request('http://localhost/api/telemetry', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ foreground: true })
        })
      })
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { counted: false });
    assert.equal(await countDay(), false);
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(
      log.read(0).some((row) => row.event === 'request.failed'),
      false
    );
  });
}
