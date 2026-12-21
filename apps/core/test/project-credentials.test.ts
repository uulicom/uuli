import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';
const root = useThrowawayHome('project-credentials', { scan: true });
const { useSecretStore, memorySecrets } = await import('@uuli/platform');
const store = memorySecrets();
useSecretStore(store);
const mac = await import('../src/lib/server/live/mac-command.ts');
mock.module('../src/lib/server/live/mac-command.ts', {
  namedExports: { ...mac, macCommandsAvailable: () => true }
});
const { grantFor } = await import('../src/lib/server/live/credential-use.ts');
const { answerPermit, permitAsks, rememberPermit } =
  await import('../src/lib/server/ai/permits.ts');
const {
  validTarget,
  context,
  resolveCredential,
  saveBinding,
  credentials,
  removeCredential,
  readBoundSecret
} = await import('../src/lib/server/credentials.ts');
const { memory } = await import('@uuli/memory');
const { createChat } = await import('../src/lib/server/chats.ts');
const { createFolder, moveChats } = await import('../src/lib/server/chat-folders.ts');
const { privatePackages, cachePackage } =
  await import('../src/lib/server/live/private-packages.ts');
const { serviceText } = await import('../src/lib/server/live/service-read.ts');
const { packageRegistry } = await import('../src/lib/server/ai/credential-request.ts');
const token = 'orchard' + '-sample-value';
const endpoint = 'Bearer https://tasks.example.com/v1/projects';
const agent = { cli: 'claude' as const };
const turn = (chat: string) => {
  const signal = new AbortController().signal;
  return {
    agent,
    chat,
    signal,
    write: { chat, cliSignal: signal, credentialSignal: signal }
  } as unknown as LiveTurn;
};
const next = async () => {
  for (let i = 0; i < 100 && !permitAsks().length; i++) await new Promise((r) => setTimeout(r, 20));
  const card = permitAsks()[0];
  assert.ok(card?.local?.credential);
  return card;
};
test('a private card authorizes only the chosen tree, closer credentials win, moves and revocations invalidate pending use', async () => {
  const mem = await memory();
  await mem.setSetting('access', { agent, liveReads: true, liveWrites: true, aiReadsText: true });
  const top = (await createFolder('Orchard'))!.id;
  const nested = (await createFolder('Maps', top))!.id;
  const a = (await createChat({ folder: nested })).id;
  const b = (await createChat({ folder: nested })).id;
  const other = (await createChat({})).id;
  const pending = grantFor(turn(a), 'api', 'Read projects', endpoint);
  const ask = await next();
  const choice = {
    scope: 'folder' as const,
    folder: top,
    children: true,
    source: 'new' as const,
    label: 'Orchard',
    token
  };
  assert.equal(await rememberPermit(ask.id, ask.code), false);
  assert.equal(answerPermit(ask.id, 'wrong', true, undefined, undefined, choice), false);
  assert.equal(
    answerPermit(ask.id, ask.code, true, undefined, undefined, { ...choice, folder: 'unrelated' }),
    false
  );
  assert.ok(answerPermit(ask.id, ask.code, true, undefined, undefined, choice));
  assert.equal(answerPermit(ask.id, ask.code, true, undefined, undefined, choice), false);
  const first = await pending;
  assert.equal(await first?.token(), token);
  assert.equal(JSON.stringify(ask).includes(token), false);
  assert.equal(JSON.stringify(await credentials()).includes(token), false);
  const byName = await grantFor(turn(b), 'api', 'Read projects', undefined, 'Orchard');
  assert.equal(await byName?.token(), token);
  assert.equal(await grantFor(turn(other), 'api', 'Read projects', undefined, 'Orchard'), null);
  assert.equal(
    await grantFor(turn(b), 'api', 'Read projects', 'Bearer https://other.example.com/', 'Orchard'),
    null
  );
  const second = await grantFor(turn(b), 'api', 'Read projects', endpoint);
  assert.equal(await second?.token(), token);
  assert.equal(permitAsks().length, 0);
  const refused = grantFor(turn(other), 'api', 'Read projects', endpoint);
  const another = await next();
  assert.equal(another.local!.credential!.saved.length, 0);
  assert.ok(answerPermit(another.id, another.code, false));
  assert.equal(await refused, null);
  await moveChats([b], null);
  assert.equal(await second?.token(), null);
  const nestedRow = await saveBinding(
    'api',
    {
      ...choice,
      folder: nested,
      label: 'Maps',
      token: token + '-other'
    },
    undefined,
    undefined,
    endpoint
  );
  assert.ok(nestedRow);
  assert.equal(
    resolveCredential(await credentials(), 'api', (await context(a))!, endpoint)?.id,
    nestedRow.id
  );
  assert.equal(await first?.token(), null);
  const nestedGrant = await grantFor(turn(a), 'api', 'Read projects', endpoint);
  assert.equal(await nestedGrant?.token(), token + '-other');
  assert.ok(await removeCredential(nestedRow.id));
  assert.equal(await nestedGrant?.token(), null);
  assert.equal(await readBoundSecret(nestedRow), null);
  assert.ok(await removeCredential(first!.row.id));
  const audit = await mem.db.query(
    "select * from approval_history where category='credential:api'"
  );
  assert.ok(audit.rows.some((r) => r.scope === 'folder' && r.decision === 'allowed'));
  assert.ok(audit.rows.some((r) => r.decision === 'declined'));
  assert.ok(!JSON.stringify(audit.rows).includes(token));
});
test('one use saves a reference without standing access and a chat grant does not travel', async () => {
  const chat = (await createChat({})).id;
  const target = '/opt/homebrew/bin/gh GH_TOKEN';
  const steps = ['Open the service settings and create a restricted token.'];
  const request = () => grantFor(turn(chat), 'cli', 'Test', target, undefined, undefined, steps);
  const one = request();
  const card = await next();
  assert.deepEqual(card.local?.credential?.setupSteps, steps);
  assert.ok(
    answerPermit(card.id, card.code, true, undefined, undefined, {
      source: 'new',
      label: 'Forge',
      scope: 'once',
      token
    })
  );
  const grant = await one;
  assert.equal(await grant?.token(), token);
  const again = request();
  const card2 = await next();
  assert.ok(
    answerPermit(card2.id, card2.code, true, undefined, undefined, {
      source: 'saved',
      id: grant!.row.id,
      scope: 'chat'
    })
  );
  const chatGrant = await again;
  assert.equal(await chatGrant?.token(), token);
  assert.equal(
    resolveCredential(await credentials(), 'cli', (await context(chat))!, '/tmp/gh GH_TOKEN'),
    undefined
  );
  await moveChats([chat], (await createFolder('Other'))!.id);
  assert.equal(await chatGrant?.token(), null);
});
test('imports only a literal matching registry token from the simulated home', async () => {
  const f = join(root, 'login', '.npmrc');
  const registry = 'https://packages.example.com/team/';
  const text =
    '//packages.example.com/:_authToken=someone-else\n//packages.example.com/team/:_authToken=' +
    token +
    '\n';
  writeFileSync(f, text);
  const saved = await saveBinding(
    'npm',
    { source: 'npm', label: 'Packages', scope: 'once' },
    undefined,
    undefined,
    registry
  );
  assert.equal(await readBoundSecret(saved!), token);
  assert.equal(readFileSync(f, 'utf8'), text);
  for (const target of [
    'https://other.example.com/',
    'https://packages.example.com/other/',
    'https://packages.example.com/team/../',
    'http://packages.example.com/team/'
  ])
    assert.equal(
      await saveBinding(
        'npm',
        { source: 'npm', label: 'Wrong', scope: 'once' },
        undefined,
        undefined,
        target
      ),
      undefined
    );
  writeFileSync(f, text + text);
  assert.equal(
    await saveBinding(
      'npm',
      { source: 'npm', label: 'Duplicate', scope: 'once' },
      undefined,
      undefined,
      registry
    ),
    undefined
  );
});
test('destinations pin a tool and variable or one HTTPS URL, and filter the result', () => {
  assert.ok(validTarget('api', 'Bearer https://api.example.com/me'));
  for (const target of [
    'Bearer http://api.example.com/me',
    'Bearer https://localhost/me',
    'Bearer https://x.internal/me',
    'Token https://api.example.com/x/../me',
    'Bearer https://api.example.com/me?key=s'
  ])
    assert.ok(!validTarget('api', target));
  for (const target of [
    'tool GH_TOKEN',
    '/bin/test PATH',
    '/bin/test NODE_OPTIONS',
    '/bin/test ENV KEY',
    '/bin/../test GH_TOKEN'
  ])
    assert.ok(!validTarget('cli', target));
  assert.equal(
    packageRegistry('https://packages.example.com/team/@widgets/icons/-/icons-v1.tgz'),
    'https://packages.example.com/team/'
  );
  assert.equal(
    packageRegistry('https://second.example.org/widget/-/widget.tgz'),
    'https://second.example.org/'
  );
  for (const url of [
    'https://localhost/icons/-/icons.tgz',
    'https://packages.example.com/../icons/-/icons.tgz',
    'https://packages.example.com/icons/-/icons.tgz?x=1'
  ])
    assert.equal(packageRegistry(url), undefined);
  assert.equal(
    serviceText(Buffer.from(JSON.stringify({ api_key: 'example' }))),
    JSON.stringify({ api_key: 'example' })
  );
});
test('npm can consume integrity-checked private tarballs offline without any token', async (t) => {
  const cwd = join(root, 'home', 'Code', 'fixture');
  const cache = join(root, 'cache');
  mkdirSync(join(cwd, 'package'), { recursive: true });
  const name = '@widgets/fixture',
    version = '1.0.0',
    resolved = 'https://packages.example.com/' + name + '/-/fixture-1.0.0.tgz';
  writeFileSync(join(cwd, 'package/package.json'), JSON.stringify({ name, version }));
  writeFileSync(
    join(cwd, '.npmrc'),
    '@widgets:registry=https://packages.example.com/\n//packages.example.com/:_authToken=$' +
      '{FONTAWESOME_NPM_AUTH_TOKEN}\n'
  );
  const data = execFileSync('/usr/bin/tar', ['czf', '-', 'package'], { cwd });
  const integrity = 'sha512-' + createHash('sha512').update(data).digest('base64');
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({ name: 'example', version, dependencies: { [name]: version } })
  );
  writeFileSync(
    join(cwd, 'package-lock.json'),
    JSON.stringify({
      name: 'example',
      version,
      lockfileVersion: 3,
      packages: {
        '': { name: 'example', version, dependencies: { [name]: version } },
        ['node_modules/' + name]: { version, resolved, integrity }
      }
    })
  );
  assert.deepEqual(privatePackages(cwd), [[integrity, resolved]]);
  assert.throws(() => cachePackage(cache, integrity, Buffer.from('changed')));
  const { startSession, setCommandsFine, setFetchesFine } =
    await import('../src/lib/server/live/session.ts');
  const { packageCache } = await import('../src/lib/server/live/private-packages.ts');
  const mem = await memory();
  await mem.setSetting('access', {
    agent,
    liveReads: true,
    liveWrites: true,
    liveInstalls: true,
    aiReadsText: true
  });
  const folder = (await createFolder('Icons'))!.id;
  const chat = (await createChat({ folder })).id;
  mkdirSync(join(cwd, '.git'));
  const started = startSession(chat, '~/Code/fixture', null);
  assert.ok(started.ok);
  assert.ok(setCommandsFine(chat, started.session.id, true));
  const current = turn(chat);
  current.write!.session = setFetchesFine(chat, true);
  const pending = packageCache(current, cwd);
  const ask = await next();
  assert.equal(ask.local?.credential?.service, 'npm');
  assert.equal(ask.local?.credential?.target, 'https://packages.example.com/');
  assert.ok(
    answerPermit(ask.id, ask.code, true, undefined, undefined, {
      source: 'new',
      scope: 'folder',
      label: 'Test install',
      folder,
      token
    })
  );
  const fill = await pending;
  assert.ok(fill);
  const { default: https } = await import('node:https');
  const { syncBuiltinESMExports } = await import('node:module');
  const { PassThrough } = await import('node:stream');
  let interrupted = false;
  const stub = t.mock.method(https, 'request', ((
    url: URL,
    opts: import('node:https').RequestOptions,
    cb: (res: unknown) => void
  ) => {
    const initial = url.href === resolved;
    const location = 'https://cdn.example.com/files/fixture.tgz?signature=temporary-link';
    if (initial)
      assert.equal((opts.headers as Record<string, string>)?.Authorization, 'Bearer ' + token);
    else {
      assert.equal(url.href, location);
      assert.deepEqual(opts.headers, { 'User-Agent': 'Uuli' });
    }
    assert.equal(typeof opts.lookup, 'function');
    assert.equal(opts.agent, false);
    const req = new PassThrough();
    const res = Object.assign(new PassThrough(), {
      complete: true,
      statusCode: initial ? 307 : interrupted ? 200 : 503,
      headers: { location }
    });
    queueMicrotask(() => {
      if (!initial) interrupted = true;
      cb(res);
      res.end(data);
    });
    return req;
  }) as unknown as typeof https.request);
  syncBuiltinESMExports();
  try {
    await fill(cache);
    const repeat = await packageCache(current, cwd);
    assert.ok(repeat);
    assert.equal(permitAsks().length, 0);
    setFetchesFine(chat, false);
    await assert.rejects(repeat(join(root, 'should-not-write')));
    assert.equal(stub.mock.callCount(), 3);
    const hops = (await mem.egress({ limit: 10 })).filter((r) => r.purpose === 'fetch');
    assert.equal(hops.length, 3);
    assert.deepEqual(
      hops.map((r) => r.ok),
      [true, false, true]
    );
    assert.ok(!JSON.stringify(hops).includes('temporary-link'));
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
  execFileSync(
    'npm',
    ['ci', '--offline', '--ignore-scripts', '--no-fund', '--no-audit', '--cache', cache],
    { cwd, env: { PATH: process.env.PATH, HOME: cwd }, stdio: 'pipe' }
  );
  assert.ok(readFileSync(join(cwd, 'node_modules', name, 'package.json'), 'utf8').includes(name));
  const other = join(root, 'other');
  mkdirSync(other);
  symlinkSync(join(cwd, 'package-lock.json'), join(other, 'package-lock.json'));
  assert.deepEqual(privatePackages(other), []);
});
test('an approved service request is recorded first, rejects redirects and withholds echoes', async (t) => {
  const { default: https } = await import('node:https');
  const { syncBuiltinESMExports } = await import('node:module');
  const { PassThrough } = await import('node:stream');
  const { download } = await import('../src/lib/server/ai/credential-request.ts');
  const target = 'Bearer https://api.example.com/me';
  const mem = await memory();
  let reply = '{"projects":["one"]}',
    status = 200,
    calls = 0;
  const stub = t.mock.method(https, 'request', ((
    url: URL,
    opts: import('node:https').RequestOptions,
    cb: (res: unknown) => void
  ) => {
    calls++;
    assert.equal(url.href, target.split(' ')[1]);
    assert.equal(opts.method, 'GET');
    assert.equal((opts.headers as Record<string, string>)?.Authorization, 'Bearer ' + token);
    assert.equal(typeof opts.lookup, 'function');
    const req = new PassThrough();
    const res = Object.assign(new PassThrough(), {
      complete: true,
      statusCode: status,
      headers: { location: 'https://cdn.example.com/' }
    });
    queueMicrotask(() => {
      cb(res);
      res.end(reply);
    });
    return req;
  }) as unknown as typeof https.request);
  syncBuiltinESMExports();
  try {
    const grant = {
      row: { id: 'fixture', service: 'api' as const, label: 'Sample', target },
      token: async () => {
        const [last] = await mem.egress({ limit: 1 });
        assert.equal(last.purpose, 'service-request');
        assert.ok(!JSON.stringify(last).includes(token));
        return token;
      }
    };
    const signal = new AbortController().signal;
    const get = () => download(grant, 'api', signal);
    assert.equal((await get()).toString(), reply);
    status = 302;
    await assert.rejects(get());
    status = 200;
    reply = JSON.stringify({ value: token }).replace('o', '\\u006f');
    await assert.rejects(get());
    for (const encoded of ['base64', 'base64url', 'hex'] as const) {
      reply = JSON.stringify({ nested: { result: Buffer.from(token).toString(encoded) } });
      assert.equal((await get()).toString(), reply);
    }
    await assert.rejects(
      download(grant, 'package', signal, 'https://packages.example.com/a/-/a.tgz')
    );
    assert.equal(calls, 6);
    assert.equal(
      await saveBinding(
        'api',
        { source: 'new', label: 'Work', token, scope: 'once' },
        undefined,
        undefined,
        target + '/' + token
      ),
      undefined
    );
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
});
test('connected output keeps results and errors but never exposes injected values or partial captures', async () => {
  const { connectedOutput, OUT_CHARS } = await import('../src/lib/server/live/box.ts');
  const values = ['orchard' + '/sample', 'east'];
  const read = (out: string, printed = out.length) => connectedOutput({ out, printed }, values);
  const result = read(
    JSON.stringify({
      project: 'meadow',
      region: values[1],
      note: encodeURIComponent(values[0]),
      apiToken: 'hidden'
    })
  );
  assert.deepEqual(JSON.parse(result), {
    project: 'meadow',
    region: 'east',
    note: encodeURIComponent(values[0]),
    apiToken: 'hidden'
  });
  assert.equal(read('missing project ' + values[0]), 'missing project [private]');
  assert.doesNotMatch(read(values[0] + 'x'.repeat(OUT_CHARS - 6)), /sample/);
  assert.ok(read('x'.repeat(OUT_CHARS + 1)).endsWith('x'.repeat(OUT_CHARS)));
  assert.equal(connectedOutput({ out: 'sample', printed: 6 }, []), 'sample');
});

test('the Mac approval names the exact tool, arguments and credential and cannot be remembered', async () => {
  const chat = (await createChat({})).id;
  const credential = {
    executable: '/opt/homebrew/bin/forge',
    variable: 'FORGE_API_KEY',
    args: ['list', '--team', 'Orchard']
  };
  const command = JSON.stringify([credential.executable, ...credential.args]);
  const request = { command, cwd: '/tmp/example', reason: 'List projects', ms: 1000, credential };
  assert.ok(mac.reviewable(request));
  const answer = mac.askMacCommand(chat, 'Claude', request, new AbortController().signal, 'Work');
  for (let i = 0; i < 100 && !permitAsks().length; i++) await new Promise((r) => setTimeout(r, 20));
  const card = permitAsks()[0];
  assert.ok(card.local?.macCommand);
  assert.ok(card.fields.some((f) => f.value === command));
  assert.ok(card.fields.some((f) => f.value.includes('filtered output')));
  assert.ok(
    card.fields.some((f) => f.value.includes('Work') && f.value.includes(credential.variable))
  );
  assert.equal(await rememberPermit(card.id, card.code), false);
  assert.ok(answerPermit(card.id, card.code, false));
  assert.equal(await answer, false);
});
test('a temporary folder grant needs confirmation and keeps its original package limits', async () => {
  const mem = await memory();
  const folder = (await createFolder('Glyphs'))!.id;
  const chat = (await createChat({ folder })).id;
  const original = await credentials();
  const key = 'project-credentials-v1';
  const registry = 'https://npm.fontawesome.com/';
  await mem.setSetting(key, [
    ...original,
    { service: 'fontawesome', label: 'Icons', id: 'temp', folder }
  ]);
  try {
    const row = resolveCredential(await credentials(), 'npm', (await context(chat))!, registry);
    assert.equal(row?.id, 'temp');
    assert.deepEqual(row?.packageScopes, ['@fortawesome', '@awesome.me']);
    const pending = grantFor(turn(chat), 'npm', 'Download', registry);
    const ask = await next();
    assert.equal(ask.local?.credential?.reconnect?.folder, folder);
    assert.ok(
      answerPermit(ask.id, ask.code, true, undefined, undefined, {
        source: 'new',
        label: 'Icons',
        scope: 'folder',
        folder,
        token
      })
    );
    const grant = await pending;
    assert.ok(grant?.row.keychain);
    assert.equal(await grant.token(), token);
    assert.deepEqual(grant.row.packageScopes, row?.packageScopes);
    assert.ok(!(await credentials()).some((r) => r.id === 'temp'));
    const { download } = await import('../src/lib/server/ai/credential-request.ts');
    await assert.rejects(
      download(
        grant,
        'package',
        new AbortController().signal,
        registry + '@other/icons/-/icons.tgz'
      ),
      /Invalid target/
    );
    assert.ok(await removeCredential(grant.row.id));
  } finally {
    await mem.setSetting(key, original);
  }
});
test('package redirects refuse insecure, private and credential-bearing links, loops and missing integrity', async (t) => {
  const { default: https } = await import('node:https');
  const { syncBuiltinESMExports } = await import('node:module');
  const { PassThrough } = await import('node:stream');
  const { download } = await import('../src/lib/server/ai/credential-request.ts');
  const { packageProblem } = await import('../src/lib/server/live/package-failure.ts');
  const target = 'https://packages.example.org/';
  const uri = target + 'icons/-/icons.tgz';
  const grant = {
    row: { service: 'npm' as const, id: 'test', target, label: 'Icons' },
    token: async () => token
  };
  const integrity = 'sha512-' + createHash('sha512').update('fixture').digest('base64');
  let location = '',
    statusCode = 307;
  const stub = t.mock.method(https, 'request', ((
    url: URL,
    opts: import('node:https').RequestOptions,
    cb: (res: unknown) => void
  ) => {
    if (url.href !== uri) assert.deepEqual(opts.headers, { 'User-Agent': 'Uuli' });
    const res = Object.assign(new PassThrough(), {
      complete: true,
      statusCode,
      headers: { location }
    });
    queueMicrotask(() => {
      cb(res);
      res.end();
    });
    return new PassThrough();
  }) as unknown as typeof https.request);
  syncBuiltinESMExports();
  try {
    const get = (hash?: string) =>
      download(grant, 'package', new AbortController().signal, uri, hash);
    for (location of [
      'http://cdn.example.org/pkg',
      'https://127.0.0.1/pkg',
      'https://[::1]/pkg',
      'https://demo.local/pkg',
      'https://demo:secret@cdn.example.org/pkg',
      'https://cdn.example.org:8443/p',
      '/p?key=' + token,
      '/file?key=' +
        encodeURIComponent(token).replace(/^./, (c) => '%' + c.charCodeAt(0).toString(16))
    ]) {
      const count = stub.mock.callCount();
      await assert.rejects(get(integrity), /unsafe/);
      assert.equal(stub.mock.callCount(), count + 1);
    }
    location = '/redirect';
    await assert.rejects(get(), /unsafe/);
    const start = stub.mock.callCount();
    await assert.rejects(get(integrity), /unsafe/);
    assert.equal(stub.mock.callCount(), start + 4);
    statusCode = 503;
    const unavailable = stub.mock.callCount();
    await assert.rejects(get(integrity), /Package registry \(HTTP 503\)/);
    assert.equal(stub.mock.callCount(), unavailable + 2);
    statusCode = 401;
    const refused = stub.mock.callCount();
    await assert.rejects(get(integrity), /registry refused/);
    assert.equal(stub.mock.callCount(), refused + 1);
    statusCode = 400;
    await assert.rejects(get(integrity), /Package registry \(HTTP 400\)/);
    assert.ok(!packageProblem(Error(token)).includes(token));
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
});

test('any installed CLI can use a native login with literal arguments and one command review', async () => {
  const chat = (await createChat({})).id;
  assert.equal(mac.directCli('echo hello'), undefined);
  const executable = '/opt/bin/orchard';
  assert.deepEqual(mac.directCli(executable, []), { executable, args: [] });
  assert.deepEqual(mac.directCli(executable, undefined, 'ORCHARD_TOKEN'), {
    executable,
    args: [],
    variable: 'ORCHARD_TOKEN'
  });
  const args = ['projects', 'list', '--name', 'orchard & maps'];
  const credential = mac.directCli(executable, args)!;
  const command = JSON.stringify([executable, ...args]);
  const result = mac.askMacCommand(
    chat,
    'Codex',
    { command, credential, reason: 'List projects', cwd: '/tmp/orchard', ms: 1000 },
    new AbortController().signal
  );
  const card = permitAsks().find((a) => a.chat === chat)!;
  assert.equal(card.local?.macCommand, true);
  assert.equal(card.local?.credential, undefined);
  assert.ok(card.fields.some((f) => f.value === command));
  assert.ok(card.fields.some((f) => f.name === 'Sign-in' && f.value.includes('active Mac login')));
  assert.equal(answerPermit(card.id, card.code, false), true);
  assert.equal(await result, false);
});

const toolsDir = mkdtempSync('/tmp/u');
after(() => rmSync(toolsDir, { recursive: true, force: true }));
test('a direct CLI gets only its own folder or chat variables, rotation and moves invalidate grants', async () => {
  const mem = await memory();
  await mem.setSetting('access', { agent, liveReads: true, liveWrites: true, aiReadsText: true });
  const { saveCliVariables } = await import('../src/lib/server/credentials.ts');
  const { cliSelection } = await import('../src/lib/server/live/credential-use.ts');
  const base = (await createFolder('Variable scopes'))!.id;
  const folder = (await createFolder('App', base))!.id;
  const a = (await createChat({ folder })).id;
  const b = (await createChat({ folder })).id;
  const executable = join(toolsDir, 'orchardctl');
  writeFileSync(
    executable,
    '#!/bin/sh\ntest "$ORCHARD_BEARER" = "synthetic-test" && test "$ORCHARD_REGION" = "east" && test -z "$OTHER_PROJECT" && echo ok\n',
    { mode: 0o700 }
  );
  const variables = [
    { name: 'ORCHARD_BEARER', value: 'synthetic-test' },
    { name: 'ORCHARD_REGION', value: 'east' }
  ];
  const input = { folder: base, children: true, label: 'Orchard CLI', executable, variables };
  assert.ok(await saveCliVariables(input));
  const pick = async (chat: string) => {
    const row = (await cliSelection(chat, executable))!.row!;
    return (await grantFor(turn(chat), 'cli', 'Inspect', row.target, undefined, row.id))!;
  };
  const inherited = await pick(a);
  assert.ok(inherited);
  assert.equal((await cliSelection(a, executable + '2'))?.row, undefined);
  assert.equal(await cliSelection(b, executable, 'OTHER_TOKEN'), null);
  const env = await inherited.environment!();
  assert.ok(env);
  assert.equal(
    execFileSync(executable, [], { env: { ...mac.macCommandEnv(), ...env } })
      .toString()
      .trim(),
    'ok'
  );
  assert.ok(
    await saveCliVariables({
      ...input,
      folder,
      chat: a,
      children: false,
      variables: [{ name: 'OTHER_PROJECT', value: 'test-one' }]
    })
  );
  assert.deepEqual(await (await pick(a)).environment!(), { OTHER_PROJECT: 'test-one' });
  assert.deepEqual(await (await pick(b)).environment!(), env);
  assert.equal(await inherited.environment!(), null);
  const pending = await pick(a);
  await moveChats([a], base);
  assert.equal(await pending.environment!(), null);
  assert.deepEqual(await (await pick(a)).environment!(), env);
  const old = await pick(b);
  assert.ok(
    await saveCliVariables({
      ...input,
      id: old.row.id,
      variables: [{ name: 'ORCHARD_BEARER' }, { name: 'ORCHARD_REGION', value: 'west' }]
    })
  );
  assert.equal(await old.environment!(), null);
  const updated = await pick(b);
  assert.deepEqual(await updated.environment!(), {
    ORCHARD_BEARER: 'synthetic-test',
    ORCHARD_REGION: 'west'
  });
  assert.doesNotMatch(JSON.stringify(await credentials()), /synthetic-test|test-one/);
  assert.ok(await removeCredential(updated.row.id));
  assert.equal(await updated.environment!(), null);
  for (const name of [
    'PATH',
    'LD_PRELOAD',
    'NODE_OPTIONS',
    'GIT_CONFIG_COUNT',
    'HTTPS_PROXY',
    'X=Z',
    'DYLD_INSERT_LIBRARIES'
  ]) {
    assert.equal(
      await saveCliVariables({ ...input, variables: [{ name, value: 'test-one' }] }),
      false,
      name
    );
  }
  assert.equal(
    await saveCliVariables({ ...input, variables: [variables[0], variables[0]] }),
    false
  );
});

test('Auto binds deployments to one folder, project, account, config, tool and explicit environment', async () => {
  const { realpathSync } = await import('node:fs');
  const { changeCliAction, saveCliVariables } = await import('../src/lib/server/credentials.ts');
  const { folderCommand, actionPin } = await import('../src/lib/server/live/cli-trust.ts');
  const { actionSpec } = await import('../src/lib/cli-actions.ts');
  const mem = await memory();
  const folder = (await createFolder('Publishing'))!.id;
  const chat = (await createChat({ folder })).id;
  const { chatChoiceKey } = await import('../src/lib/server/chat-models.ts');
  await mem.setSetting(chatChoiceKey(chat), { mode: 'auto' });
  const project = '~/Projects/Publishing';
  const dir = join(root, 'home', 'Projects', 'Publishing');
  mkdirSync(join(dir, '.git'), { recursive: true });
  const executable = join(toolsDir, 'wrangler');
  writeFileSync(executable, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const config = join(dir, 'wrangler.jsonc');
  const original = '{// comment\n"name":"orchard",}';
  writeFileSync(config, original);
  await mem.setSetting('access', {
    agent,
    liveReads: true,
    liveWrites: true,
    aiReadsText: true,
    folders: [{ path: project }]
  });
  await mem.setSetting('folder-defaults:' + folder, { project });
  await mem.setSetting('chat-project:' + chat, project);
  const work = turn(chat);
  work.mode = 'auto';
  work.write!.session = { chat, folder: realpathSync(dir) } as NonNullable<
    typeof work.write
  >['session'];
  const ask = (q: string) => {
    work.write!.directCliRequest = q;
    return folderCommand(work);
  };
  const input = {
    folder,
    children: false,
    label: 'Publisher',
    executable,
    variables: [
      { name: 'CLOUDFLARE_API_TOKEN', value: token },
      { name: 'CLOUDFLARE_ACCOUNT_ID', value: 'a'.repeat(32) }
    ]
  };
  assert.ok(await saveCliVariables(input));
  const row = (await credentials()).find((r) => r.folder === folder)!;
  const action = { kind: 'preview' as const, directory: '', destination: 'orchard' };
  assert.equal(actionSpec(row.target!, { ...action, destination: 'orchard --prod' }), undefined);
  assert.equal(actionSpec(row.target!, { ...action, directory: '../elsewhere' }), undefined);
  assert.equal(actionPin(realpathSync(dir), realpathSync(dir), row.target!, action), undefined);
  assert.ok(await changeCliAction(row.id, folder, project, action));
  assert.equal(await ask('Deploy orchard to production'), undefined);
  assert.equal((await ask('Deploy orchard to preview'))?.args[0], 'preview');
  assert.ok(await changeCliAction(row.id, folder, project, { ...action, kind: 'production' }));
  for (const q of [
    'Do not deploy orchard to production',
    'Deploy orchard',
    'Deploy another to production',
    'Ship to production?',
    'delete orchard',
    'deploy orchard to production and delete'
  ]) {
    assert.equal(await ask(q), undefined, q);
  }
  const exact = 'Deploy orchard to production';
  const ok = await ask(exact);
  assert.deepEqual(ok?.args, ['deploy', '--name', 'orchard']);
  await mem.setSetting(chatChoiceKey(chat), { mode: 'plan' });
  assert.equal(await ask(exact), undefined);
  await mem.setSetting(chatChoiceKey(chat), { mode: 'auto' });
  work.mode = undefined;
  assert.equal(await ask(exact), undefined);
  work.mode = 'auto';
  await mem.setSetting('linked-pulls:' + chat, { one: { kind: 'checkout' } });
  assert.equal(await ask(exact), undefined);
  await mem.setSetting('linked-pulls:' + chat, {});
  writeFileSync(config, JSON.stringify({ account_id: 'b'.repeat(32) }));
  assert.equal(await ask(exact), undefined);
  assert.equal(
    actionPin(realpathSync(dir), realpathSync(dir), row.target!, action, row.accountHash),
    undefined
  );
  writeFileSync(config, original);
  assert.ok(await ask(exact));
  assert.ok(await changeCliAction(row.id, folder, project, undefined, ok!.id));
  assert.equal(await ask(exact), undefined);
  writeFileSync(executable, '#!/bin/sh\nexit 2\n');
  assert.equal(await ask('Deploy orchard to preview'), undefined);
  assert.ok(await saveCliVariables({ ...input, id: row.id }));
  assert.equal((await credentials()).find((r) => r.folder === folder)?.actions, undefined);
  const history = await mem.db.query(
    "select category,decision from approval_history where category like 'cli:%'"
  );
  assert.ok(history.rows.some((r) => r.category === 'cli:production' && r.decision === 'revoked'));
});
