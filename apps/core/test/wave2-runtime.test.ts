import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { useThrowawayHome } from './home.ts';
import { AwakeClock, powerClock } from '#lib/server/live/power.ts';
import { TurnTime } from '#lib/server/ai/turn-time.ts';
import { activeDeadline } from '#lib/server/decision-time.ts';

useThrowawayHome('runtime-fixture', { scan: true });
const { memory, uuliHome } = await import('@uuli/memory');
const homes = await import('#lib/server/homes.ts');
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
const platform = await import('@uuli/platform');
const calls: { program: string; args: string[] }[] = [];
const first = Buffer.alloc(51, 1).toString('base64');
let serverKey = first;
function openSSH(program: string, args: string[]) {
  calls.push({ program, args });
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: () => false
  });
  setImmediate(() => {
    child.stdout.end(
      program === 'ssh-keyscan'
        ? 'box.invalid ssh-ed25519 ' + serverKey + '\n'
        : args.at(-1)?.includes('rev-parse')
          ? 'true\n'
          : 'M\tREADME.md\n'
    );
    child.stderr.end();
    child.emit('close', 0);
  });
  return child;
}
mock.module('@uuli/platform', { exports: { ...platform, openSSH } });
const { parseAliases, parsePeers } = await import('#lib/server/hosts/ssh-discovery.ts');
const {
  probe,
  connectHost,
  disconnectHost,
  remoteHost,
  remoteCommand,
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
  serverKey = Buffer.alloc(51, 2).toString('base64');
  await assert.rejects(probe(destination), /Host key changed/);
  assert.equal(calls.at(-1)?.program, 'ssh-keyscan');
  const n = calls.length;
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
