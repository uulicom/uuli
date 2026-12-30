import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import type { TerminalAction } from '@uuli/remote-protocol';
import { z } from 'zod';
import {
  desktopActions,
  terminalActions,
  terminalShares
} from '#lib/server/remote/workbench-terminal.ts';

const chatId = randomUUID();
const pty = 'a'.repeat(64);
const peer = {
  key: 'direct:' + randomUUID(),
  identity: 'test-device',
  label: 'Garden',
  connected: true
};
const devices = () => [peer];
const read = { type: 'terminal.read', chatId } as const;
const share = {
  action: 'share',
  session: '',
  phone: peer.key,
  pty,
  title: 'Shell',
  cols: 90,
  rows: 16,
  alive: true
} as const;
const active = () => true;

async function setup() {
  let current = 'checkout',
    time = 0;
  const host = terminalShares(
    async () => current,
    () => time
  );
  const desktop = (a: z.infer<typeof desktopActions>) =>
    host.desktop(chatId, desktopActions.parse(a), devices);
  const phone = async (a: TerminalAction) =>
    (await host.phone(a, peer.key, active, peer.identity)).terminal!;
  const { link: id } = await desktop(share);
  assert.ok(id);
  const link = id;
  const poll = (version = 0) => desktop({ action: 'poll', link, version });
  const tab = (await phone(read)).tabs[0]!.id;
  async function attach(since = 0, bytes = Buffer.from('sample'), exitCode: number | null = null) {
    const result = phone({ ...read, tab, since });
    const { task } = await poll();
    assert.ok(task && 'since' in task);
    assert.equal(task.since, since);
    const frame = {
      next: since + bytes.length,
      data: bytes.toString('base64'),
      exitCode,
      reset: false
    };
    await desktop({ action: 'finish', link, id: task.id, frame });
    return result;
  }
  async function approve(allow = true) {
    const request = await phone({ type: 'terminal.control', chatId, tab });
    assert.equal(request.pending, true);
    assert.equal(request.grant, undefined);
    const { pending } = await poll();
    assert.ok(pending);
    const answer = { action: 'decide', link, request: pending, allow } as const;
    await desktop(answer);
    await assert.rejects(desktop(answer));
    return attach();
  }
  return {
    host,
    desktop,
    phone,
    link,
    poll,
    tab,
    attach,
    approve,
    change: () => (current = 'other'),
    advance: (n: number) => (time += n)
  };
}

test('viewing requires an existing tab, desktop consent, connected phone and matching transport', async () => {
  const host = terminalShares(async () => 'checkout');
  assert.deepEqual(await host.phone(read, peer.key, active, peer.identity), {
    terminal: { tabs: [], canStart: true }
  });
  await assert.rejects(host.desktop(chatId, share, () => [{ ...peer, connected: false }]));
  await assert.rejects(host.desktop(chatId, share, () => []));
  const { phones } = await host.desktop(chatId, { action: 'devices', session: '' }, devices);
  assert.deepEqual(phones, [{ key: peer.key, label: peer.label }]);
  const { link } = await host.desktop(chatId, share, devices);
  assert.ok(link);
  const listing = (await host.phone(read, peer.key, active, peer.identity)).terminal!;
  assert.equal(listing.tabs.length, 1);
  assert.equal(listing.grant, undefined);
  const wire = JSON.stringify(listing);
  for (const secret of [link, pty, peer.key, peer.identity, 'checkout'])
    assert.ok(!wire.includes(secret));
  for (const [device, identity] of [
    [peer.key, 'other'],
    [peer.key.replace('direct:', 'relay:'), peer.identity]
  ] as const) {
    assert.deepEqual((await host.phone(read, device, active, identity)).terminal?.tabs, []);
    await assert.rejects(
      host.phone({ ...read, tab: listing.tabs[0]!.id }, device, active, identity)
    );
  }
  await assert.rejects(
    host.phone(
      { ...read, chatId: randomUUID(), tab: listing.tabs[0]!.id },
      peer.key,
      active,
      peer.identity
    )
  );
  await assert.rejects(host.phone(read, peer.key, () => false, peer.identity));
  await assert.rejects(host.desktop(chatId, share, devices));
  host.disconnect(peer.key, true);
  assert.deepEqual((await host.phone(read, peer.key, active, peer.identity)).terminal?.tabs, []);
});
test('reads preserve byte offsets, cap frames and deliver the last exit code', async () => {
  const { attach, phone, tab } = await setup();
  const large = Buffer.alloc(128 * 1024, 0x41);
  const first = await attach(10, large);
  assert.equal(first.next, 10 + 24 * 1024);
  assert.equal(Buffer.from(first.data!, 'base64').length, 24 * 1024);
  assert.equal(first.exitCode, undefined);
  const tail = await attach(first.next, Buffer.from('🌷'), 0);
  assert.equal(tail.next, first.next! + 4);
  assert.equal(tail.exitCode, 0);
  assert.equal(tail.tabs[0]!.alive, false);
  await assert.rejects(phone({ type: 'terminal.control', chatId, tab }));
});
test('desktop refusal or stale approvals never authorize input', async () => {
  const { phone, tab, approve, poll, desktop, link, host } = await setup();
  const denied = await approve(false);
  assert.equal(denied.denied, true);
  assert.equal(denied.grant, undefined);
  await phone({ type: 'terminal.control', chatId, tab });
  const { pending } = await poll();
  host.disconnect(peer.key);
  await assert.rejects(desktop({ action: 'decide', link, request: pending!, allow: true }));
  await assert.rejects(
    phone({ type: 'terminal.write', chatId, tab, grant: randomUUID(), seq: 1, data: 'example' })
  );
});
test('typing requires a live user grant for this tab and consumes its sequence exactly once', async () => {
  const { phone, tab, approve, poll, desktop, link, attach } = await setup();
  const { grant, seq } = await approve();
  assert.ok(grant);
  assert.equal(seq, 1);
  await assert.rejects(phone({ ...read, tab, size: { cols: 60, rows: 35 } }));
  await assert.rejects(phone({ type: 'terminal.end', chatId, tab, grant, seq }));
  const a = { type: 'terminal.write', chatId, tab, grant, seq, data: 'sample\r' } as const;
  await assert.rejects(phone({ ...a, grant: randomUUID() }));
  await assert.rejects(phone({ ...a, seq: 2 }));
  await assert.rejects(phone({ ...a, tab: randomUUID() }));
  const result = phone(a);
  const { task, controlling } = await poll();
  assert.equal(controlling, true);
  assert.ok(task && !('data' in task));
  const claim = { action: 'claim', link, id: task.id } as const;
  assert.equal((await desktop(claim)).data, a.data);
  await assert.rejects(desktop(claim));
  await assert.rejects(phone(a));
  await desktop({ action: 'finish', link, id: task.id });
  assert.equal((await result).seq, 2);
  await assert.rejects(phone(a));
  await phone({ type: 'terminal.release', chatId, tab });
  await assert.rejects(phone({ ...a, seq: 2 }));
  assert.equal((await attach()).grant, undefined);
});
test('a disconnect, tab switch, idle limit or changed checkout cancels control', async () => {
  for (const event of ['disconnect', 'tab', 'idle', 'changed', 'closed', 'forgotten']) {
    const { phone, tab, approve, host, advance, change } = await setup();
    const { grant } = await approve();
    assert.ok(grant);
    if (event === 'disconnect') host.disconnect(peer.key);
    if (event === 'tab') await phone(read);
    if (event === 'idle') advance(20_001);
    if (event === 'changed') change();
    if (event === 'closed') host.disconnect();
    if (event === 'forgotten') host.disconnect(peer.key, true);
    await assert.rejects(
      phone({ type: 'terminal.write', chatId, tab, grant, seq: 1, data: 'sample' })
    );
    const { tabs } = await phone(read);
    assert.equal(tabs.length, ['closed', 'forgotten', 'changed'].includes(event) ? 0 : 1);
  }
});
test('closing the desktop share cancels queued input and never resends it', async () => {
  const { phone, tab, approve, host, poll, desktop, link } = await setup();
  const { grant } = await approve();
  assert.ok(grant);
  const write = phone({ type: 'terminal.write', chatId, tab, grant, seq: 1, data: 'sample' });
  const error = assert.rejects(write);
  await new Promise<void>((resolve) => setImmediate(resolve));
  host.disconnect(peer.key);
  await error;
  assert.equal((await poll()).task, undefined);
  await desktop({ action: 'stop', link });
  await assert.rejects(poll());
});
test('requests reject launch paths, opaque shell grants, oversized writes and cursor smuggling', () => {
  const schema = z.discriminatedUnion('type', terminalActions);
  const write = {
    type: 'terminal.write',
    chatId,
    tab: randomUUID(),
    grant: randomUUID(),
    seq: 1,
    data: 'sample'
  };
  assert.equal(schema.safeParse(write).success, true);
  for (const action of [
    { ...read, path: '/example' },
    { ...read, since: -1 },
    { ...write, data: 'x'.repeat(4097) },
    { ...write, seq: 0 },
    { ...write, pty },
    { type: 'terminal.create', chatId }
  ]) {
    assert.equal(schema.safeParse(action).success, false);
  }
});

test('an expired write claim fails once and the next poll keeps serving the tab', async () => {
  const { phone, approve, tab, link, desktop, poll, advance, attach } = await setup();
  const { grant, seq } = await approve();
  assert.ok(grant && seq);
  const rejection = assert.rejects(
    phone({ type: 'terminal.write', chatId, tab, grant, seq, data: 'sample' })
  );
  const { task } = await poll();
  assert.ok(task);
  const claim = await desktop({ action: 'claim', link, id: task.id });
  assert.equal(claim.until, 1000);
  advance(1001);
  const next = await poll();
  assert.equal(next.task, undefined);
  assert.equal(next.controlling, false);
  await rejection;
  assert.equal((await attach()).grant, undefined);
});
