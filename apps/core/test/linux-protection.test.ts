import assert from 'node:assert/strict';
import test from 'node:test';
import { linuxFindings } from '../src/lib/server/linux-protection.ts';

test('Linux Defender describes individual settings and never offers Mac actions or verifies network rules', () => {
  const items = linuxFindings({
    gnome: true,
    selinux: 'Enforcing',
    lock: 'no-idle',
    firewalld: 'active'
  });
  assert.deepEqual(
    items.map((r) => [r.id, r.level]),
    [
      ['screen-lock', 'warn'],
      ['selinux', 'good'],
      ['firewalld', 'info']
    ]
  );
  assert.ok(items.every((r) => !r.firewall && !r.pane));
  const boot = linuxFindings({
    gnome: true,
    appArmor: true,
    ufwStartup: false,
    lock: { idle: 300, delay: 0 }
  });
  assert.deepEqual(
    boot.map((r) => [r.id, r.level]),
    [
      ['screen-lock', 'good'],
      ['apparmor', 'info'],
      ['ufw-startup', 'info']
    ]
  );
  assert.match(boot[2].detail, /boot/);
  const unknown = linuxFindings({ gnome: false });
  assert.equal(unknown.length, 3);
  assert.ok(unknown.every((r) => r.level === 'info' && r.why && !r.pane && !r.firewall));
});

test('a Linux Defender refresh stays read-only and rejects requests to open settings or modify the firewall', async (t) => {
  if (process.platform !== 'linux') return t.skip('Linux only');
  const route = await import('../src/routes/api/defender/+server.ts');
  for (const body of [
    { pane: 'x-apple.systempreferences:example' },
    { action: 'enable-firewall' }
  ]) {
    const url = new URL('http://localhost/api/defender');
    const request = new Request(url, { method: 'POST', body: JSON.stringify(body) });
    const response = await route.POST({ url, request } as Parameters<typeof route.POST>[0]);
    assert.equal(response.status, 403);
  }
});
