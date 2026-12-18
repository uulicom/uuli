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
test('stop, expiry and concurrent clicks cannot grant a continuation', async () => {
  const stop = new AbortController();
  const first = waitForWork('chat', 'commands', 'one', stop.signal, () => {});
  assert.equal(await waitForWork('chat', 'commands', 'one', stop.signal, () => {}), null);
  stop.abort();
  assert.equal(await first, null);
  assert.equal(
    await waitForWork('chat', 'start', 'repo', new AbortController().signal, () => {}, 1),
    null
  );
  assert.equal(workRequest('chat', 'start', 'repo'), undefined);
});
