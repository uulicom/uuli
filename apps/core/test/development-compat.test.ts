import assert from 'node:assert/strict';
import { existsSync, copyFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { Session } from '../src/lib/server/live/session.ts';
import { useThrowawayHome } from './home.ts';

const root = realpathSync(useThrowawayHome('development-compat', { tmp: true, scan: true }));
const mac = await import('../src/lib/server/live/mac-command.ts');
const sessions = await import('../src/lib/server/live/session.ts');
// Supply only the desktop grant and a test lease. Use the real launchers, task
// runner, process groups, listener discovery, HTTP probes and stop path.
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
mock.module('../src/lib/server/live/session.ts', {
  exports: { ...sessions, remainingFor: () => 30000 }
});
const {
  previewGroups,
  retryListenerProbe,
  supervise,
  previewRows,
  stopPreview,
  readyUrl,
  ownsListener,
  groupPorts
} = await import('../src/lib/server/live/dev-server.ts');

test('retry only an empty listener probe with the isolated simulator mount warning', () => {
  const warning =
    'lsof: WARNING: can\'t stat() apfs file system /Library/Developer/CoreSimulator/Volumes/watchOS_123\n      Output information may be incomplete.\n      assuming "dev=1000020" from mount table\n';
  assert.ok(retryListenerProbe(1, '', warning));
  assert.ok(!retryListenerProbe(1, 'n*:4245', warning));
  assert.ok(!retryListenerProbe(2, '', warning));
  assert.ok(!retryListenerProbe(1, '', warning + 'permission denied'));
  assert.ok(!retryListenerProbe(1, '', warning.replace('CoreSimulator', 'Other')));
});

test('only the trusted group can own a wildcard listener, and another owner vetoes it', () => {
  const listener = 'p333\ng300\nn*:4245\n';
  assert.equal(ownsListener(listener, 300, 4245), false);
  assert.equal(ownsListener(listener, 300, 4245, true), true);
  assert.equal(ownsListener(listener + 'p444\ng400\nn127.0.0.1:4245\n', 300, 4245, true), false);
  assert.deepEqual([...groupPorts(listener, 300)], []);
  assert.deepEqual([...groupPorts(listener, 300, true)], [4245]);
  assert.deepEqual([...groupPorts(listener, 400, true)], []);
});

test('only live descendant leaders count, even when a runner nests commands', () => {
  const processes = '33 25 33\n22 1 22\n25 22 22\n44 33 44\n55 1 55\n60 22 55\n';
  assert.deepEqual([...previewGroups(22, processes)], [22, 33, 44]);
  assert.deepEqual([...previewGroups(25, processes)], []);
});

const macOnly = { skip: process.platform !== 'darwin' };
function project(id: string) {
  const folder = join(root, id);
  mkdirSync(folder);
  return { id, chat: id, folder } as Session;
}
function json(dir: string, name: string, data: unknown) {
  writeFileSync(join(dir, name), JSON.stringify(data));
}
const serve = `
 const http=require('node:http');
 if(process.env.UULI_HOME)process.exit(12);
 http.createServer((_req,res)=>{res.writeHead(200);res.end('ok')}).listen(0,'127.0.0.1');
`;
async function verify(s: Session, count: number, trusted: boolean, revoke = false) {
  let authorized = true;
  const valid = async () => authorized;
  const run = supervise(
    s,
    { command: 'npm run dev', configuration: 'Example', dynamic: true, port: 0 },
    valid,
    { trusted, internet: trusted, variables: {}, workerBindings: false }
  );
  const live = () => previewRows().filter((row) => row.session === s.id && row.ready);
  const ports: number[] = [];
  try {
    const until = Date.now() + 20000;
    while (live().length < count && !run.exit && Date.now() < until) await wait(150);
    assert.equal(live().length, count, run.exit ?? run.evidence.issue() ?? 'Listeners missing');
    for (const row of live()) {
      assert.equal(row.trusted, trusted);
      assert.equal(await readyUrl(s.id, row.port), 'http://127.0.0.1:' + row.port + '/');
      ports.push(row.port);
    }
    if (revoke) {
      authorized = false;
      const end = Date.now() + 5500;
      while (live().length && Date.now() < end) await wait(100);
      assert.equal(live().length, 0);
    }
  } finally {
    await stopPreview(s.id);
    await run.done;
  }
  assert.deepEqual(live(), []);
  for (const p of ports)
    await assert.rejects(
      fetch('http://127.0.0.1:' + p + '/', { signal: AbortSignal.timeout(1500) })
    );
}
test('sandboxed npm project discovers its automatic port and releases it', macOnly, async () => {
  const s = project('single');
  json(s.folder, 'package.json', { name: 'local-example', scripts: { dev: 'node server.cjs' } });
  writeFileSync(join(s.folder, 'server.cjs'), serve);
  await verify(s, 1, false);
});
test(
  'trusted npm workspace with two concurrent Turbo tasks starts and stops together',
  macOnly,
  async () => {
    const s = project('stack');
    const bin = join(s.folder, 'node_modules', '.bin');
    mkdirSync(bin, { recursive: true });
    copyFileSync(
      join(
        import.meta.dirname,
        '../../../node_modules/@turbo',
        'darwin-' + process.arch,
        'bin/turbo'
      ),
      join(bin, 'turbo')
    );
    const pkg = {
      name: 'local-stack',
      private: true,
      packageManager: 'npm@10.9.2',
      workspaces: ['apps/*'],
      scripts: {
        dev: 'TURBO_TELEMETRY_DISABLED=1 turbo run serve --ui=stream --no-update-notifier'
      }
    };
    json(s.folder, 'package.json', pkg);
    json(s.folder, 'turbo.json', { tasks: { serve: { cache: false, persistent: true } } });
    const packages: Record<string, unknown> = { '': pkg };
    for (const name of ['store', 'api']) {
      const path = 'apps/' + name;
      const app = join(s.folder, path);
      mkdirSync(app, { recursive: true });
      const item = { name, version: '1.0.0', scripts: { serve: 'node server.cjs' } };
      packages[path] = item;
      packages['node_modules/' + name] = { resolved: path, link: true };
      json(app, 'package.json', item);
      writeFileSync(join(app, 'server.cjs'), serve);
    }
    json(s.folder, 'package-lock.json', {
      name: pkg.name,
      lockfileVersion: 3,
      requires: true,
      packages
    });
    await verify(s, 2, true);
  }
);

test('Vite responds locally and stops when the session is revoked', macOnly, async () => {
  const s = project('vite');
  json(s.folder, 'package.json', { name: 'local-vite', scripts: { dev: 'node vite.mjs' } });
  writeFileSync(join(s.folder, 'index.html'), '<title>Demo</title>');
  writeFileSync(
    join(s.folder, 'vite.mjs'),
    `
 import {createServer} from ${JSON.stringify(import.meta.resolve('vite'))};
 const app = await createServer({configFile:false,server:{host:'127.0.0.1',port:0,open:false}});
 await app.listen();
 `
  );
  await verify(s, 1, true, true);
});
test(
  'a failed launch reports a temporary directory problem without leaking process output',
  macOnly,
  async () => {
    const s = project('temp-error');
    json(s.folder, 'package.json', { name: 'local-failure', scripts: { dev: 'node fail.cjs' } });
    writeFileSync(
      join(s.folder, 'fail.cjs'),
      "console.error('EPERM mkdir /tmp/private-fixture-text');process.exit(1)"
    );
    const run = supervise(
      s,
      { command: 'npm run dev', configuration: 'Example', dynamic: true, port: 0 },
      async () => true,
      { trusted: true, internet: true, variables: {}, workerBindings: false }
    );
    try {
      await run.done;
      assert.equal(run.evidence.issue(), 'temporary');
      assert.match(run.exit!, /TMPDIR/);
      assert.doesNotMatch(run.exit!, /private-fixture-text/);
    } finally {
      await stopPreview(s.id);
    }
  }
);

test('early helper 404s wait for a browser target and many ports count once per service', async () => {
  const { previewSettled } = await import('../src/lib/server/live/dev-server.ts');
  const { byService } = await import('../src/lib/chats/resources.ts');
  const helpers = Array.from({ length: 47 }, (_, i) => ({
    chat: 'a',
    session: 's',
    launchId: 'stack',
    dynamic: true,
    token: String(i),
    port: 63000 + i,
    ready: false,
    httpStatus: 404
  }));
  assert.equal(previewSettled(helpers, undefined), false);
  assert.equal(previewSettled(helpers, 4245), false);
  const site = {
    ...helpers[0],
    token: 'site',
    port: 4245,
    httpStatus: 200,
    ready: true,
    primary: true
  };
  const rows = [...helpers, site];
  assert.equal(previewSettled(rows, 4245), true);
  const groups = byService([...rows, { ...site, launchId: 'other', port: 4000 }]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].port, 4245);
  assert.equal(groups[0].endpoints.length, 47);
});

test('service labels show each distinct name once', async () => {
  const { serviceLabel } = await import('../src/lib/chats/resources.ts');
  assert.equal(serviceLabel({ configuration: 'marketing', service: 'marketing' }), 'marketing');
  assert.equal(serviceLabel({ configuration: 'Admin', service: ' admin ' }), 'admin');
  assert.equal(serviceLabel({ configuration: 'Platform', service: 'Admin' }), 'Platform · Admin');
  assert.equal(serviceLabel({ service: 'Admin' }), 'Admin');
  assert.equal(serviceLabel({ configuration: 'Admin' }), 'Admin');
  assert.equal(serviceLabel({}), '');
});

test(
  'Stop all checks the snapshot and drains each service including helper ports, leaving the other chat running',
  macOnly,
  async () => {
    const { byService, serviceId } = await import('../src/lib/chats/resources.ts');
    const { stopListedPreviews } = await import('../src/lib/server/live/resources.ts');
    const mine = project('bulk');
    const other = project('other');
    for (const s of [mine, other]) {
      json(s.folder, 'package.json', { scripts: { dev: 'node server.cjs' } });
      writeFileSync(
        join(s.folder, 'server.cjs'),
        serve + "http.createServer((_req,res)=>res.end('ok')).listen(0,'127.0.0.1');"
      );
    }
    const start = (s: Session) =>
      supervise(s, { command: 'npm run dev', dynamic: true, port: 0 }, async () => true);
    const rows = (s: Session) => previewRows().filter((r) => r.session === s.id && r.ready);
    const runs = [start(mine), start(mine), start(other)];
    try {
      const until = Date.now() + 20000;
      while ((rows(mine).length !== 4 || rows(other).length !== 2) && Date.now() < until)
        await wait(150);
      const live = rows(mine);
      assert.equal(live.length, 4);
      const ids = byService(live).map(serviceId);
      assert.equal(ids.length, 2);
      assert.equal(await stopListedPreviews(other.chat, mine.id, ids), false);
      for (const stale of [
        [],
        ids.slice(1),
        [ids[0], ids[0]],
        [ids[0], 'stale'],
        [ids[0], serviceId(rows(other)[0])]
      ]) {
        assert.equal(await stopListedPreviews(mine.chat, mine.id, stale), false);
        assert.equal(rows(mine).length, 4);
      }
      assert.equal(await stopListedPreviews(mine.chat, mine.id, ids.reverse()), true);
      assert.equal(await stopListedPreviews(mine.chat, mine.id, ids), false);
      assert.equal(rows(mine).length, 0);
      for (const row of live)
        await assert.rejects(
          fetch('http://127.0.0.1:' + row.port + '/', { signal: AbortSignal.timeout(1500) })
        );
      assert.equal(rows(other).length, 2);
      assert.ok(await readyUrl(other.id, rows(other)[0].port));
    } finally {
      await Promise.all([stopPreview(mine.id), stopPreview(other.id)]);
      await Promise.all(runs.map((r) => r.done));
    }
  }
);

test(
  'an authenticated developer preview checks HEAD on its own port and leaves signed-in tabs available',
  macOnly,
  async () => {
    const { commandsRunning, boxRunning, whileCommandsRun } =
      await import('../src/lib/server/live/guard.ts');
    const s = project('gated');
    s.preset = {
      mode: 'auto',
      profile: 'sample',
      commands: true,
      edits: true,
      downloads: false,
      native: { root: s.folder, connections: [], developer: 'approved' }
    };
    json(s.folder, 'package.json', { name: 'auth-example', scripts: { dev: 'node server.cjs' } });
    writeFileSync(
      join(s.folder, 'server.cjs'),
      `
    require('node:http').createServer((req,res)=>{
      if(req.method!=='HEAD')process.exit(1);
      if(req.url==='/ready')res.writeHead(303,{Location:'/unexpected'});
      else if(req.url==='/')res.writeHead(401);
      else process.exit(2);
      res.end();
    }).listen(0,'127.0.0.1');`
    );
    const url = new URL('http://127.0.0.1:4600/chats');
    const tab = () =>
      whileCommandsRun({
        url,
        request: new Request(url, { headers: { accept: 'text/html' } }),
        cookies: { get: () => undefined, set: () => {} }
      });
    for (const [status, path] of [
      [401, '/'],
      [303, '/ready']
    ] as const) {
      const server = supervise(
        s,
        {
          command: 'npm run dev',
          port: 0,
          dynamic: true,
          readinessPath: path,
          acceptedStatuses: [status],
          launchUrl: '/app'
        },
        async () => true,
        { trusted: status === 303, variables: {}, workerBindings: false }
      );
      const row = () => previewRows().find((r) => r.session === s.id);
      try {
        const until = Date.now() + 15000;
        while (!row()?.ready && !server.exit && Date.now() < until) await wait(100);
        const current = row();
        assert.ok(current, server.exit);
        assert.equal(current.httpStatus, status);
        assert.equal(
          await readyUrl(s.id, current.port),
          'http://127.0.0.1:' + current.port + '/app'
        );
        assert.equal(tab(), null);
        assert.equal(commandsRunning(s.folder), 1);
        assert.equal(commandsRunning(root + '-other'), 0);
        const end = boxRunning();
        try {
          assert.equal(tab()?.status, 403);
        } finally {
          end();
        }
        assert.equal(tab(), null);
      } finally {
        await stopPreview(s.id);
        await server.done;
      }
      assert.equal(commandsRunning(s.folder), 0);
    }
  }
);

test(
  'a trusted install runs package scripts and rejects arbitrary setup commands',
  macOnly,
  async () => {
    const { runTrustedPreview } = await import('../src/lib/server/live/trusted-preview.ts');
    const { previewLog } = await import('../src/lib/server/live/preview-log.ts');
    const s = project('trusted-install');
    json(s.folder, 'package.json', {
      name: 'sample',
      version: '1.0.0',
      scripts: { postinstall: 'node after.cjs' }
    });
    json(s.folder, 'package-lock.json', {
      name: 'sample',
      lockfileVersion: 3,
      packages: { '': { name: 'sample', version: '1.0.0', hasInstallScript: true } }
    });
    writeFileSync(
      join(s.folder, 'after.cjs'),
      "require('fs').writeFileSync('installed','ok');console.log('installed locally')"
    );
    writeFileSync(join(s.folder, '.npmrc'), 'offline=true\naudit=false\nfund=false\n');
    const evidence = previewLog();
    const install = (command: string) =>
      runTrustedPreview(
        {
          folder: s.folder,
          argv: ['/bin/bash', '--noprofile', '--norc', '-c', command],
          preview: { port: 0, onGroup: () => {}, remaining: () => 30000, evidence }
        },
        true
      );
    await assert.rejects(install('npm ci && echo bad'));
    assert.equal((await install('npm ci')).code, 0, evidence.read());
    assert.ok(existsSync(join(s.folder, 'installed')));
    assert.match(evidence.read(), /installed locally/);
  }
);

test(
  'a one-time result session launches the reviewed package script in the sandbox',
  macOnly,
  async () => {
    const { memory } = await import('@uuli/memory');
    const { createChat } = await import('../src/lib/server/chats.ts');
    const { openTurn, closeTurn } = await import('../src/lib/server/live/turn.ts');
    const { resultSession } = await import('../src/lib/server/live/preview-session.ts');
    const { manageServer } = await import('../src/lib/server/live/dev-server.ts');
    const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
    const { folder } = project('result');
    const agent = { cli: 'codex' as const };
    const access = {
      agent,
      liveReads: true,
      liveWrites: true,
      aiReadsText: true,
      folders: [],
      sources: {}
    };
    await (await memory()).setSetting('access', access);
    const { id: chat } = await createChat({});
    const session = resultSession(
      chat,
      { folder } as NonNullable<Session['worktree']>,
      async () => true
    );
    json(folder, 'package.json', { name: 'preview-example', scripts: { dev: 'node server.cjs' } });
    writeFileSync(join(folder, 'server.cjs'), serve);
    const signal = AbortSignal.timeout(25000);
    const turn = openTurn({
      agent,
      access,
      chat,
      mode: 'approve',
      firstLine: 1,
      now: new Date(),
      signal
    });
    assert.ok(turn?.write);
    turn.write.session = session;
    turn.write.macCommand = { signal, decision: () => {} };
    try {
      const started = manageServer(turn, { action: 'start', command: 'npm run dev' });
      for (let i = 0; i < 200 && !permitAsks().length; i++) await wait(20);
      const card = permitAsks()[0];
      assert.equal(card?.chat, chat);
      assert.equal(card?.local?.preview, 'dev-server');
      assert.ok(answerPermit(card.id, card.code, true));
      const result = await started;
      assert.equal(result.actionOutcome, 'changed', result.notes.join(' '));
      closeTurn(turn);
      const row = previewRows().find((r) => r.session === session.id);
      assert.ok(row?.ready);
      const url = await readyUrl(session.id, row.port);
      assert.ok(url);
      assert.equal(await (await fetch(url)).text(), 'ok');
    } finally {
      closeTurn(turn);
      await stopPreview(session.id);
    }
  }
);
