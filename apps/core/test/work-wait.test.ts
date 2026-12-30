import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('work-wait');
const { waitForWork, finishWorkRequest, workRequest, cancelWorkRequests } =
  await import('#lib/server/live/work-wait.ts');
const { clearOffers } = await import('#lib/server/live/session.ts');
const { watchDecisions } = await import('#lib/server/decision-time.ts');
const { setDetached } = await import('#lib/server/runtime.ts');

test('clearing offers releases the decision and resumes its execution budget once', async (t) => {
  let resumed = 0;
  t.after(
    watchDecisions('offer', () => () => {
      resumed++;
    })
  );
  const controller = new AbortController();
  t.after(() => controller.abort());
  const pending = waitForWork('offer', 'start', 'repo', controller.signal, () => {});
  assert.ok(workRequest('offer', 'start', 'repo'));
  clearOffers('offer');
  assert.equal(workRequest('offer', 'start', 'repo'), undefined);
  clearOffers('offer');
  controller.abort();
  assert.equal(await pending, null);
  assert.equal(resumed, 1);
});

test('only an abandoned request with no Dev window expires, even across repeated polls', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  t.after(() => {
    controller.abort();
    setDetached(false);
  });
  const pending = waitForWork('idle', 'start', 'repo', controller.signal, () => {});
  setDetached(true);
  t.mock.timers.tick(10_000);
  setDetached(false);
  t.mock.timers.tick(60 * 60_000);
  assert.ok(workRequest('idle', 'start', 'repo'));
  setDetached(true);
  for (let i = 0; i < 60; i++) {
    t.mock.timers.tick(10_000);
    setDetached(true);
  }
  assert.equal(workRequest('idle', 'start', 'repo'), undefined);
  assert.equal(await pending, null);
});

test('replacing Dev cancels every foreground wait without approving a future request', async () => {
  const { signal } = new AbortController();
  const start = waitForWork('one', 'start', 'repo', signal, () => {});
  const commands = waitForWork('two', 'commands', 'session', signal, () => {});
  const stale = workRequest('one', 'start', 'repo');
  cancelWorkRequests();
  assert.deepEqual(await Promise.all([start, commands]), [null, null]);
  const next = waitForWork('one', 'start', 'repo', signal, () => {});
  finishWorkRequest('one', stale, 'session');
  assert.ok(workRequest('one', 'start', 'repo'));
  clearOffers('one');
  assert.equal(await next, null);
});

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
