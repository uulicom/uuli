import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitForWork, finishWorkRequest, workRequest } from '../src/lib/server/live/work-wait.ts';
test('only the pending checkout can release a continuation once', async () => {
  const changed: (string | undefined)[] = [];
  const signal = new AbortController().signal;
  const first = waitForWork('chat', 'start', 'repo', signal, (k) => changed.push(k));
  const id = workRequest('chat', 'start', 'repo');
  assert.ok(id);
  assert.equal(workRequest('chat', 'start', 'other'), undefined);
  assert.equal(workRequest('chat', 'commands', 'repo'), undefined);
  finishWorkRequest('other', id, 'wrong');
  finishWorkRequest('chat', 'stale', 'wrong');
  assert.deepEqual(changed, ['start']);
  finishWorkRequest('chat', id, 'one');
  assert.equal(await first, 'one');
  assert.deepEqual(changed, ['start', undefined]);
  const second = waitForWork('chat', 'commands', 'one', signal, () => {});
  finishWorkRequest('chat', id, 'wrong');
  finishWorkRequest('chat', workRequest('chat', 'commands', 'one'), null);
  assert.equal(await second, null);
});
test('stop and concurrent clicks cannot grant a continuation', async () => {
  const stop = new AbortController();
  const first = waitForWork('chat', 'commands', 'one', stop.signal, () => {});
  assert.equal(await waitForWork('chat', 'commands', 'one', stop.signal, () => {}), null);
  stop.abort();
  assert.equal(await first, null);
  assert.equal(workRequest('chat', 'commands', 'one'), undefined);
});

test('a work session can be answered after days away', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = waitForWork('chat', 'start', 'repo', new AbortController().signal, () => {});
  const id = workRequest('chat', 'start', 'repo');
  assert.ok(id);
  t.mock.timers.tick(7 * 24 * 60 * 60_000);
  assert.equal(workRequest('chat', 'start', 'repo'), id);
  finishWorkRequest('chat', id, 'session');
  assert.equal(await pending, 'session');
  assert.equal(workRequest('chat', 'start', 'repo'), undefined);
});
