import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { useThrowawayHome } from './home.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';

// A generated macOS TMPDIR component can resemble a credential in an executable path.
if (process.platform === 'darwin') process.env.TMPDIR = '/private/tmp';
useThrowawayHome('fs', { scan: true });
const home = process.env.UULI_SCAN_HOME!;
const project = join(home, 'Orchard');
const bin = join(home, 'bin');
mkdirSync(bin);
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
const profileDir = join(home, '.claude');
mkdirSync(profileDir);
writeFileSync(join(profileDir, 'settings.json'), '{}');
writeFileSync(join(bin, 'claude'), '', { mode: 0o700 });
const toolsDir = mkdtempSync('/tmp/uuli-cli-');
after(() => rmSync(toolsDir, { recursive: true, force: true }));
const mac = await import('../src/lib/server/live/mac-command.ts');
mock.module('../src/lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true, macCommandEnv: () => ({ PATH: toolsDir }) }
});
const { memory } = await import('@uuli/memory');
const { folderSettings } = await import('../src/lib/server/live/folder-settings.ts');
const { createChat } = await import('../src/lib/server/chats.ts');
const { listFolders } = await import('../src/lib/server/chat-folders.ts');
const { folderDefaults, saveDefaults } = await import('../src/lib/server/folder-defaults.ts');
const { permitAsks, answerPermit } = await import('../src/lib/server/ai/permits.ts');
const mem = await memory();
const agent = { cli: 'claude' as const, profileDir };
await mem.setSetting('access', {
  liveReads: true,
  liveWrites: true,
  agent,
  aiReadsText: true,
  folders: [],
  sources: {}
});
const chat = (await createChat({})).id;
const line = crypto.randomUUID();
await mem.db.query(
  "insert into chat_messages (id,chat_id,role,text) values ($1,$2,'you','Set up Orchard')",
  [line, chat]
);
const signal = new AbortController().signal;
const decisions: string[] = [];
const turn = { chat, list: { line }, agent, signal, mode: 'auto' } as LiveTurn;
turn.decision = (text) => decisions.push(text);
const call = (input: Parameters<typeof folderSettings>[1]) => folderSettings(turn, input, signal);
const path = '~/Orchard';
mkdirSync(join(project, '.git'), { recursive: true });
writeFileSync(
  join(project, 'package.json'),
  JSON.stringify({ workspaces: ['apps/*', '../outside'], scripts: { 'dev:all': 'hidden body' } })
);
for (const dir of ['apps/shop', 'apps/api', '../outside']) {
  mkdirSync(join(project, dir), { recursive: true });
  writeFileSync(
    join(project, dir, 'package.json'),
    JSON.stringify({ scripts: { dev: 'hidden body', deploy: 'hidden body' } })
  );
}
symlinkSync(join(home, 'outside'), join(project, 'apps/link'));
writeFileSync(join(project, 'apps/shop/.env.local'), 'ORCHARD_KEY=hidden');
const config = {
  name: 'Store',
  install: 'npm ci',
  browser: 'Safari',
  services: [
    { name: 'Shop', command: 'cd apps/shop && npm run dev', files: ['apps/shop/.env.local'] }
  ]
} as const;
async function review(allow: boolean, before?: () => Promise<unknown>) {
  for (let i = 0; i < 200 && !permitAsks().length; i++) await wait(20);
  const card = permitAsks()[0];
  assert.ok(card?.local?.folderSettings);
  await before?.();
  assert.ok(answerPermit(card.id, card.code, allow));
  return card;
}
test('one changed workspace ranks first and discovery never includes values, bodies or linked packages', async () => {
  const got = await call({
    action: 'inspect',
    project: path,
    changedPaths: ['apps/shop/src/index.ts']
  });
  const text = JSON.stringify(got);
  assert.match(text, /apps\/shop/);
  assert.doesNotMatch(text, /hidden|deploy|outside|apps\/link/);
  const scripts = got.lines.find((l) => l.passage?.head?.endsWith('scripts'))!;
  assert.equal(JSON.parse(scripts.passage!.passage)[0].command, config.services[0].command);
  assert.equal(permitAsks().length, 0);
});
test('Auto requires a review, saves an isolated launch and protects a simultaneous edit', async () => {
  const input = {
    action: 'propose' as const,
    create: 'Orchard',
    project: path,
    configurations: [
      structuredClone({
        ...config,
        services: [{ ...config.services[0], files: [...config.services[0].files] }]
      })
    ],
    profile: 'claude',
    mode: 'auto' as const,
    connectors: true
  };
  assert.equal((await folderSettings({ ...turn, mode: 'plan' }, input, signal)).refused, true);
  const declined = call(input);
  const card = await Promise.race([
    review(false),
    declined.then((x) => {
      throw Error(JSON.stringify(x));
    })
  ]);
  assert.doesNotMatch(JSON.stringify(card.fields), /hidden/);
  assert.match(JSON.stringify(card.fields), /apps\/shop\/\.env.local/);
  assert.equal((await declined).refused, true);
  assert.equal((await listFolders()).length, 0);
  assert.deepEqual(decisions, []);
  const approved = call(input);
  await review(true);
  assert.equal((await approved).actionOutcome, 'changed');
  const { id } = (await listFolders())[0];
  const old = await folderDefaults(id);
  assert.equal(old.isolated, true);
  assert.equal(old.choice?.mode, 'auto');
  assert.equal(old.connectors, true);
  assert.ok(old.development);
  const stale = call({ action: 'propose', folder: 'Orchard', mode: 'ask' });
  await review(true, () => saveDefaults(id, { ...old, connectors: false }));
  assert.equal((await stale).actionOutcome, undefined);
  assert.deepEqual(decisions, ['You approved saving “Store” in Folder Settings.']);
  assert.equal((await folderDefaults(id)).connectors, false);
  assert.equal((await folderDefaults(id)).choice?.mode, 'auto');
  const invalid = await call({
    ...input,
    configurations: [
      { ...config, services: [{ ...config.services[0], files: ['../outside/.env'] }] }
    ],
    create: 'Other'
  });
  assert.equal(invalid.actionOutcome, undefined);
  assert.equal(permitAsks().length, 0);
});

async function rpc(token: string, method: string, params?: Record<string, unknown>, scope = '') {
  return handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local' + scope, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params && { params }) })
    })
  );
}

const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { openTurn, closeTurn, enableCredentialRequests } =
  await import('../src/lib/server/live/turn.ts');
test('the provider receives ranked scripts through the gated chat tool', async () => {
  const access = {
    agent,
    sources: {},
    folders: [],
    liveReads: true,
    liveWrites: true,
    aiReadsText: true
  };
  const active = openTurn({
    agent,
    chat,
    access,
    firstLine: 1,
    now: new Date(),
    list: { chat, line, done: [], own: { text: 'Set up Orchard', sentences: [], quoted: [] } }
  })!;
  try {
    const body = await (
      await rpc(active.token, 'tools/call', {
        name: 'folder_settings',
        arguments: { action: 'inspect', project: path, changedPaths: ['apps/shop/index.ts'] }
      })
    ).json();
    assert.equal(body.result._meta['uuli/outcome'], 'read');
    const answer = body.result.content.map((c: { text: string }) => c.text).join(' ');
    assert.match(answer, /apps\/shop/);
    assert.doesNotMatch(answer, /hidden body|ORCHARD_KEY/);
  } finally {
    closeTurn(active);
  }
});

test('the first reply includes the final build error on oversized connected output', async () => {
  const { cliPage } = await import('../src/lib/server/live/cli-setup.ts');
  const page = cliPage(
    {} as LiveTurn,
    'test',
    '(showing the end of long output)\n' + 'x'.repeat(262144) + '\nBuild failed'
  );
  assert.match(page.text, /^\(showing the end of long output\)/);
  assert.match(page.text, /Build failed$/);
  assert.ok(page.text.length <= 8000);
});
test('connected CLI leaves all fields intact except injected values', async () => {
  const { filteredOutput } = await import('../src/lib/server/live/cli-output.ts');
  const slug = 'crimson-dandelion-58409217';
  const secret = 'autumn-harvest-12345678';
  const raw = JSON.stringify({
    projects: [
      { id: slug, name: 'Orchard', note: slug, other: secret, password: 'sample' },
      { id: secret, name: 'Meadow', nested: { access_token: 'sample' } },
      { id: 'sk-crimson-dandelion-58409217', name: 'Woods' }
    ],
    usage: [{ project_id: slug, units: 5, opaque: 'aC3pVt1Om0q98zXx7BNZ9sJ15' }]
  });
  const result = filteredOutput(raw, [secret]);
  assert.equal(result, raw.replaceAll(secret, '[private]'));
});

test('private CLI setup works through the chat tool with no session, values stay out of replies and chat overrides replace the whole set', async () => {
  const { moveChats, createFolder } = await import('../src/lib/server/chat-folders.ts');
  const { credentials, readCliVariables } = await import('../src/lib/server/credentials.ts');
  const { cliSelection } = await import('../src/lib/server/live/credential-use.ts');
  const folder = (await createFolder('Publishing'))!.id;
  await moveChats([chat], folder);
  const other = (await createChat({ folder })).id;
  const { githubKey, githubLogin } = await import('../src/lib/server/live/github-profile.ts');
  const outside = (await createChat({})).id;
  await mem.setSetting(githubKey(folder), 'meadow');
  assert.equal(await githubLogin(chat), 'meadow');
  assert.equal(await githubLogin(other), 'meadow');
  assert.equal(await githubLogin(outside), '');
  await mem.setSetting(githubKey(folder), '');
  assert.equal(await githubLogin(chat), '');
  const executable = join(toolsDir, 'meadowctl');
  writeFileSync(executable, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const start = () => {
    const active = openTurn({
      agent,
      chat,
      access: {
        agent,
        sources: {},
        folders: [],
        liveReads: true,
        liveWrites: true,
        aiReadsText: true
      },
      firstLine: 1,
      now: new Date(),
      list: { chat, line, done: [], own: { text: 'Connect the CLI', sentences: [], quoted: [] } }
    })!;
    active.write!.canPreview = true;
    enableCredentialRequests(active, active.signal, false);
    assert.equal(active.write!.credentialSignal, undefined);
    assert.ok(active.write!.cliSignal);
    return active;
  };
  let active = start();
  const request = async (
    cli: string,
    variableNames?: string[],
    options: Record<string, unknown> = {}
  ) =>
    (
      await rpc(active.token, 'tools/call', {
        name: 'folder_settings',
        arguments: { action: 'connect_cli', cli, variableNames, ...options }
      })
    ).json();
  const card = async () => {
    for (let i = 0; i < 120 && !permitAsks().length; i++) await wait(15);
    const ask = permitAsks()[0];
    assert.ok(ask?.local?.credential?.cliSetup);
    return ask;
  };
  try {
    const connect = (overrideForChat = false) =>
      request('meadowctl', ['MEADOW_API_TOKEN'], {
        optionalVariableNames: ['MEADOW_ACCOUNT_ID', 'MEADOW_REGION'],
        setupSteps: [
          'Open developer settings to create a token.',
          'Copy account ID and region from the account page if needed.'
        ],
        identityCommand: 'auth status --json',
        overrideForChat
      });
    const { connectorKey } = await import('../src/lib/server/folder-defaults.ts');
    await mem.setSetting(connectorKey(chat), false);
    assert.match(JSON.stringify(await connect()), /Check Connected tools/);
    assert.equal(permitAsks().length, 0);
    await mem.setSetting(connectorKey(chat), true);
    const absent = await request('missing-meadow-cli', undefined, { action: 'lookup_cli' });
    assert.match(JSON.stringify(absent), /node_modules.*PATH.*offer install_tool now/);
    assert.doesNotMatch(JSON.stringify(absent), /installed login|Do not propose a global/);
    assert.equal(permitAsks().length, 0);
    const wrongScope = await request('meadowctl', ['MEADOW_TOKEN'], { folder: 'Other' });
    assert.match(JSON.stringify(wrongScope), /Omit folder and project/);
    assert.equal(permitAsks().length, 0);
    const invalid = await request('meadowctl', ['MEADOW_TOKEN'], {
      identityCommand: 'deploy --prod',
      setupSteps: ['Check settings.']
    });
    assert.ok(invalid.result?.isError || invalid.error);
    assert.equal(permitAsks().length, 0);
    const overlap = await request('meadowctl', ['MEADOW_TOKEN'], {
      optionalVariableNames: ['MEADOW_TOKEN'],
      setupSteps: ['Create a token.']
    });
    assert.match(JSON.stringify(overlap), /without overlaps/);
    assert.equal(permitAsks().length, 0);
    const first = connect();
    const ask = await card();
    assert.deepEqual(ask.local!.credential!.cliSetup?.names, [
      'MEADOW_API_TOKEN',
      'MEADOW_ACCOUNT_ID',
      'MEADOW_REGION'
    ]);
    assert.deepEqual(ask.local!.credential!.cliSetup!.optional, [
      'MEADOW_ACCOUNT_ID',
      'MEADOW_REGION'
    ]);
    const values = ['synthetic' + '-orchard-token', 'orchard-42', ''];
    assert.equal(
      answerPermit(ask.id, ask.code, true, undefined, undefined, {
        scope: 'folder',
        label: 'Publisher',
        values
      }),
      true
    );
    const result = await first;
    assert.equal(result.result._meta?.['uuli/outcome'], 'changed', JSON.stringify(result.result));
    const row = (await cliSelection(other, executable))!.row!;
    assert.equal(row.folder, folder);
    assert.equal((await readCliVariables(row))?.MEADOW_API_TOKEN, values[0]);
    for (const value of values.filter(Boolean))
      assert.ok(!JSON.stringify([ask, result, await credentials()]).includes(value));
    assert.match(ask.local!.credential!.setupSteps!.join(' '), /Copy account ID/);
    const reused = await request('meadowctl');
    assert.equal(reused.result._meta?.['uuli/outcome'], 'read');
    assert.match(JSON.stringify(reused), /saved folder connection/);
    assert.equal(permitAsks().length, 0);
    const saveOnly = await request('meadowctl', undefined, {
      action: 'verify_cli',
      identityCommand: 'auth status --json'
    });
    assert.match(JSON.stringify(saveOnly), /save-only choice/);
    assert.equal(permitAsks().length, 0);
    const second = connect(true);
    const next = await card();
    assert.equal(next.local!.credential!.cliSetup?.folderTaken, true);
    assert.equal(
      answerPermit(next.id, next.code, true, undefined, undefined, {
        scope: 'folder',
        label: 'Other',
        values
      }),
      false
    );
    assert.equal(
      answerPermit(next.id, next.code, true, undefined, undefined, {
        scope: 'chat',
        label: 'Other',
        values: ['other' + '-secret', '', '']
      }),
      true
    );
    await second;
    const own = (await cliSelection(chat, executable))!.row!;
    const lookup = await request('meadowctl', undefined, { action: 'lookup_cli' });
    assert.match(JSON.stringify(lookup), /saved chat connection/);
    assert.ok(!JSON.stringify(lookup).includes(values[0]));
    assert.equal(permitAsks().length, 0);
    assert.deepEqual(await readCliVariables(own), { MEADOW_API_TOKEN: 'other' + '-secret' });
    assert.equal((await cliSelection(other, executable))?.row?.id, row.id);
    const audit = await mem.db.query(
      "select scope from approval_history where category='credential:cli' and chat_id=$1 and decision='allowed'",
      [chat]
    );
    assert.deepEqual(audit.rows.map((r) => r.scope).sort(), ['chat', 'folder']);
    writeFileSync(join(toolsDir, 'orchardctl'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    await request('orchardctl', ['NODE_OPTIONS']);
    assert.equal(permitAsks().length, 0);
    const missing = await request('orchardctl', ['ORCHARD_AUTH']);
    assert.match(JSON.stringify(missing), /setupSteps/);
    assert.equal(permitAsks().length, 0);
    const setupSteps = [
      'Open account settings and create a read-only token.',
      'Copy the region from the project details.'
    ];
    const third = request('orchardctl', ['ORCHARD_AUTH', 'ORCHARD_REGION'], { setupSteps });
    const generic = await card();
    assert.deepEqual(generic.local!.credential!.setupSteps, setupSteps);
    assert.deepEqual(generic.local!.credential!.cliSetup?.names, [
      'ORCHARD_AUTH',
      'ORCHARD_REGION'
    ]);
    assert.ok(answerPermit(generic.id, generic.code, false));
    await third;
    // Real npm layout, including the symlink. No Meadow on the Mac path.
    rmSync(executable);
    const modules = join(project, 'node_modules');
    const local = join(modules, '.bin', 'meadowctl');
    const entry = join(modules, 'meadowctl', 'bin', 'meadowctl.js');
    mkdirSync(join(modules, '.bin'), { recursive: true });
    mkdirSync(join(modules, 'meadowctl', 'bin'), { recursive: true });
    const fail = join(modules, 'wrong-account');
    writeFileSync(
      entry,
      `#!/usr/bin/env node
const token = process.env.MEADOW_API_TOKEN;
if (token && ['usage -Q org_id=org-example-abc2139','usage -Q token=sample'].includes(process.argv.slice(2).join(' '))) {
  console.log(JSON.stringify({usage:[{project_id:'crimson-dandelion-58409217',units:5,token,echo:Buffer.from(token).toString('hex')}]}));
  process.exit(0);
}
if (process.argv[2] === 'missing-worker') {
  console.error('Worker not found [code: 10007] for ' + token);
  console.error('Trace H9j8bA2T9zqPfY7d2qk932em6Tsczl');
  process.exit(1);
}
if (process.argv[2] === 'bad-command') {
  console.error('Error: EPERM: operation not permitted, open credential_' + token + '.js');
  process.exit(1);
}
if(token && process.argv.slice(2).join(' ')==='projects list' && require('node:fs').existsSync('node_modules/.bin/meadowctl')){
try { require('node:fs').writeFileSync('connected-write-test','should not happen'); process.exit(7) } catch {}
console.log(JSON.stringify({project:'Forest Trail',value:token,token:'masked-key-field'}));process.exit(0)}
if (!token || process.argv.slice(2).join(' ') !== 'auth status --json') process.exit(5);
const mismatch = require('node:fs').existsSync(require('node:path').join(__dirname,'../../wrong-account'));
console.log(JSON.stringify({loggedIn:true,accounts:mismatch?[]:[{id:process.env.MEADOW_ACCOUNT_ID}],email:token}));
`,
      { mode: 0o755 }
    );
    symlinkSync('../meadowctl/bin/meadowctl.js', local);
    await saveDefaults(folder, { project: path });
    const localCall = connect();
    const localCard = await card();
    assert.equal(localCard.local!.credential!.cliSetup?.executable, local);
    assert.ok(localCard.local!.credential!.cliSetup?.projectTool);
    assert.ok(
      answerPermit(localCard.id, localCard.code, true, undefined, undefined, {
        scope: 'folder',
        label: 'Local',
        verify: true,
        values
      })
    );
    const receipt = await localCall;
    assert.equal(receipt.result._meta?.['uuli/outcome'], 'changed', JSON.stringify(receipt.result));
    assert.ok(!JSON.stringify(receipt).includes(values[0]));
    if (process.platform === 'darwin')
      assert.match(JSON.stringify(receipt), /response included the selected account ID/);
    const duplicate = await request('meadowctl', undefined, {
      action: 'verify_cli',
      identityCommand: 'auth status --json'
    });
    assert.equal(permitAsks().length, 0);
    if (process.platform === 'darwin')
      assert.match(JSON.stringify(duplicate), /response included the selected account ID/);
    closeTurn(active);
    const { startSession, stopSession, setCommandsFine } =
      await import('../src/lib/server/live/session.ts');
    const session = startSession(chat, path, { folders: [] });
    assert.ok(session.ok);
    assert.ok(setCommandsFine(chat, session.session.id, true));
    active = start();
    const verify = rpc(active.token, 'tools/call', {
      name: 'run_command',
      arguments: { command: 'meadowctl auth status --json' }
    }).then((r) => r.json());
    // The CLI setup service is mocked above. Linux still has no shell tool,
    // even in a session where this fixture sets the command grant.
    const shell = process.platform !== 'linux';
    if (shell) {
      const check = await card();
      assert.equal(check.local!.credential!.cliSetup!.existing, 'folder');
      assert.equal(check.local!.credential!.cliSetup!.check, 'meadowctl auth status --json');
      assert.equal(
        answerPermit(check.id, check.code, true, undefined, undefined, { verify: true, values }),
        false
      );
      assert.ok(answerPermit(check.id, check.code, true, undefined, undefined, { verify: true }));
    }
    const checked = await verify;
    if (!shell) {
      assert.ok(checked.error || checked.result?.isError, 'unregistered shell command');
      assert.equal(permitAsks().length, 0);
    }
    const invoke = () =>
      request('meadowctl', undefined, { action: 'run_cli', args: ['projects', 'list'] });
    assert.doesNotMatch(JSON.stringify(await invoke()), /Forest Trail/);
    active.mode = 'auto';
    const { setPreset, sessionOf } = await import('../src/lib/server/live/session.ts');
    const { idOf } = await import('../src/lib/server/chat-models.ts');
    const { offerNativeWork } = await import('../src/lib/server/ai/native-work.ts');
    assert.ok(setPreset(chat, session.session.id, idOf(agent), 'auto'));
    active.write!.session = sessionOf(chat);
    active.write!.macCommand = { signal, decision: () => {} };
    const grant = offerNativeWork(active, signal, () => {});
    for (let i = 0; i < 100 && !permitAsks().length; i++) await wait(15);
    const review = permitAsks()[0];
    assert.ok(review?.local?.nativeWork);
    assert.match(JSON.stringify(review.fields), /meadowctl/);
    assert.ok(!JSON.stringify(review).includes(values[0]));
    assert.ok(answerPermit(review.id, review.code, true));
    active.native = await grant;
    assert.ok(active.native?.current());
    const catalog = await (await rpc(active.token, 'tools/list', {})).json();
    const names = catalog.result.tools.map((t: { name: string }) => t.name);
    assert.ok(names.includes('folder_settings'));
    const settings = catalog.result.tools.find(
      (t: { name: string }) => t.name === 'folder_settings'
    );
    assert.match(settings.description, /lacks a sign-in.*folder-scoped Mac Keychain.*connect_cli/);
    assert.match(
      settings.description,
      /variableNames.*setupSteps.*optionalVariableNames.*identityCommand/
    );
    for (const name of ['edit_file', 'run_check', 'commit', 'request_mac_command'])
      assert.ok(!names.includes(name), name);
    const receipts: string[] = [];
    active.decision = (text) => receipts.push(text);
    const details = await invoke();
    if (process.platform === 'darwin') assert.match(JSON.stringify(details), /Forest Trail/);
    if (process.platform === 'darwin') {
      assert.equal(details.result._meta['uuli/outcome'], 'read');
      const report = await request('meadowctl', undefined, {
        action: 'run_cli',
        args: ['usage', '-Q', 'org_id=org-example-abc2139']
      });
      assert.equal(report.result._meta['uuli/outcome'], 'read');
      assert.match(JSON.stringify(report), /crimson-dandelion-58409217/);
      assert.match(JSON.stringify(report), /all chats in this folder/);
      assert.ok(!JSON.stringify(report).includes(values[0]));
      assert.ok(JSON.stringify(report).includes(Buffer.from(values[0]).toString('hex')));
      assert.match(JSON.stringify(report), /\[private\]/);
      const example = await request('meadowctl', undefined, {
        action: 'run_cli',
        args: ['usage', '-Q', 'token=sample']
      });
      assert.equal(example.result._meta['uuli/outcome'], 'read');
      assert.doesNotMatch(JSON.stringify(example), /outside the approved session/);
      assert.deepEqual(receipts, []);
      const failed = await request('meadowctl', undefined, {
        action: 'run_cli',
        args: ['bad-command']
      });
      assert.equal(failed.result._meta['uuli/outcome'], 'failed');
      assert.match(JSON.stringify(failed), /file permission error/);
      assert.match(receipts.at(-1) ?? '', /file permission error/);
      assert.ok(!JSON.stringify([failed, receipts]).includes(values[0]));
      const native = active.native!;
      active.native = { ...native, trusted: true };
      const missing = await request('meadowctl', undefined, {
        action: 'run_cli',
        args: ['missing-worker']
      });
      active.native = native;
      assert.equal(missing.result._meta['uuli/outcome'], 'failed');
      assert.match(JSON.stringify(missing), /Worker not found/);
      assert.match(JSON.stringify(missing), /H9j8/);
      assert.ok(!JSON.stringify(missing).includes(values[0]));
      assert.doesNotMatch(JSON.stringify(receipts), /Worker not found/);
    }
    assert.ok(!JSON.stringify(details).includes(values[0]));
    if (process.platform === 'darwin') assert.match(JSON.stringify(details), /masked-key-field/);
    else {
      assert.equal(details.result.isError, true);
      assert.match(JSON.stringify(details), /saved CLI could not start/);
    }
    for (const [cli, scope] of [
      ['trailctl', 'chat'],
      ['valleyctl', 'folder']
    ] as const) {
      symlinkSync('../meadowctl/bin/meadowctl.js', join(modules, '.bin', cli));
      const unsigned = JSON.stringify(await request(cli, undefined, { action: 'lookup_cli' }));
      assert.match(
        unsigned,
        /No saved connection.*lacks a sign-in.*connect_cli.*variableNames.*setupSteps/
      );
      assert.equal(permitAsks().length, 0);
      const enrollment = request(cli, ['MEADOW_API_TOKEN'], {
        setupSteps: ['Open developer settings to create a token.']
      });
      const setupCard = await card();
      assert.equal(setupCard.local?.credential?.cliSetup?.native, true);
      assert.ok(
        answerPermit(setupCard.id, setupCard.code, true, undefined, undefined, {
          scope,
          label: cli,
          values: [values[0]],
          useNow: true
        })
      );
      const confirmation = JSON.stringify(await enrollment);
      assert.match(
        confirmation,
        scope === 'folder' ? /Keychain for all chats in this folder/ : /Keychain for this chat/
      );
      assert.match(confirmation, /Continue now with folder_settings run_cli/);
      assert.match(confirmation, /approved for this work session/);
      assert.ok(receipts.includes('You allowed this CLI for the work session.'));
      const beforeRun = [...receipts];
      const firstRun = await request(cli, undefined, {
        action: 'run_cli',
        args: ['projects', 'list']
      });
      if (process.platform === 'darwin') {
        assert.match(JSON.stringify(firstRun), /Forest Trail/);
        assert.deepEqual(receipts, beforeRun);
      }
      assert.ok(!JSON.stringify(firstRun).includes(values[0]));
      assert.equal(permitAsks().length, 0);
    }
    // Another login appears after this native session started.
    const { saveCliVariables } = await import('../src/lib/server/credentials.ts');
    const addLogin = async (name: string) => {
      const file = join(modules, '.bin', name);
      symlinkSync('../meadowctl/bin/meadowctl.js', file);
      assert.ok(
        await saveCliVariables(
          {
            executable: file,
            label: 'New account',
            folder,
            children: false,
            variables: [{ name: 'MEADOW_API_TOKEN', value: values[0] }]
          },
          async () => true,
          undefined,
          project
        )
      );
    };
    await addLogin('lakecli');
    const lookupLake = () => request('lakecli', undefined, { action: 'lookup_cli' });
    const firstLookup = lookupLake();
    for (let i = 0; i < 120 && !permitAsks().length; i++) await wait(15);
    const account = permitAsks()[0];
    assert.ok(account?.local?.nativeCli);
    assert.match(JSON.stringify(account.fields), /New account/);
    assert.ok(!JSON.stringify(account).includes(values[0]));
    assert.ok(answerPermit(account.id, account.code, true));
    assert.match(JSON.stringify(await firstLookup), /approved for this work session/);
    assert.match(JSON.stringify(await lookupLake()), /approved for this work session/);
    assert.equal(permitAsks().length, 0);
    await addLogin('hillcli');
    const hill = () =>
      request('hillcli', undefined, { action: 'run_cli', args: ['projects', 'list'] });
    const pendingHill = hill();
    for (let i = 0; i < 120 && !permitAsks().length; i++) await wait(15);
    const deniedCard = permitAsks()[0];
    assert.ok(deniedCard?.local?.nativeCli);
    assert.ok(answerPermit(deniedCard.id, deniedCard.code, false));
    assert.doesNotMatch(JSON.stringify(await pendingHill), /Forest Trail/);
    assert.doesNotMatch(JSON.stringify(await hill()), /Forest Trail/);
    assert.equal(permitAsks().length, 0);
    assert.ok(active.native?.current());
    await addLogin('ridgecli');
    const staleLookup = request('ridgecli', undefined, { action: 'lookup_cli' });
    for (let i = 0; i < 120 && !permitAsks().length; i++) await wait(15);
    const staleCard = permitAsks()[0];
    assert.ok(staleCard?.local?.nativeCli);
    const ridge = join(modules, '.bin', 'ridgecli');
    rmSync(ridge);
    writeFileSync(ridge, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    assert.ok(answerPermit(staleCard.id, staleCard.code, true));
    assert.doesNotMatch(JSON.stringify(await staleLookup), /approved for this work session/);
    assert.ok(active.native?.current());
    assert.ok(setCommandsFine(chat, session.session.id, false));
    assert.ok(active.native && !active.native.current());
    assert.doesNotMatch(JSON.stringify(await invoke()), /Forest Trail/);
    delete active.native;
    stopSession(chat);
    if (process.platform === 'darwin')
      assert.match(JSON.stringify(checked), /response included the selected account ID/);
    if (shell) assert.equal(checked.result._meta?.['uuli/outcome'], 'read');
    for (const value of values.filter(Boolean))
      assert.ok(!JSON.stringify([checked, receipt]).includes(value));
    const checkedHistory = await mem.db.query(
      "select scope from approval_history where category='cli:verify' and chat_id=$1 and decision='allowed'",
      [chat]
    );
    assert.deepEqual(
      checkedHistory.rows.map((r) => r.scope),
      shell ? ['once', 'once'] : ['once']
    );
    const saved = (await cliSelection(other, local))!.row!;
    closeTurn(active);
    active = start();
    writeFileSync(fail, '');
    const retry = request('meadowctl', undefined, {
      action: 'verify_cli',
      identityCommand: 'auth status --json'
    });
    const retryCard = await card();
    assert.ok(
      answerPermit(retryCard.id, retryCard.code, true, undefined, undefined, { verify: true })
    );
    const mismatch = await retry;
    if (process.platform === 'darwin')
      assert.match(JSON.stringify(mismatch), /did not include the selected account ID/);
    assert.equal((await cliSelection(chat, local))!.row?.id, saved.id);
    assert.ok(!JSON.stringify(mismatch).includes(values[0]));
    assert.equal(permitAsks().length, 0);
    const { projectToolPin } = await import('../src/lib/server/live/cli-trust.ts');
    assert.ok(saved.projectToolPin);
    assert.equal(saved.projectToolPin, projectToolPin(local, project));
    assert.equal(projectToolPin(local, join(home, 'elsewhere')), '');
    writeFileSync(entry, '#!/bin/sh\nexit 2\n');
    assert.notEqual(saved.projectToolPin, projectToolPin(local, project));
    const changed = await request('meadowctl');
    assert.match(JSON.stringify(changed), /outdated or changed/);
    assert.equal(permitAsks().length, 0);
    const pending = connect(true);
    const pendingAsk = await card();
    writeFileSync(entry, '#!/bin/sh\nexit 123\n');
    assert.ok(
      answerPermit(pendingAsk.id, pendingAsk.code, true, undefined, undefined, {
        scope: 'chat',
        label: 'Local',
        values
      })
    );
    await pending;
    assert.equal((await cliSelection(chat, local))!.row?.id, saved.id);
    symlinkSync(join(toolsDir, 'orchardctl'), join(modules, '.bin', 'escape'));
    assert.equal(projectToolPin(join(modules, '.bin', 'escape'), project), '');
    const nested = join(project, 'tools', 'demo', 'node_modules');
    mkdirSync(join(nested, '.bin'), { recursive: true });
    const bin = join(nested, '.bin', 'democtl');
    writeFileSync(join(nested, 'demo.js'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    symlinkSync('../demo.js', bin);
    const setup = request('democtl', ['DEMO_API_KEY'], { setupSteps });
    const nestedAsk = await card();
    assert.equal(nestedAsk.local!.credential!.cliSetup!.executable, bin);
    assert.ok(
      answerPermit(nestedAsk.id, nestedAsk.code, true, undefined, undefined, {
        scope: 'chat',
        label: 'Nested',
        values: ['sample' + '-secret']
      })
    );
    await setup;
    assert.ok((await cliSelection(chat, bin))?.row?.projectToolPin);
    const explicit = 'tools/demo/node_modules/.bin/democtl';
    assert.match(
      JSON.stringify(await request(explicit, undefined, { action: 'lookup_cli' })),
      /saved chat connection/
    );
    const dir = join(project, 'My Tools');
    mkdirSync(dir);
    const file = join(dir, 'example');
    writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const standalone = request('./My Tools/example', ['EXAMPLE_API_KEY'], { setupSteps });
    const prompt = await card();
    assert.equal(prompt.local!.credential!.cliSetup!.executable, file);
    assert.ok(
      answerPermit(prompt.id, prompt.code, true, undefined, undefined, {
        scope: 'folder',
        label: 'App',
        values: ['test' + '-value']
      })
    );
    await standalone;
    assert.ok((await cliSelection(chat, file))?.row?.projectToolPin);
    assert.match(
      JSON.stringify(await request('example', undefined, { action: 'lookup_cli' })),
      /saved folder connection/
    );
    const { localExecutable } = await import('../src/lib/server/live/cli-setup.ts');
    assert.equal(localExecutable('democtl', project)?.file, bin);
    assert.doesNotMatch(
      JSON.stringify(await request('democtl', undefined, { action: 'lookup_cli' })),
      /offer install_tool/
    );
    writeFileSync(join(modules, '.bin', 'democtl'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    assert.equal(localExecutable('democtl', project), undefined);
    assert.match(
      JSON.stringify(await request('democtl', undefined, { action: 'lookup_cli' })),
      /saved chat connection/
    );
    symlinkSync(join(toolsDir, 'orchardctl'), join(dir, 'outside'));
    for (const bad of [
      'My Tools/outside',
      '../demo',
      '/bin/sh',
      './.git/config',
      'node_modules/.bin/escape',
      'tools/../My Tools/example'
    ])
      assert.equal(localExecutable(bad, project), undefined);
    writeFileSync(file, '#!/bin/sh\nexit 1\n');
    assert.match(
      JSON.stringify(await request('example', undefined, { action: 'lookup_cli' })),
      /outdated or changed/
    );
    assert.equal(permitAsks().length, 0);

    await saveDefaults(folder, {});
    await mem.db.query('delete from settings where key=$1', ['chat-project:' + chat]);
    const manual = connect();
    const manualAsk = await card();
    assert.ok(manualAsk.local!.credential!.cliSetup?.needsProject);
    assert.ok(
      answerPermit(manualAsk.id, manualAsk.code, true, undefined, undefined, {
        scope: 'chat',
        label: 'Manual',
        values,
        project: path
      })
    );
    await manual;
    assert.equal((await cliSelection(chat, local))!.row?.chat, chat);

    const fourth = request('orchardctl', ['ORCHARD_AUTH'], { setupSteps });
    const stale = await card();
    await moveChats([chat], null);
    assert.ok(
      answerPermit(stale.id, stale.code, true, undefined, undefined, {
        scope: 'folder',
        label: 'Changed',
        values: ['other' + '-secret']
      })
    );
    await fourth;
    assert.ok(!(await credentials()).some((r) => r.target?.includes('orchardctl')));
  } finally {
    closeTurn(active);
  }
});

test('saving an unchanged legacy approval upgrades both folder and checkout on the same boot', async () => {
  const { statSync, realpathSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const { createFolder } = await import('../src/lib/server/chat-folders.ts');
  const { idOf } = await import('../src/lib/server/chat-models.ts');
  const { folderKey, developerIdentity } = await import('../src/lib/server/folder-defaults.ts');
  const id = (await createFolder('Migration'))!.id;
  const root = realpathSync(project);
  const ids = [root, join(root, '.git')].map((name) => {
    const { dev, ino, birthtimeMs } = statSync(name);
    return [dev, ino, birthtimeMs];
  });
  const identity = createHash('sha256')
    .update(JSON.stringify([id, root, ids]))
    .digest('hex');
  const old = {
    project: path,
    choice: { profile: idOf(agent), mode: 'auto' as const },
    isolated: true,
    developer: { scope: 'folder' as const, identity, connections: [] },
    checkoutSetup: { identity, links: [], docs: true }
  };
  await mem.setSetting(folderKey(id), old);
  const saved = await saveDefaults(id, old);
  const expected = developerIdentity(id, root);
  assert.ok(expected && expected !== identity);
  assert.equal(saved.developer?.identity, expected);
  assert.equal(saved.checkoutSetup?.identity, expected);
  assert.deepEqual(await folderDefaults(id), saved);
});

test('stale folder settings require explicit approval and leave the saved grant intact on conflict', async () => {
  const { createFolder } = await import('../src/lib/server/chat-folders.ts');
  const { idOf } = await import('../src/lib/server/chat-models.ts');
  const { folderKey, folderView, developerIdentity } =
    await import('../src/lib/server/folder-defaults.ts');
  const id = (await createFolder('Reapproval'))!.id;
  const input = { project: path, choice: { profile: idOf(agent), mode: 'auto' }, isolated: false };
  const stale = {
    ...input,
    developer: { scope: 'folder', identity: 'a'.repeat(64), connections: [] }
  };
  await mem.setSetting(folderKey(id), stale);
  assert.equal((await folderView(id)).developerStale, true);
  await assert.rejects(saveDefaults(id, stale), { status: 409 });
  assert.deepEqual(await folderDefaults(id), stale);
  const saved = await saveDefaults(id, { ...input, developer: true }, undefined, {
    connections: []
  });
  assert.equal(
    saved.developer?.identity,
    developerIdentity(id, join(home, 'Orchard'), undefined, true)
  );
  assert.ok(saved.developer?.identity);
  assert.ok(!(await folderView(id)).developerStale);
});

test('Auto remembers folder CLIs while boxed providers require independent session approvals', async (t) => {
  const { createFolder } = await import('../src/lib/server/chat-folders.ts');
  const { idOf } = await import('../src/lib/server/chat-models.ts');
  const { offerNativeWork } = await import('../src/lib/server/ai/native-work.ts');
  const { startSession, setPreset, sessionOf, stopSession } =
    await import('../src/lib/server/live/session.ts');
  const id = (await createFolder('Pond'))!.id;
  const profile = idOf(agent);
  await saveDefaults(id, { choice: { profile }, project: path, isolated: false }, undefined, {
    connections: []
  });
  const grant = (await folderDefaults(id)).developer!;
  const open = async (boxed?: 'grok' | 'ollama') => {
    const selected = boxed ? { ...agent, cli: boxed } : agent;
    const chat = (await createChat({ folder: id })).id;
    const line = crypto.randomUUID();
    await mem.db.query(
      "insert into chat_messages (id,chat_id,role,text) values ($1,$2,'you','Connect and list resources')",
      [line, chat]
    );
    const session = startSession(chat, path, { folders: [] }, Date.now(), undefined, true, {
      identity: grant.identity,
      path: [id]
    });
    assert.ok(session.ok);
    if (boxed) await mem.setSetting('chat-model:' + chat, { profile: idOf(selected) });
    if (!boxed) assert.ok(setPreset(chat, session.session.id, profile, 'auto'));
    const active = openTurn({
      chat,
      agent: selected,
      mode: boxed ? undefined : 'auto',
      firstLine: 1,
      now: new Date(),
      access: {
        agent: selected,
        sources: {},
        folders: [],
        liveReads: true,
        liveWrites: true,
        aiReadsText: true
      },
      list: {
        chat,
        line,
        done: [],
        own: { text: 'Connect and list resources', sentences: [], quoted: [] }
      }
    })!;
    t.after(() => {
      closeTurn(active);
      stopSession(chat);
    });
    active.write!.session = sessionOf(chat);
    if (boxed) {
      enableCredentialRequests(active, active.signal, true);
      assert.ok(active.write!.cliSignal);
      assert.equal(active.write!.credentialSignal, undefined);
      assert.equal(active.write!.canPreview, undefined);
      assert.equal(active.native, undefined);
      return active;
    }
    active.write!.canPreview = true;
    active.write!.macCommand = { signal, decision: () => {} };
    enableCredentialRequests(active, active.signal, false);
    active.native = await offerNativeWork(active, signal, () => {});
    assert.equal(active.native?.developerFolder?.id, id);
    return active;
  };
  const request = async (active: LiveTurn, cli: string, connect = false) =>
    JSON.stringify(
      await (
        await rpc(active.token, 'tools/call', {
          name: 'folder_settings',
          arguments: connect
            ? {
                action: 'connect_cli',
                cli,
                variableNames: [cli === 'baytool' ? 'BAY_AUTH' : 'POND_AUTH'],
                setupSteps: ['Create a read token.']
              }
            : { action: 'lookup_cli', cli }
        })
      ).json()
    );
  const review = async () => {
    for (let i = 0; i < 160 && !permitAsks().length; i++) await wait(10);
    const ask = permitAsks()[0];
    assert.ok(ask);
    return ask;
  };
  const first = await open();
  for (const [cli, scope, useNow] of [
    ['pondtool', 'folder', true],
    ['baytool', 'folder', false],
    ['rivertool', 'chat', true]
  ] as const) {
    writeFileSync(
      join(toolsDir, cli),
      '#!/bin/sh\ntest -n "$POND_AUTH" && echo "Water lilies"\nif test -n "$BAY_AUTH"; then echo "combined $POND_AUTH $BAY_AUTH"; fi\n',
      {
        mode: 0o700
      }
    );
    const pending = request(first, cli, true);
    const card = await review();
    assert.ok(card.local?.credential?.cliSetup?.developerFolder);
    assert.ok(
      answerPermit(card.id, card.code, true, undefined, undefined, {
        scope,
        label: cli,
        values: ['synthetic-value'],
        ...(useNow ? { useNow: true } : {})
      })
    );
    assert.match(await pending, useNow ? /approved for this work session/ : /save-only/);
  }
  assert.equal((await folderDefaults(id)).developer!.connections.length, 1);
  const { setSessionConnectors } = await import('../src/lib/server/live/session.ts');
  const { providerDrivers } = await import('../src/lib/server/ai/provider-driver.ts');
  const primary = await mem.getSetting<import('@uuli/contract').AccessChoice>('access');
  t.after(async () => {
    await mem.setSetting('access', primary);
  });
  for (const provider of ['grok', 'ollama'] as const) {
    t.mock.method(providerDrivers[provider], 'discoverModels', async () => ({
      models: [],
      inherited: { model: '', effort: '' }
    }));
    await mem.setSetting('access', { ...primary, agent: { ...agent, cli: provider } });
    const boxed = await open(provider);
    const invoke = async () =>
      JSON.stringify(
        await (
          await rpc(boxed.token, 'tools/call', {
            name: 'folder_settings',
            arguments: { action: 'run_cli', cli: 'pondtool', args: ['list'] }
          })
        ).json()
      );
    if (provider === 'grok') {
      const pending = request(boxed, 'baytool');
      const denied = await review();
      assert.ok(answerPermit(denied.id, denied.code, false));
      assert.match(await pending, /not approved/);
      assert.match(await request(boxed, 'baytool'), /not approved/);
      assert.equal(permitAsks().length, 0);
    }
    const lookup = request(boxed, 'pondtool');
    const permit = await review();
    assert.ok(permit.local?.nativeCli && !permit.local.developer);
    assert.ok(answerPermit(permit.id, permit.code, true));
    assert.match(await lookup, /approved for this work session/);
    const output = await invoke();
    if (process.platform === 'darwin') assert.match(output, /Water lilies/);
    assert.doesNotMatch(output, /synthetic-value/);
    assert.equal(permitAsks().length, 0);
    const s = boxed.write!.session!;
    assert.ok(setSessionConnectors(s.chat, s.id, false));
    assert.match(await invoke(), /Connected tools/);
    assert.ok(setSessionConnectors(s.chat, s.id, true));
    assert.equal(sessionOf(s.chat)?.cli, undefined);
    assert.doesNotMatch(await invoke(), /Water lilies/);
    assert.equal(permitAsks().length, 0);
  }
  await mem.setSetting('access', primary);
  const second = await open();
  assert.match(await request(second, 'pondtool'), /approved for this work session/);
  assert.match(await request(second, 'rivertool'), /No saved connection/);
  const old = request(second, 'baytool');
  const choice = await review();
  assert.ok(choice.local?.nativeCli && choice.local.developer);
  assert.ok(answerPermit(choice.id, choice.code, true, undefined, undefined, 'always'));
  assert.match(await old, /approved for this work session/);
  const combined = async (connections: string[]) =>
    JSON.stringify(
      await (
        await rpc(second.token, 'tools/call', {
          name: 'folder_settings',
          arguments: { action: 'run_cli', cli: 'pondtool', args: ['list'], connections }
        })
      ).json()
    );
  assert.match(await combined(['pondtool']), /distinct approved/);
  assert.match(await combined(['rivertool']), /distinct approved/);
  const refuse = combined(['baytool']);
  const deny = await review();
  assert.match(JSON.stringify(deny.fields), /baytool/);
  assert.doesNotMatch(JSON.stringify(deny.fields), /synthetic-value/);
  assert.ok(answerPermit(deny.id, deny.code, false));
  assert.match(await refuse, /declined/);
  const share = combined(['baytool']);
  const yes = await review();
  assert.ok(answerPermit(yes.id, yes.code, true));
  const output = await share;
  if (process.platform === 'darwin') assert.match(output, /combined \[private\] \[private\]/);
  assert.doesNotMatch(output, /synthetic-value/);
  const { POST } = await import('../src/routes/api/credentials/+server.ts');
  const save = async (cli: string, identity: string) => {
    const executable = join(toolsDir, cli);
    writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const route = await POST({
      request: new Request('http://localhost/api/credentials', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          developerIdentity: identity,
          cliVariables: {
            folder: id,
            label: cli,
            children: false,
            executable,
            variables: [{ name: 'POND_AUTH', value: 'synthetic-value' }]
          }
        })
      })
    } as Parameters<typeof POST>[0]);
    return route.json();
  };
  assert.deepEqual(await save('streamtool', 'stale'), { ok: true });
  const settings = await save('pooltool', grant.identity);
  assert.equal(settings.connections.length, 3);
  assert.equal(JSON.stringify(settings).includes('synthetic-value'), false);
  const third = await open();
  assert.match(await request(third, 'pooltool'), /approved for this work session/);
  assert.match(await request(third, 'baytool'), /approved for this work session/);
  const run = () =>
    third.native!.command(
      'pondtool list "all projects" 2>&1 | head -20',
      third.native!.folder,
      'List projects',
      signal
    );
  const command = run();
  const approval = await review();
  assert.ok(approval.local?.repeat);
  assert.ok(answerPermit(approval.id, approval.code, true, undefined, undefined, 'session'));
  assert.ok(await command);
  assert.ok(await run());
  assert.equal(permitAsks().length, 0);
  writeFileSync(join(toolsDir, 'pondtool'), '#!/bin/sh\nexit 2\n# replaced');
  const changed = request(await open(), 'pondtool');
  const retry = await review();
  assert.ok(retry.local?.nativeCli);
  assert.ok(answerPermit(retry.id, retry.code, false));
  assert.doesNotMatch(await changed, /approved for this work session/);
});

test('explicit re-approval and retries send a fresh approval instead of a saved grant', async () => {
  const { developerApproval } = await import('../src/lib/chats/models.ts');
  const initial = {
    developer: { scope: 'folder' as const, identity: 'prior', connections: ['previous'] }
  };
  assert.deepEqual(developerApproval(initial, false), initial.developer);
  assert.equal(developerApproval(initial, true), true);
  assert.equal(developerApproval(initial, true, ['previous']), true);
  assert.equal(developerApproval({}, false), undefined);
});
