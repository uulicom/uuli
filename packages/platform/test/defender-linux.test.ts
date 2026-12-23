import assert from 'node:assert/strict';
import test from 'node:test';
import { linuxDefender, protectionState } from '../src/actions/defender-linux.ts';

test('a sandbox never reads the host configuration', async () => {
  assert.equal(await linuxDefender(), null);
});
test('only recognized service state, startup and module flags count', () => {
  assert.deepEqual(
    protectionState('GNOME', {
      enforce: 'Enforcing',
      firewalld: 'ActiveState=active\nLoadState=loaded',
      idle: 'uint32 0'
    }),
    { gnome: true, selinux: 'Enforcing', firewalld: 'active', lock: 'no-idle' }
  );
  assert.deepEqual(
    protectionState('ubuntu:GNOME', {
      apparmor: 'Y',
      ufw: '# startup\nENABLED=no',
      firewalld: 'ActiveState=inactive\nLoadState=not-found',
      lock: 'true',
      blocked: 'false',
      idle: 'uint32 300',
      delay: 'uint32 10'
    }),
    { gnome: true, appArmor: true, ufwStartup: false, lock: { idle: 300, delay: 10 } }
  );
  assert.deepEqual(
    protectionState('KDE', {
      enforce: 'Unknown',
      apparmor: 'Yes',
      firewalld: 'ActiveState=active',
      ufw: 'ENABLED=no\nENABLED=yes',
      idle: 'uint32 0'
    }),
    { gnome: false }
  );
});
test('lockdown takes priority and an unsupported or incomplete reading stays unknown', () => {
  const values = { lock: 'true', blocked: 'true', idle: 'uint32 10', delay: 'uint32 0' };
  assert.equal(protectionState('GNOME', values).lock, 'disabled');
  assert.equal(
    protectionState('GNOME', { ...values, blocked: 'false', delay: 'none' }).lock,
    undefined
  );
  assert.equal(
    protectionState('GNOME', { ...values, blocked: 'false', idle: 'uint32 5000000000' }).lock,
    undefined
  );
  assert.equal(protectionState('GNOME', {}).lock, undefined);
  assert.equal(protectionState('GNOME', { lock: 'false' }).lock, 'disabled');
  assert.equal(protectionState('GNOME', { ufw: 'ENABLED=yes' }).ufwStartup, true);
});
