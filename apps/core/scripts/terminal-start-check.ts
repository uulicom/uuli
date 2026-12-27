// Only synthetic desktop responses and a fake native client. No system shell.
import type { Page } from 'playwright-core';
import { strict as assert } from 'node:assert';

export async function checkStarts(page: Page) {
  const phone = { id: 'phone-one', label: 'Garden phone · Relay · 123456' };
  const logs: string[] = [];
  let version = 1;
  let requests = [phone];
  let enabled: typeof requests = [];
  let starts: { id: string; chat: string; session: string; label: string }[] = [];
  function start(id: string) {
    starts = [{ id, chat: 'garden', session: 'garden-work', label: phone.label }];
    version++;
  }
  await page.route('**/api/terminal-start*', async (route) => {
    const request = route.request();
    assert.equal(request.headers()['x-uuli-devices'], '1');
    if (request.method() === 'GET') {
      if (new URL(request.url()).searchParams.get('version') === String(version))
        await new Promise((r) => setTimeout(r, 80));
      logs.push('report');
      return route.fulfill({ json: { requests, enabled, starts, version } });
    }
    const { action, id, allow, pty } = request.postDataJSON();
    logs.push(action + ':' + id);
    switch (action) {
      case 'decide':
        assert.equal(id, phone.id);
        requests = [];
        if (allow) {
          enabled = [phone];
          start('first');
        }
        version++;
        break;
      case 'claim':
        assert.equal(starts[0]?.id, id);
        starts = [];
        version++;
        return route.fulfill({
          json: {
            chat: 'garden',
            session: 'garden-work',
            until: Date.now() + (id === 'stale' ? -1000 : 10_000)
          }
        });
      case 'grant':
        return route.fulfill({
          json: { payload: id, signature: 'fixture', expires: Date.now() + 60_000 }
        });
      case 'attach':
        assert.equal(pty, 'phone-' + id);
        if (id === 'changed') return route.fulfill({ status: 409, json: {} });
        return route.fulfill({ json: { link: 'dedicated' } });
      case 'revoke':
        assert.equal(id, phone.id);
        enabled = [];
        version++;
        break;
      default:
        assert.equal(action, 'fail');
    }
    return route.fulfill({ json: {} });
  });
  let managed = 0;
  let delivered = false;
  let finished = false;
  await page.route('**/api/chats/garden/terminal-share', async (route) => {
    const { action, link, id } = route.request().postDataJSON();
    assert.equal(link, 'dedicated');
    if (action === 'poll') {
      if (managed === 1) {
        managed++;
        return route.fulfill({
          json: {
            version: 3,
            controlling: true,
            task: { id: 'fit', since: 0, size: { cols: 62, rows: 39 } }
          }
        });
      }
      if (managed === 2) {
        managed++;
        return route.fulfill({ json: { version: 4, controlling: true, task: { id: 'end' } } });
      }
      if (!delivered) {
        delivered = true;
        return route.fulfill({ json: { version: 1, controlling: true, task: { id: 'job' } } });
      }
      await new Promise((r) => setTimeout(r, 120));
      return route.fulfill({ json: { version: 2, controlling: true } });
    }
    if (action === 'claim' && id === 'end')
      return route.fulfill({ json: { end: true, until: Date.now() + 1000 } });
    if (action === 'finish' && id === 'end') logs.push('ended');
    if (action === 'claim')
      return route.fulfill({ json: { data: 'sample', until: Date.now() + 1000 } });
    if (action === 'finish') finished = true;
    if (action === 'stop') logs.push('stopped');
    return route.fulfill({ json: {} });
  });
  await page.evaluate(async () => {
    const file = '/fixture.js';
    const { mount, unmount, Manager, Permissions } = await import(file);
    const target = document.createElement('div');
    document.body.replaceChildren(target);
    const metadata = { currentWindow: { label: 'hud' } };
    const calls: string[] = [];
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata,
        invoke: async (
          name: string,
          args: {
            cols?: number;
            rows?: number;
            ptyId?: string;
            grant: { payload: string };
            data?: string;
          }
        ) => {
          const expected = 'phone-' + args.grant.payload;
          if (name === 'pty_create') {
            if (Object.keys(args).sort().join(',') !== 'cols,grant,rows') throw Error();
            calls.push('create:' + expected);
            return { ptyId: expected, title: 'Shell', alive: true, cols: 80, rows: 20 };
          }
          if (args.ptyId !== expected) throw Error();
          if (name === 'pty_resize' && (args.cols !== 62 || args.rows !== 39)) throw Error();
          if (name === 'pty_attach') {
            calls.push(name + ':' + expected);
            return { data: '', next: 0, reset: false, exitCode: null };
          }
          calls.push(name + ':' + expected + (args.data ? ':' + args.data : ''));
        }
      },
      calls,
      runMain: () => {
        metadata.currentWindow.label = 'main';
        mount(Manager, { target });
      },
      settings: () => mount(Permissions, { target })
    });
    const hud = mount(Manager, { target });
    await new Promise((r) => setTimeout(r, 120));
    await unmount(hud);
  });
  assert.equal(logs.length, 0);
  const calls = () => page.evaluate(() => (window as unknown as { calls: string[] }).calls);
  const eventually = async (fn: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await fn()) return;
      await page.waitForTimeout(50);
    }
    assert.fail(
      'Timed out ' + logs.filter((v) => v !== 'report').join(',') + ' ' + (await calls()).join(',')
    );
  };
  await page.evaluate(() => (window as unknown as { runMain: () => void }).runMain());
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Review').click();
  const permit = button('Allow terminal starts');
  if (process.env.TERMINAL_SCREENS)
    await page
      .getByRole('region', { name: 'Phone terminal request' })
      .screenshot({ path: process.env.TERMINAL_SCREENS + '/terminal-enroll.png' });
  await permit.dispatchEvent('click');
  assert.ok(!logs.includes('decide:' + phone.id));
  assert.deepEqual(await calls(), []);
  await permit.click();
  await eventually(async () => finished);
  assert.deepEqual(await calls(), ['create:phone-first', 'pty_write:phone-first:sample']);
  await button('Stop').click();
  await eventually(
    async () => logs.includes('stopped') && (await calls()).includes('pty_close:phone-first')
  );
  managed = 1;
  start('managed');
  await eventually(async () => logs.includes('ended'));
  await button('Stop').waitFor({ state: 'detached' });
  assert.equal(logs.filter((v) => v === 'stopped').length, 1);
  assert.deepEqual(
    (await calls()).filter((v) => v.endsWith('phone-managed')),
    [
      'create:phone-managed',
      'pty_resize:phone-managed',
      'pty_attach:phone-managed',
      'pty_close:phone-managed'
    ]
  );
  start('stale');
  await eventually(async () => logs.includes('fail:stale'));
  assert.ok(!logs.includes('grant:stale'));
  start('changed');
  await eventually(
    async () => logs.includes('fail:changed') && (await calls()).includes('pty_close:phone-changed')
  );
  await page.evaluate(() => (window as unknown as { settings: () => void }).settings());
  const revoke = button('Revoke access');
  await revoke.dispatchEvent('click');
  assert.ok(!logs.includes('revoke:' + phone.id));
  await revoke.click();
  await revoke.waitFor({ state: 'detached' });
  assert.ok(logs.includes('revoke:' + phone.id));
  console.log(
    'Main-window isolation, enrollment, single launch, command, resize, end, stop, expiry, failed attach and offline revocation passed.'
  );
}
