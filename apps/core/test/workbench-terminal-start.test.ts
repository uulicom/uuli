import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { z } from 'zod';
import type { TerminalAction } from '@uuli/remote-protocol';
import { terminalShares, terminalActions } from '#lib/server/remote/workbench-terminal.ts';
import { startActions, type terminalPermissions } from '#lib/server/remote/terminal-start.ts';

const phoneSchema = z.discriminatedUnion('type', terminalActions);
const chatId = randomUUID(),
  pty = 'a'.repeat(64);
const read = { type: 'terminal.read', chatId } as const;
const peer = {
  key: 'direct:' + randomUUID(),
  label: 'Garden',
  identity: 'paired phone',
  connected: true
};
const devices = () => [peer];
const signer = () => {
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = key.publicKey.export({ format: 'jwk' });
  const publicKey = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, 'base64url'),
    Buffer.from(jwk.y!, 'base64url')
  ]).toString('base64');
  return (challenge: string) => ({
    type: 'terminal.start' as const,
    chatId,
    publicKey,
    challenge,
    signature: sign(
      'sha256',
      Buffer.from('Uuli terminal start v1\n' + challenge),
      key.privateKey
    ).toString('base64')
  });
};
const signed = signer();
type Rows = Awaited<ReturnType<typeof terminalPermissions.read>>;
function setup(initial: Rows = []) {
  let time = 0,
    checkout: string | undefined = 'checkout';
  const pins = { rows: initial };
  const host = terminalShares(
    async () => checkout,
    () => time,
    {
      read: async () => pins.rows,
      write: async (rows) => {
        pins.rows = rows;
      },
      session: async () => 'session',
      grant: (payload, signature) => ({ payload, signature, expires: time + 60000 })
    }
  );
  const list = (version?: number) => host.starts.list(version, devices);
  const post = (input: z.infer<typeof startActions>) =>
    host.starts.action(startActions.parse(input), devices);
  const phone = async (input: TerminalAction, device = peer) =>
    (await host.phone(phoneSchema.parse(input), device.key, () => true, device.identity)).terminal!;
  const challenge = async (device = peer) => {
    const r = await phone({ type: 'terminal.challenge', chatId }, device);
    assert.ok(r.challenge);
    return r.challenge;
  };
  const request = async () => {
    const action = signed(await challenge());
    assert.equal((await phone(action)).launch, 'pending');
    const review = await list();
    assert.equal(review.starts.length, 0);
    assert.equal(review.requests[0]?.label, peer.label);
    return { id: review.requests[0]!.id, action };
  };
  const approve = async () => {
    const { id } = await request();
    await post({ action: 'decide', id, allow: true });
    const result = await list();
    assert.equal(result.requests.length, 0);
    assert.equal(result.starts[0]?.chat, chatId);
    return id;
  };
  const attach = async (id: string) => {
    const result = await post({
      action: 'attach',
      id,
      pty,
      title: 'Shell',
      alive: true,
      cols: 80,
      rows: 24
    });
    assert.ok('link' in result && result.link);
    const { launchTab } = await phone(read);
    assert.ok(launchTab);
    return { tab: launchTab, link: result.link };
  };
  return {
    host,
    list,
    post,
    phone,
    challenge,
    request,
    approve,
    attach,
    pins,
    change: (value?: string) => {
      checkout = value;
    },
    advance: (ms: number) => {
      time += ms;
    }
  };
}

test('a fresh user signature and desktop approval create one isolated tab, with five minutes of control', async () => {
  const { host, list, post, phone, approve, attach, pins } = setup();
  const idle = await list();
  const wake = list(idle.version);
  const id = await approve();
  assert.ok((await wake).version > idle.version);
  assert.equal(pins.rows.length, 1);
  assert.equal(JSON.stringify(pins).includes(peer.identity), false);
  assert.equal((await phone(read)).launch, 'starting');
  await assert.rejects(post({ action: 'grant', id }));
  assert.deepEqual(await post({ action: 'claim', id }), {
    chat: chatId,
    session: 'session',
    until: 10000
  });
  await assert.rejects(post({ action: 'claim', id }));
  await assert.rejects(host.starts.action({ action: 'grant', id }, () => []));
  assert.deepEqual(await post({ action: 'grant', id }), {
    payload: 'checkout',
    signature: id,
    expires: 60000
  });
  const { link, tab } = await attach(id);
  await assert.rejects(attach(id));
  const status = await phone(read);
  assert.equal(status.launch, 'ready');
  assert.equal(status.launchTab, tab);
  assert.equal(status.grant, undefined);
  assert.ok(!JSON.stringify(status).includes(id));
  const pending = phone({ ...read, tab, since: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  const { task } = await host.desktop(chatId, { action: 'poll', link, version: 0 }, devices);
  assert.ok(task && 'since' in task);
  await host.desktop(
    chatId,
    {
      action: 'finish',
      link,
      id: task.id,
      frame: { data: '', next: 0, reset: false, exitCode: null }
    },
    devices
  );
  const result = await pending;
  assert.ok(result.grant);
  assert.equal(result.seq, 1);
  assert.equal(result.expires, 300000);
  assert.equal(result.launchTab, tab);
  await phone({ type: 'terminal.release', chatId, tab });
  await assert.rejects(phone({ type: 'terminal.control', chatId, tab }));
  await post({ action: 'revoke', id: pins.rows[0]!.id });
  assert.deepEqual((await phone(read)).tabs, []);
  assert.equal(pins.rows.length, 0);
  await assert.rejects(post({ action: 'grant', id }));
});

test('only a dedicated phone tab fits the pane and ends after native confirmation', async () => {
  const { host, post, phone, approve, attach, pins } = setup();
  const id = await approve();
  await post({ action: 'claim', id });
  const { tab, link } = await attach(id);
  const size = { cols: 61, rows: 39 };
  const poll = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    const { task } = await host.desktop(chatId, { action: 'poll', link, version: 0 }, devices);
    assert.ok(task);
    return task;
  };
  await assert.rejects(phone({ ...read, size }));
  await assert.rejects(phone({ ...read, tab, size: { ...size, cols: 999 } }));
  for (const resize of [true, false]) {
    const pending = phone({ ...read, tab, since: 0, size });
    const task = await poll();
    assert.ok('since' in task);
    assert.deepEqual(task.size, resize ? size : undefined);
    await host.desktop(
      chatId,
      {
        action: 'finish',
        link,
        id: task.id,
        frame: { data: '', next: 0, reset: false, exitCode: null }
      },
      devices
    );
    const result = await pending;
    assert.equal(result.managed, true);
    assert.deepEqual(result.tabs[0], { id: tab, title: 'Shell', alive: true, ...size });
    if (resize) continue;
    const end = {
      type: 'terminal.end',
      chatId,
      tab,
      grant: result.grant!,
      seq: result.seq!
    } as const;
    await assert.rejects(phone({ ...end, grant: randomUUID() }));
    await assert.rejects(phone({ ...end, seq: 2 }));
    await assert.rejects(phone(end, { ...peer, identity: 'different phone' }));
    const ending = phone(end);
    const close = await poll();
    const finish = { action: 'finish', link, id: close.id } as const;
    await assert.rejects(host.desktop(chatId, finish, devices));
    const claim = { action: 'claim', link, id: close.id } as const;
    assert.deepEqual(await host.desktop(chatId, claim, devices), { end: true, until: 1000 });
    await assert.rejects(host.desktop(chatId, claim, devices));
    await host.desktop(chatId, finish, devices);
    assert.deepEqual(await ending, { tab, ended: true, tabs: [] });
    await assert.rejects(phone(end));
    assert.equal(pins.rows.length, 1);
    assert.deepEqual((await phone(read)).tabs, []);
  }
});

test('stored opt-in matches a single transport, paired identity and authorized signing key', async () => {
  const one = setup();
  await one.approve();
  const { host, list, phone, challenge, post, attach } = setup(one.pins.rows);
  assert.equal((await phone(signer()(await challenge()))).launch, 'denied');
  const other = { ...peer, identity: 'different' };
  assert.equal((await phone(signed(await challenge(other)), other)).launch, 'denied');
  const relay = { ...peer, key: peer.key.replace('direct:', 'relay:') };
  assert.equal((await phone(signed(await challenge(relay)), relay)).launch, 'pending');
  const start = signed(await challenge());
  assert.equal((await phone(start)).launch, 'starting');
  await assert.rejects(phone(start));
  const id = (await list()).starts[0]!.id;
  await post({ action: 'claim', id });
  const { tab } = await attach(id);
  host.disconnect(peer.key);
  const reauth = signed(await challenge());
  const result = await phone(reauth);
  assert.equal(result.launchTab, tab);
  assert.equal(result.launch, 'ready');
  assert.equal((await list()).starts.length, 0);
  await phone({ type: 'terminal.cancel', chatId, challenge: reauth.challenge });
  await assert.rejects(phone({ type: 'terminal.control', chatId, tab }));
  await host.starts.forget(peer.key);
  assert.equal((await list()).enabled.length, 0);
  assert.equal((await phone(read)).tabs.length, 0);
  assert.equal((await phone(signed(await challenge()))).launch, 'pending');
});

test('invalid, stale and replayed signatures cannot request a shell', async () => {
  for (const reason of [
    'bad signature',
    'expired',
    'changed',
    'disconnect',
    'wrong chat',
    'wrong peer',
    'reused'
  ]) {
    const { phone, challenge, advance, host, change, list } = setup();
    const start = signed(await challenge());
    if (reason === 'expired') advance(60001);
    if (reason === 'changed') change('new checkout');
    if (reason === 'disconnect') host.disconnect(peer.key);
    if (reason === 'reused') await challenge();
    if (reason === 'wrong chat') start.chatId = randomUUID();
    if (reason === 'bad signature') start.signature = signer()(start.challenge).signature;
    await assert.rejects(
      phone(start, reason === 'wrong peer' ? { ...peer, identity: 'other' } : peer)
    );
    assert.equal((await list()).requests.length, 0);
  }
});

test('unavailable scope, declined, cancelled and stale permission prompts leave no authority', async () => {
  const blocked = setup();
  blocked.change();
  await assert.rejects(blocked.challenge());
  for (const reason of ['cancel', 'decline', 'disconnect', 'expired', 'changed']) {
    const { phone, request, advance, host, change, list, post } = setup();
    const { id, action } = await request();
    if (reason === 'expired') advance(60001);
    if (reason === 'changed') change();
    if (reason === 'disconnect') host.disconnect(peer.key);
    if (reason === 'cancel')
      await phone({ type: 'terminal.cancel', chatId, challenge: action.challenge });
    if (reason === 'decline') {
      await post({ action: 'decide', id, allow: false });
      assert.equal((await phone(read)).launch, 'denied');
    }
    await assert.rejects(post({ action: 'decide', id, allow: true }));
    assert.equal((await list()).enabled.length, 0);
    assert.equal((await list()).starts.length, 0);
  }
});

test('pending native launch is bound to its original session through attachment', async () => {
  for (const reason of ['expired', 'disconnect', 'changed', 'failed', 'revoked']) {
    const { host, approve, post, attach, advance, change, pins } = setup();
    const id = await approve();
    await post({ action: 'claim', id });
    if (reason === 'expired') advance(10001);
    if (reason === 'changed') change('other checkout');
    if (reason === 'disconnect') host.disconnect(peer.key);
    if (reason === 'failed') await post({ action: 'fail', id });
    if (reason === 'revoked') await post({ action: 'revoke', id: pins.rows[0]!.id });
    await assert.rejects(post({ action: 'grant', id }));
    await assert.rejects(attach(id));
  }
});

test('the phone never supplies a folder, command, desktop grant or shell', () => {
  for (const extra of [
    { shell: 'example' },
    { path: '/example' },
    { data: 'sample' },
    { grant: randomUUID() }
  ]) {
    assert.equal(phoneSchema.safeParse({ ...signed('a'.repeat(43)), ...extra }).success, false);
    assert.equal(
      phoneSchema.safeParse({ type: 'terminal.challenge', chatId, ...extra }).success,
      false
    );
  }
});

test('attached leases renew during a phone handoff but still require the paired identity', async () => {
  const { host, post, approve, attach, advance } = setup();
  const id = await approve();
  await post({ action: 'claim', id });
  const { link } = await attach(id);
  advance(20000);
  await host.desktop(chatId, { action: 'poll', link, version: 99 }, devices);
  host.disconnect(peer.key);
  advance(15000);
  const renew = { action: 'grant', id } as const;
  assert.ok(await host.starts.action(renew, () => [{ ...peer, connected: false }]));
  await assert.rejects(host.starts.action(renew, () => []));
  await assert.rejects(host.starts.action(renew, () => [{ ...peer, identity: 'different' }]));
});
test('leaving another chat does not cancel a pending dedicated terminal read', async () => {
  const { host, post, approve, attach, phone } = setup();
  const id = await approve();
  await post({ action: 'claim', id });
  const { tab, link } = await attach(id);
  const reading = phone({ ...read, tab, since: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  host.disconnect(peer.key, false, 'previous-chat');
  const { task } = await host.desktop(chatId, { action: 'poll', link, version: 99 }, devices);
  assert.ok(task && 'since' in task);
  await host.desktop(
    chatId,
    {
      action: 'finish',
      link,
      id: task.id,
      frame: { data: '', next: 0, reset: false, exitCode: null }
    },
    devices
  );
  assert.ok((await reading).managed);
});
