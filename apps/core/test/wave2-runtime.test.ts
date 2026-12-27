import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { mkdir, rename, writeFile, readFile, readdir } from 'node:fs/promises';
import { useThrowawayHome } from './home.ts';
import { AwakeClock, powerClock } from '#lib/server/live/power.ts';
import { TurnTime } from '#lib/server/ai/turn-time.ts';
import { activeDeadline } from '#lib/server/decision-time.ts';

const home = join(useThrowawayHome('runtime-fixture', { scan: true }), 'home');
const { memory, uuliHome } = await import('@uuli/memory');
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
const platform = await import('@uuli/platform');
const calls: { program: string; args: string[] }[] = [];
const first = Buffer.alloc(51, 1).toString('base64');
let serverKey = first;
let keyscanOutput: string | undefined;
let scannerIncompatible = false;
function openSSH(program: string, args: string[]) {
  calls.push({ program, args });
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: () => false
  });
  setImmediate(() => {
    if (scannerIncompatible && program === 'ssh-keyscan') {
      child.stdout.end();
      child.stderr.end('choose_kex: unsupported KEX method example\r\n');
      child.emit('close', 1);
      return;
    }
    child.stdout.end(
      program === 'ssh-keyscan' || program === 'git-ssh-keyscan'
        ? (keyscanOutput ?? 'box.invalid ssh-ed25519 ' + serverKey + '\n')
        : args.at(-1)?.includes('rev-parse')
          ? 'true\n'
          : 'M\tREADME.md\n'
    );
    child.stderr.end();
    child.emit('close', 0);
  });
  return child;
}
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    openSSH,
    needsGitKeyscan: (result: Parameters<typeof platform.needsGitKeyscan>[0]) =>
      platform.needsGitKeyscan(result, 'win32')
  }
});
const { parseAliases, parsePeers } = await import('#lib/server/hosts/ssh-discovery.ts');
const {
  probe,
  connectHost,
  disconnectHost,
  remoteHost,
  remoteCommand,
  remoteProcess,
  reconcileSSH,
  hostKey,
  collect,
  remoteLine,
  terminalSSH,
  hostStatus
} = await import('#lib/server/hosts/ssh-transport.ts');
const { binding, terminalActive, terminalState, switching } =
  await import('#lib/server/hosts/selection.ts');
const { SessionSupervisor, supervisedWork } =
  await import('#lib/server/live/session-supervisor.ts');
const access = { liveReads: true, liveWrites: true, privateMode: false, sources: {}, folders: [] };
const destination = { alias: 'box', hostname: 'box.invalid', port: 2255, user: 'builder' };

test('discovery parses data only, including a Tailscale DNS peer', () => {
  const rows = parseAliases(
    'Host box\n HostName box.invalid\n Port=2255\n User builder\n ProxyCommand false\nHost * -unsafe\nMatch exec false\n Include some-file\n'
  );
  assert.deepEqual(rows, [destination]);
  assert.deepEqual(
    parsePeers(
      JSON.stringify({
        BackendState: 'Running',
        Peer: { abc: { DNSName: 'box.example.ts.net.' }, def: { DNSName: '-o.invalid' } }
      })
    ),
    [{ alias: 'box.example.ts.net', hostname: 'box.example.ts.net', port: 22 }]
  );
  assert.deepEqual(parsePeers('invalid'), []);
  assert.throws(() => hostKey('ssh-ed25519 ' + first + '\nother data'));
  assert.throws(() => remoteLine('relative', ['true']));
  assert.throws(() => remoteLine('/ok', ['bad\0']));
  assert.equal(
    remoteLine('~/Plant room', ["a'b", '$(value)']),
    "cd \"$HOME\"/'Plant room' && 'a'\\''b' '$(value)'"
  );
  assert.doesNotMatch(remoteLine('/project', ['agent'], true), /project/);
});
test('SSH requires the verified ED25519 key, chosen chat, permission and a remote-ssh ledger row', async () => {
  const m = await memory();
  await m.setSetting('access', access);
  const info = await probe(destination);
  const host = { ...destination, kind: 'ssh' as const, ...info, folder: '~/Plant room' };
  await connectHost('garden', host);
  assert.equal(hostStatus('garden'), 'Connected');
  assert.deepEqual(await remoteHost('garden'), host);
  assert.equal(await remoteHost('another'), null);
  const grant = await terminalSSH('garden', host, true);
  assert.ok(grant.args.includes('-tt'));
  assert.ok(grant.args.includes('StrictHostKeyChecking=yes'));
  assert.ok(grant.args.includes('BatchMode=yes'));
  assert.ok(grant.args.includes('ForwardAgent=no'));
  assert.equal(grant.args.includes('ControlMaster=auto'), process.platform !== 'win32');
  assert.equal(grant.binding, binding(host));
  const out = await remoteCommand('garden', host, ['git', 'status', '--short']);
  assert.equal(out.stdout, 'M\tREADME.md\n');
  assert.equal(out.code, 0);
  const rows = await m.egress({ limit: 20 });
  assert.equal(rows.filter((r) => r.purpose === 'remote-ssh' && r.to === 'ssh:box').length, 4);
  assert.doesNotMatch(JSON.stringify(rows), /Plant room|box.invalid|builder|README/);
  const beforeWake = calls.length;
  const wake = reconcileSSH();
  assert.equal(hostStatus('garden'), 'Reconnecting');
  await wake;
  assert.equal(hostStatus('garden'), 'Connected');
  if (process.platform !== 'win32') assert.ok(calls[beforeWake].args.includes('-O'));
  assert.equal(calls.at(-1)?.args.at(-1), remoteLine(host.folder, ['true']));
  serverKey = Buffer.alloc(51, 2).toString('base64');
  await assert.rejects(probe(destination), /Host key changed/);
  assert.equal(calls.at(-1)?.program, 'ssh-keyscan');
  const n = calls.length;
  await assert.rejects(remoteProcess('garden', host, ['true'], { signal: AbortSignal.abort() }));
  switching.add('garden');
  await assert.rejects(remoteCommand('garden', host, ['true']));
  switching.delete('garden');
  await assert.rejects(
    connectHost('garden', {
      ...host,
      key: 'ssh-ed25519 ' + serverKey,
      fingerprint: hostKey('ssh-ed25519 ' + serverKey)
    })
  );
  await assert.rejects(remoteCommand('another', host, ['git', 'status']));
  await assert.rejects(remoteCommand('garden', { ...host, folder: '/' }, ['git', 'status']));
  await m.db.query('alter table egress rename to egress_unavailable');
  try {
    await assert.rejects(remoteCommand('garden', host, ['true']));
  } finally {
    await m.db.query('alter table egress_unavailable rename to egress');
  }
  await m.setSetting('access', { ...access, privateMode: true });
  await assert.rejects(remoteHost('garden'));
  await assert.rejects(remoteCommand('garden', host, ['git', 'status']));
  assert.equal(calls.length, n);
  await m.setSetting('access', access);
  assert.equal(await terminalState('one', 'garden', true, null), false);
  assert.equal(await terminalState('one', 'garden', true, binding(host)), true);
  assert.equal(terminalActive('garden'), true);
  await terminalState('one', 'wrong', false, null);
  assert.equal(terminalActive('garden'), true);
  await terminalState('one', 'garden', false, null);
  assert.equal(terminalActive('garden'), false);
  await disconnectHost('garden');
  assert.equal(await terminalState('old', 'garden', true, binding(host)), false);
  switching.add('garden');
  assert.equal(await terminalState('local', 'garden', true, null), false);
  switching.delete('garden');
});
test('keyscan accepts Mac banner comments and repeated keys, rejects ambiguous or unrelated output', async () => {
  await (await memory()).setSetting('access', access);
  const d = { ...destination, alias: 'test-banner', hostname: '127.0.0.1', port: 51202 };
  const banner = '  # 127.0.0.1:51202 SSH-2.0-test\r\n\r\n';
  const row = '[127.0.0.1]:51202 ssh-ed25519 ' + first + '\n';
  try {
    keyscanOutput = banner + row + banner + row;
    assert.equal((await probe(d)).key, 'ssh-ed25519 ' + first);
    for (const invalid of [
      banner,
      banner + row + row.replace(first, Buffer.alloc(51, 2).toString('base64')),
      banner + row.replace('51202', '51203'),
      banner + row.replace('ssh-ed25519', 'ssh-rsa'),
      banner + row.replace(first, 'malformed')
    ]) {
      keyscanOutput = invalid;
      await assert.rejects(probe(d));
    }
  } finally {
    keyscanOutput = undefined;
  }
});
test('a Windows fallback scan uses the same target, ledger and pinned key checks', async () => {
  const m = await memory();
  await m.setSetting('access', access);
  const d = { ...destination, alias: 'orchard' };
  const start = calls.length;
  scannerIncompatible = true;
  try {
    keyscanOutput = 'box.invalid ssh-ed25519 ' + first + '\n';
    const info = await probe(d);
    assert.equal(info.key, 'ssh-ed25519 ' + first);
    assert.deepEqual(
      calls.slice(start).map((c) => c.program),
      ['ssh-keyscan', 'git-ssh-keyscan']
    );
    assert.deepEqual(calls[start].args, calls[start + 1].args);
    const rows = await m.egress({ limit: 10 });
    assert.equal(
      rows.filter((r) => r.purpose === 'remote-ssh' && r.to === 'ssh:orchard').length,
      2
    );
    await connectHost('orchard-chat', { ...d, kind: 'ssh', ...info, folder: '~/Garden' });
    keyscanOutput = 'other.invalid ssh-ed25519 ' + first + '\n';
    await assert.rejects(probe(d));
    keyscanOutput = 'box.invalid ssh-ed25519 ' + Buffer.alloc(51, 3).toString('base64') + '\n';
    await assert.rejects(probe(d), /Host key changed/);
  } finally {
    scannerIncompatible = false;
    keyscanOutput = undefined;
    await disconnectHost('orchard-chat');
  }
});

test('host approval binds the exact account, remote folder and local project and respects active terminal leases', async () => {
  const { POST } = await import('../src/routes/api/hosts/+server.ts');
  const { createChat } = await import('#lib/server/chats.ts');
  const { projectKey } = await import('#lib/server/folder-defaults.ts');
  const m = await memory();
  await m.setSetting('access', access);
  const { id: chat } = await createChat({});
  serverKey = first;
  await mkdir(join(home, '.ssh'), { recursive: true });
  await mkdir(join(home, 'Garden', '.git'), { recursive: true });
  const config = join(home, '.ssh', 'config');
  const writeAlias = (user: string) =>
    writeFile(config, 'Host box\n HostName box.invalid\n Port 2255\n User ' + user + '\n');
  await writeAlias('builder');
  const request = (data: object) =>
    POST({
      request: new Request('http://localhost/api/hosts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data)
      })
    } as Parameters<typeof POST>[0]);
  const proposal = { action: 'probe', chat, alias: 'box', folder: '~/Plant room' };
  const review = async () => ({
    ...proposal,
    action: 'connect',
    fingerprint: (await (await request(proposal)).json()).fingerprint
  });
  await request({ action: 'sources', ssh: true, tailscale: false });
  await assert.rejects(request(proposal), { status: 403 });
  await m.setSetting(projectKey(chat), '~/Garden');
  const account = await review();
  await writeAlias('someone');
  const n = calls.length;
  await assert.rejects(request(account), { status: 409 });
  assert.equal(calls.length, n);
  await writeAlias('builder');
  const approved = await review();
  await assert.rejects(request({ ...approved, folder: '/other' }), { status: 409 });
  await assert.rejects(request(approved), { status: 409 });
  await request(await review());
  const host = await remoteHost(chat);
  assert.ok(host?.project);
  const opening = terminalState('leased', chat, true, binding(host));
  assert.equal(terminalActive(chat), true);
  assert.equal(await opening, true);
  await assert.rejects(request({ action: 'local', chat }), { status: 423 });
  await terminalState('leased', chat, false, null);
  await rename(join(home, 'Garden'), join(home, 'Old'));
  await mkdir(join(home, 'Garden', '.git'), { recursive: true });
  await assert.rejects(remoteHost(chat));
  await assert.rejects(remoteCommand(chat, host, ['true']));
  await request({ action: 'local', chat });
  assert.equal(await remoteHost(chat), null);
});
test('SSH output timeout pauses during sleep while revocation remains immediate', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let killed = 0;
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: () => ++killed
  });
  const result = collect(child as unknown as Parameters<typeof collect>[0], { timeout: 100 });
  t.mock.timers.tick(60);
  powerClock.event('system:will-sleep');
  try {
    t.mock.timers.tick(900000);
    assert.equal(killed, 0);
    const cancel = new AbortController();
    const stopped = collect(
      Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: new PassThrough(),
        kill: () => true
      }) as unknown as Parameters<typeof collect>[0],
      { signal: cancel.signal }
    );
    cancel.abort();
    await assert.rejects(stopped);
  } finally {
    powerClock.event('system:did-wake');
  }
  t.mock.timers.tick(39);
  assert.equal(killed, 0);
  t.mock.timers.tick(1);
  assert.equal(killed, 1);
  await assert.rejects(result);
  child.emit('close', null);
});
test('reload replays contiguous complete views, checkpoints stay private, and only finish stops the run', async () => {
  const ring = new SessionSupervisor<{ draft: string }>();
  const after = ring.publish({ draft: 'A' });
  ring.publish({ draft: 'A🌿' });
  ring.publish({ draft: 'A🌿B' });
  assert.deepEqual(
    ring.replay(after).map((e) => e.view.draft),
    ['A🌿', 'A🌿B']
  );
  assert.equal(ring.replay(ring.cursor)[0].view.draft, 'A🌿B');
  assert.equal(supervisedWork(), true);
  for (let i = 0; i < 5001; i++) ring.publish({ draft: 'PRIVATE-FICTIONAL-' + i });
  assert.equal(ring.size, 5000);
  assert.equal(ring.replay(after)[0].view.draft, 'PRIVATE-FICTIONAL-5000');
  await ring.checkpoint();
  const dir = join(uuliHome(), 'active-runs');
  assert.equal(
    (await readFile(join(dir, ring.run + '.ring'))).includes('PRIVATE-FICTIONAL'),
    false
  );
  assert.deepEqual(await ring.checkpointView(), { draft: 'PRIVATE-FICTIONAL-5000' });
  await ring.finish();
  assert.equal(supervisedWork(), false);
  assert.deepEqual(await readdir(dir), []);
});
test('sleep excludes fifteen minutes from both worker silence and provider budgets', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const clock = new AwakeClock(() => Date.now());
  let fired = 0;
  const turn = new TurnTime(clock.now, 100);
  turn.start(() => fired++);
  activeDeadline(100, () => fired++);
  t.mock.timers.tick(60);
  for (let i = 0; i < 2; i++) {
    clock.event('system:will-sleep');
    powerClock.event('system:will-sleep');
  }
  t.mock.timers.tick(900000);
  assert.equal(fired, 0);
  clock.event('system:did-wake');
  powerClock.event('system:did-wake');
  t.mock.timers.tick(39);
  assert.equal(fired, 0);
  t.mock.timers.tick(1);
  assert.equal(fired, 2);
});
