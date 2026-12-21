import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { clockLabel, countdown, initialDefaults, nextTime, workPolicy } from '#lib/shell/awake.ts';

useThrowawayHome('keep-awake');
const { GET, POST } = await import('../src/routes/api/keep-awake-defaults/+server.ts');

async function post(value: unknown) {
  const request = new Request('http://127.0.0.1/api/keep-awake-defaults', {
    method: 'POST',
    body: JSON.stringify(value)
  });
  return POST({ request } as Parameters<typeof POST>[0]);
}

test('only validated defaults persist, never a running session', async () => {
  assert.deepEqual(await (await GET()).json(), initialDefaults);
  for (const change of [
    { minBatteryPercent: 4 },
    { minBatteryPercent: 96 },
    { minBatteryPercent: 10.5 },
    { extendAmount: 0 },
    { extendAmount: 721 },
    { extendAmount: 1.5 },
    { extendUnit: 'seconds' },
    { autoWhileWorking: 'yes' },
    { allowDisplaySleep: null },
    { active: true },
    { endsAtMs: 100 }
  ]) {
    await assert.rejects(post({ ...initialDefaults, ...change }), { status: 400 });
  }
  for (const minBatteryPercent of [5, 95, null]) {
    const saved = {
      ...initialDefaults,
      autoWhileWorking: true,
      allowDisplaySleep: true,
      minBatteryPercent,
      extendUnit: 'h',
      extendAmount: 720
    };
    assert.deepEqual(await (await post(saved)).json(), saved);
    assert.deepEqual(await (await GET()).json(), saved);
  }
});

test('countdown rounds up without going negative and clock rolls over in local time', () => {
  assert.equal(countdown((10 * 3600 + 18 * 60) * 1000, true), '10h 18m');
  assert.equal(countdown(251001), '4m 12s');
  assert.equal(countdown(-10), '0s');
  const now = new Date(2026, 11, 31, 17, 30, 1).getTime();
  assert.equal(nextTime('17:31', now), new Date(2026, 11, 31, 17, 31).getTime());
  const tomorrow = new Date(2027, 0, 1, 7).getTime();
  assert.equal(nextTime('07:00', now), tomorrow);
  assert.match(clockLabel(tomorrow, now), /^Tomorrow · /);
  assert.equal(nextTime('17:30', now), new Date(2027, 0, 1, 17, 30).getTime());
  assert.equal(nextTime('24:00', now), null);
  assert.equal(nextTime('', now), null);
});

test('manual and automatic work sessions wait for 30 uninterrupted idle seconds', () => {
  for (const auto of [true, false]) {
    const decide = workPolicy();
    assert.equal(decide(0, true, auto, null), auto ? 'start' : null);
    assert.equal(decide(1000, false, auto, 'while-working'), 31000);
    assert.equal(decide(30999, true, auto, 'while-working'), null);
    assert.equal(decide(31000, false, auto, 'while-working'), 61000);
    assert.equal(decide(60999, false, auto, 'while-working'), 61000);
    assert.equal(decide(61000, false, auto, 'while-working'), 'stop');
  }
});

test('automatic behavior preserves manual sessions and manual stops', () => {
  const decide = workPolicy();
  for (const mode of ['timed', 'until', 'indefinite'] as const) {
    assert.equal(decide(0, true, true, mode), null);
    assert.equal(decide(31000, false, true, mode), null);
  }
  assert.equal(decide(32000, true, true, null), 'start');
  assert.equal(decide(33000, true, true, 'while-working'), null);
  assert.equal(decide(34000, true, true, null), null);
  assert.equal(decide(35000, false, true, null), null);
  assert.equal(decide(36000, true, true, null), 'start');
});
