import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Peer } from '@uuli/remote-protocol';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('remote-awake');
const { phoneAwake, claimPower, finishPower, allowPower } =
  await import('../src/lib/server/remote/awake.ts');
const peer = { deviceId: crypto.randomUUID() } as Peer;
const off = { mode: null, startedAtMs: null, endsAtMs: null, minBatteryPercent: 10 };
const check = async () => {};
test('one shot confirmation binds the computer state and paired session', async () => {
  const desktop = phoneAwake();
  const status = desktop.request(peer, { type: 'awake.status' }, check);
  const job = await claimPower();
  assert.ok(job);
  assert.equal(await claimPower(), null);
  finishPower({ id: job.id, status: off });
  const action = {
    type: 'awake.change',
    operation: 'start',
    seconds: 3600,
    confirmed: true,
    review: (await status).awake.review
  } as const;
  await assert.rejects(desktop.request({ ...peer, deviceId: crypto.randomUUID() }, action, check));
  const change = desktop.request(peer, action, check);
  const start = await claimPower();
  assert.ok(start);
  assert.deepEqual(start.expected, off);
  assert.equal(await allowPower(start.id), true);
  assert.equal(await allowPower(crypto.randomUUID()), false);
  finishPower({
    id: start.id,
    status: { ...off, mode: 'timed', startedAtMs: 100, endsAtMs: 3600100 }
  });
  const result = await change;
  await assert.rejects(desktop.request(peer, action, check));
  desktop.forget(peer.deviceId);
  await assert.rejects(
    desktop.request(peer, { ...action, operation: 'extend', review: result.awake.review }, check)
  );
  desktop.close();
});
test('revocation before claim prevents the shell receiving a request', async () => {
  const desktop = phoneAwake();
  const result = desktop.request(peer, { type: 'awake.status' }, async () => {
    throw Error();
  });
  assert.equal(await claimPower(), null);
  await assert.rejects(result);
  desktop.close();
});
