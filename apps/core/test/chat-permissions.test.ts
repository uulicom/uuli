import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  offeredPermissions,
  permissionGrants,
  permissionChoices,
  permissionIds,
  missingPermissions,
  permissionRequests,
  permissionsIn
} from '../src/lib/chats/permissions.ts';
import { savePermission } from '../src/lib/chats/permission-switches.ts';

test('the previous Settings directions offer the matching permission, not a general discussion', () => {
  const answer =
    'Go to **Settings > Actions & permissions** and turn on **Let Uuli change files when you ask**.';
  assert.deepEqual(permissionsIn(answer, undefined), ['liveWrites']);
  assert.deepEqual(
    permissionsIn('Settings has “Let Uuli change files when you ask”.', undefined),
    []
  );
  assert.deepEqual(permissionsIn(answer, []), []);
  assert.deepEqual(permissionsIn('A different wording', ['liveWrites']), ['liveWrites']);
});

test('older automatic notes directions offer the inline switch only while learning is off', async () => {
  const text = 'To remember this, turn automatic notes on in Settings, What Uuli learns.';
  assert.deepEqual(permissionsIn(text, undefined), ['learnChats']);
  assert.deepEqual(permissionsIn('Automatic notes are in Settings.', undefined), []);
  assert.deepEqual(permissionsIn(text, []), []);
  assert.deepEqual(permissionsIn('Turn on **Learn from my chats** in Settings.', undefined), [
    'learnChats'
  ]);
  assert.deepEqual(offeredPermissions(['learnChats'], { learnChats: true }, []), []);
  assert.deepEqual(offeredPermissions(['learnChats'], { learnChats: false }, ['learnChats']), []);
  assert.deepEqual(offeredPermissions(['learnChats'], { learnChats: false }, []), ['learnChats']);
  const sent: unknown[] = [];
  await savePermission('learnChats', true, async (...args) => {
    sent.push(args);
  });
  assert.deepEqual(sent, [
    ['/api/learned', 'POST', { action: 'switch', on: true, removeAll: false }]
  ]);
});

test('an answer cannot supply routes, payloads, unsupported switches or duplicate controls', () => {
  assert.deepEqual(
    permissionRequests([
      null,
      '__proto__',
      'constructor',
      '/api/run',
      { id: 'liveReads' },
      'liveReads',
      'liveReads',
      'autoEditFiles'
    ]),
    ['liveReads']
  );
  assert.deepEqual(permissionRequests('liveWrites'), []);
});

test('only missing switches appear in prerequisite order, with no implied permission', () => {
  const off = { liveReads: false, liveWrites: false, liveInstalls: false };
  assert.deepEqual(missingPermissions(['liveInstalls', 'liveWrites'], off), [
    'liveReads',
    'liveWrites',
    'liveInstalls'
  ]);
  assert.deepEqual(missingPermissions(['liveWrites'], { ...off, liveReads: true }), ['liveWrites']);
  assert.deepEqual(missingPermissions(['liveWrites'], { ...off, liveWrites: true }), ['liveReads']);
  assert.deepEqual(
    missingPermissions(['liveCalendar'], { liveReads: true, calendar: false, liveCalendar: false }),
    ['calendar', 'liveCalendar']
  );
  assert.deepEqual(missingPermissions(['liveCalendar'], {}), []);
  assert.deepEqual(
    missingPermissions(['mailAttachments'], { mail: false, mailAttachments: false }),
    ['mail', 'mailAttachments']
  );
});

test('an explicit change to one permission posts only that Settings operation', async (t) => {
  const calls: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push([url, init.method, JSON.parse(String(init.body))]);
    return Response.json({ ok: true });
  });
  await savePermission('liveWrites', true);
  assert.deepEqual(calls, [['/api/live-writes', 'POST', { on: true }]]);
});

test('each setting has a single action and a receipt, with prerequisites asked separately', () => {
  assert.equal(permissionIds.length, 20);
  for (const id of permissionIds) {
    const [label, receipt] = permissionChoices[id];
    assert.ok(label && label !== 'Done');
    assert.match(receipt, /^You .+\.$/);
  }
  const off = { liveInstalls: false, liveReads: false, liveWrites: false };
  assert.deepEqual(offeredPermissions(['liveInstalls'], off, []), ['liveReads']);
  assert.deepEqual(offeredPermissions(['liveInstalls'], off, ['liveReads']), []);
  assert.deepEqual(
    offeredPermissions(['liveInstalls'], { ...off, liveReads: true }, ['liveReads']),
    ['liveWrites']
  );
  assert.deepEqual(offeredPermissions(['liveWrites'], { liveWrites: false }, []), []);
});

test('file and calendar cards disclose and require all missing prerequisites in one action', () => {
  const state = {
    liveReads: false,
    liveWrites: false,
    switchToAsk: false,
    calendar: false,
    liveCalendar: false
  };
  assert.deepEqual(offeredPermissions(['liveWrites', 'liveReads'], state, []), ['liveWrites']);
  assert.deepEqual(permissionGrants('liveWrites', state), ['liveReads', 'liveWrites']);
  assert.deepEqual(offeredPermissions(['liveCalendar', 'calendar'], state, []), ['liveCalendar']);
  assert.deepEqual(permissionGrants('liveCalendar', state), [
    'liveReads',
    'calendar',
    'liveCalendar'
  ]);
  assert.deepEqual(
    permissionGrants('liveCalendar', { ...state, liveReads: true, liveCalendar: true }),
    ['calendar']
  );
  assert.deepEqual(offeredPermissions(['switchToAsk'], state, ['liveReads']), []);
  assert.deepEqual(offeredPermissions(['switchToAsk', 'liveReads'], state, ['switchToAsk']), []);
  assert.deepEqual(offeredPermissions(['switchToAsk'], { switchToAsk: false }, []), []);
  assert.deepEqual(offeredPermissions(['liveWrites', 'liveReads', 'switchToAsk'], state, []), [
    'switchToAsk'
  ]);
  assert.deepEqual(permissionGrants('switchToAsk', state), [
    'liveReads',
    'liveWrites',
    'switchToAsk'
  ]);
});
