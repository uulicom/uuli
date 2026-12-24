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
