import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  offeredPermissions,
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
  assert.equal(permissionIds.length, 18);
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
