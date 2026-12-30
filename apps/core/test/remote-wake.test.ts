import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('phone-wake');
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
let starts = 0,
  offline = true;
mock.module('#lib/server/remote/network.ts', {
  exports: {
    desktopIO: {},
    listenDirect: async () => {
      starts++;
      if (offline) throw Error('interface starting');
      return {
        direct: { url: 'https://desktop.test.ts.net:4614', pin: 'fixture' },
        close() {},
        forget() {}
      };
    }
  }
});
mock.module('#lib/server/remote/storage.ts', {
  exports: {
    keychain: () => ({ load: async () => null, save: async () => {} }),
    pushKeychain: () => ({})
  }
});
const { memory } = await import('@uuli/memory');
const mem = await memory();
const { phoneSettings, disconnectPhones } = await import('#lib/server/remote/lifetime.ts');
const { power, devices } = await import('#lib/server/remote/service.ts');
async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await wait(5);
  }
  assert.fail('Phone connection did not reach expected state');
}
test('wake retries a late Direct interface and sleep or disconnect cancels retries', async (t) => {
  t.after(disconnectPhones);
  await mem.setSetting('access', { privateMode: false });
  await mem.setSetting(phoneSettings, { profile: randomUUID(), mode: 'direct' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  power('wake');
  await until(async () => starts === 1 && (await devices()).failed);
  offline = false;
  t.mock.timers.tick(2000);
  await until(async () => starts === 2 && (await devices()).directAvailable);
  assert.equal((await devices()).failed, false);
  for (const stop of [() => power('sleep'), disconnectPhones]) {
    offline = true;
    const count = starts;
    power('wake');
    await until(async () => starts === count + 1 && (await devices()).failed);
    stop();
    t.mock.timers.tick(60000);
    await wait(15);
    assert.equal(starts, count + 1);
  }
});
