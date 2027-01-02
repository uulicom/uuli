import assert from 'node:assert/strict';
import { test, mock, afterEach } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import {
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  unlinkSync
} from 'node:fs';
import { useThrowawayHome } from './home.ts';
import { acpConnectionIssue } from '#lib/settings/words.ts';
import type { DriverHost } from '#lib/server/ai/chat-driver.ts';
import type { AgyTurn } from '#lib/server/ai/antigravity.ts';

const home = useThrowawayHome('acp-driver', { scan: true });
const homes = await import('#lib/server/homes.ts');
// No account, tool discovery, user files, real process or network is used.
mock.module('#lib/server/homes.ts', { exports: { ...homes, macDesktop: () => true } });
const { acpDriver: driver } = await import('#lib/server/ai/acp/acp-driver.ts');
const { brokerSession, windowsHelper } = await import('#lib/server/ai/acp/windows.ts');
function fixtureBridge() {
  const signal = new AbortController().signal;
  const session = brokerSession(signal);
  const id = crypto.randomUUID();
  const cwd = String.raw`C:\Temp\uuli-ai-abcdef\box`;
  return {
    session,
    id,
    token: 'private-bridge-token',
    helper: 'uuli.exe',
    server: {
      name: 'uuli-local',
      command: cwd + '\\uuli-acp-tools.exe',
      args: ['--uuli-acp-tools', id],
      env: []
    },
    cwd,
    close() {}
  };
}
function acpDriver(...args: Parameters<typeof driver>) {
  if (process.platform === 'win32' && !args[4]) {
    const bridge = fixtureBridge();
    void bridge.session.handle(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      new AbortController().signal
    );
    args[4] = bridge;
  }
  return driver(...args);
}
const { probe, prepare, connect } = await import('#lib/server/ai/acp/connect.ts');
const { asAgent, registrations, disconnect, spec, capabilities, verifyLaunch } =
  await import('#lib/server/ai/acp/registry.ts');
const { callEnv } = await import('#lib/server/agent-env.ts');
const { DriverSummary } = await import('#lib/server/ai/driver-summary.ts');
const { withHistory } = await import('#lib/server/diagnostics.ts');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { bundle } = await import('#lib/server/diagnostic-export.ts');
const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { callAi } = await import('#lib/server/ai/call.ts');
const { sealedAsk } = await import('./fake-cli.ts');
const { catalog, checkedChoice } = await import('#lib/server/chat-models.ts');
const { resolveWorker } = await import('#lib/server/workflows/spec.ts');
const { saveAskSettings, askTarget } = await import('#lib/server/ask-provider.ts');
const { POST } = await import('../src/routes/api/acp/+server.ts');
afterEach(() => useCliRunner(null));
type Frame = Record<string, unknown>;
const turn: AgyTurn = {
  cwd: home,
  agent: asAgent(crypto.randomUUID()),
  system: 'Answer briefly.',
  prompt: 'What color?',
  pictures: [],
  schema: null,
  ms: 1000,
  search: false,
  live: { url: 'http://127.0.0.1:1234/mcp/local', token: 'one-turn-secret' }
};
function mockServer(
  receive: (frame: Frame, reply: (r: Frame) => void, crash: () => void) => void,
  stallNew = false,
  failure?: { method: string; code: number },
  onSet?: (frame: Frame, reply: (r: Frame) => void) => void
) {
  const summary = new DriverSummary(),
    frames: Frame[] = [],
    events: Frame[] = [];
  const cancel = new AbortController();
  const host: DriverHost = {
    executable: 'example',
    env: {},
    signal: cancel.signal,
    emit(event) {
      events.push(event);
      summary.add(event);
    },
    start() {
      const stdout = new PassThrough();
      const reply = (data: Frame) =>
        stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
      const stdin = new Writable({
        write(chunk, _, done) {
          const frame = JSON.parse(String(chunk));
          frames.push(frame);
          queueMicrotask(() => {
            if (failure?.method === frame.method && failure)
              reply({
                id: frame.id,
                error: { code: failure.code, message: 'untrusted provider output' }
              });
            else if (frame.method === 'initialize')
              reply({
                id: frame.id,
                result: {
                  protocolVersion: 1,
                  agentInfo: { version: '2.0.1' },
                  agentCapabilities: {
                    mcpCapabilities: { http: true },
                    promptCapabilities: { image: true }
                  }
                }
              });
            else if (frame.method === 'session/new' && stallNew) return;
            else if (frame.method === 'session/new')
              reply({
                id: frame.id,
                result: {
                  sessionId: 's',
                  configOptions: [
                    {
                      id: 'which',
                      type: 'select',
                      category: 'model',
                      currentValue: 'one',
                      options: [{ value: 'one' }, { value: 'two' }]
                    }
                  ]
                }
              });
            else if (frame.method === 'session/set_config_option') {
              if (onSet) onSet(frame, reply);
              else reply({ id: frame.id, result: {} });
            } else receive(frame, reply, () => stdout.end());
          });
          done();
        }
      });
      return Object.assign(new EventEmitter(), { stdout, stdin }) as unknown as ReturnType<
        DriverHost['start']
      >;
    }
  };
  return { host, frames, events, summary, cancel };
}
const update = (u: Frame) => ({ method: 'session/update', params: { sessionId: 's', update: u } });
function success(frame: Frame, send: (r: Frame) => void) {
  assert.equal(frame.method, 'session/prompt');
  for (const text of ['gr', 'een'])
    send(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }));
  send(
    update({
      sessionUpdate: 'usage_update',
      cost: { amount: 0.0123, currency: 'USD' },
      used: 12,
      size: 512
    })
  );
  send({
    id: frame.id,
    result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } }
  });
}

test('ACP selects the live reasoning option after a model change and caches later session updates', async () => {
  const options = (level: string) => [
    {
      type: 'select',
      id: 'which',
      category: 'model',
      currentValue: 'two',
      options: [{ value: 'one' }, { value: 'two', name: 'Second' }]
    },
    {
      type: 'select',
      id: 'depth',
      category: 'thought_level',
      currentValue: level,
      options: [{ value: 'low' }, { value: 'deep' }]
    }
  ];
  const h = mockServer(
    (f, reply) => {
      const configOptions = options('deep');
      configOptions[0].options.push({ value: 'three', name: 'Third' });
      reply(update({ sessionUpdate: 'config_option_update', configOptions }));
      success(f, reply);
    },
    false,
    undefined,
    (f, reply) => {
      const value = (f.params as Frame).value;
      reply({ id: f.id, result: { configOptions: options(value === 'two' ? 'low' : 'deep') } });
    }
  );
  let saved: string[] = [];
  assert.equal(
    await acpDriver(turn, 'two', 'deep', undefined, undefined, undefined, async (data) => {
      saved = data.models;
    })(h.host),
    true
  );
  assert.deepEqual(
    h.frames.filter((f) => f.method === 'session/set_config_option').map((f) => f.params),
    [
      { sessionId: 's', configId: 'which', value: 'two' },
      { sessionId: 's', configId: 'depth', value: 'deep' }
    ]
  );
  assert.deepEqual(saved, ['one', 'two', 'three']);
  const blocked = mockServer(() => assert.fail());
  assert.equal(await acpDriver(turn, 'one', 'deep')(blocked.host), false);
  assert.ok(!blocked.frames.some((f) => f.method === 'session/prompt'));
});

test('registered ACP agents get single-turn guidance and a conditional Teams alternative', async () => {
  const h = mockServer(success);
  assert.equal(await acpDriver(turn)(h.host), true);
  const prompt = JSON.stringify(h.frames.find((f) => f.method === 'session/prompt')?.params);
  assert.match(prompt, /Do not launch native background subagents/);
  assert.match(prompt, /Work inline/);
  assert.match(prompt, /user requests delegation and spawn_worker is available/);
});

test('Windows ACP guidance accounts for an isolated login at each connection stage', () => {
  for (const issue of ['start', 'initialize', 'session', 'auth'] as const) {
    const message = acpConnectionIssue(issue, true);
    assert.match(message, /Windows sandbox/);
    assert.match(message, /saved login/);
    assert.doesNotMatch(message, /CLI|try again/);
  }
  assert.match(acpConnectionIssue('auth', false), /Sign in through its CLI/);
  for (const issue of ['review', 'private', 'verify', 'save'] as const)
    assert.equal(acpConnectionIssue(issue, true), acpConnectionIssue(issue, false));
});

test('all ACP agents distinguish initialization, authentication and session failures without returning provider text', async () => {
  for (const [method, code, issue] of [
    ['initialize', -32601, 'initialize'],
    ['session/new', -32000, 'auth'],
    ['session/new', -32603, 'session']
  ] as const) {
    const h = mockServer(() => assert.fail(), false, { method, code });
    const stages: string[] = [];
    assert.equal(
      await probe(
        home,
        () => assert.fail(),
        undefined,
        (stage) => stages.push(stage)
      )(h.host),
      false
    );
    assert.equal(stages.at(-1), issue);
    assert.equal(h.frames.length, method === 'initialize' ? 1 : 2);
  }
});

test('Muse discovery resolves native releases without ever running Meta’s launch scripts', async () => {
  const { museProgram } = await import('#lib/server/ai/acp/muse.ts');
  for (const [os, magic] of [
    ['darwin', 'cffaedfe'],
    ['linux', '7f454c46'],
    ['win32', '4d5a0000']
  ] as const) {
    const folder = realpathSync(mkdtempSync(join(home, 'Muse ')));
    const windows = os === 'win32';
    const launcher = join(folder, windows ? 'muse.cmd' : 'muse');
    const marker = join(folder, '.muse-version');
    const binary = join(folder, 'muse-bin-1.5.5-R11585.1' + (windows ? '.exe' : ''));
    writeFileSync(launcher, '#!/bin/sh\nexit 1', { mode: 0o700 });
    writeFileSync(binary, Buffer.from(magic, 'hex'), { mode: 0o700 });
    for (const bad of [
      '../other',
      '1.5.5-R11585.1/../other',
      '1.5.5-R11585.1\nsecond',
      '1'.repeat(80)
    ]) {
      writeFileSync(marker, bad);
      assert.equal(museProgram([folder], os), undefined);
    }
    writeFileSync(marker, '1.5.5-R11585.1\r\n');
    assert.equal(museProgram([folder], os), binary);
    writeFileSync(binary, '#!/bin/sh\nexit 1');
    assert.equal(museProgram([folder], os), undefined);
    const direct = join(folder, windows ? 'muse.exe' : 'muse');
    writeFileSync(direct, Buffer.from(magic, 'hex'), { mode: 0o700 });
    assert.equal(museProgram([folder], os), direct);
  }
});

test(
  'Muse uses an empty workspace and a read-only sign-in without loading user or project settings',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { acpLaunch } = await import('#lib/server/ai/acp/launch.ts');
    const { detectAcp, pinLaunch, acpCategory, sessionFolder } =
      await import('#lib/server/ai/acp/registry.ts');
    const { museWorkspace } = await import('#lib/server/ai/acp/muse.ts');
    const original = process.env.PATH;
    t.after(() => {
      process.env.PATH = original;
    });
    const folder = realpathSync(join(home, 'login'));
    const project = realpathSync(mkdtempSync(join(home, 'fictional-project-')));
    writeFileSync(join(project, '.mcp.json'), 'fictional project settings');
    const scratch = realpathSync(mkdtempSync(join(home, 'scratch-')));
    const config = join(folder, '.config/muse');
    mkdirSync(config, { recursive: true });
    const auth = join(config, 'auth.json');
    writeFileSync(auth, 'fictional login', { mode: 0o600 });
    writeFileSync(join(config, 'settings.json'), 'fictional user settings');
    const binary = join(folder, 'muse');
    writeFileSync(
      binary,
      Buffer.from(process.platform === 'darwin' ? 'cffaedfe' : '7f454c46', 'hex'),
      { mode: 0o700 }
    );
    process.env.PATH = folder;
    const spec = (await detectAcp()).find((p) => p.preset === 'muse')!;
    assert.equal(spec.name, 'Muse Code');
    assert.equal(spec.binary, binary);
    assert.deepEqual(spec.args, [
      'acp',
      '--no-session-log',
      '--disable-shell',
      '--disable-write',
      '--trust-workspace',
      '--contributor-mode',
      'off',
      '-c',
      'telemetry.enabled=false',
      '-c',
      'tools.web_search.mode="off"',
      '-c',
      'tools.web_fetch.enabled=false'
    ]);
    await assert.rejects(pinLaunch({ ...spec, args: ['acp'] }));
    const program = await pinLaunch(spec);
    assert.equal(acpCategory(program), 'acp-muse');
    const custom = await pinLaunch({ name: spec.name, binary, args: ['acp'] });
    assert.equal(acpCategory(custom), 'acp-other');
    assert.equal(sessionFolder(custom, scratch, project), project);
    const env = { HOME: folder };
    assert.ok(!acpLaunch(custom, scratch, env).prefix.join(' ').includes(auth));
    assert.equal(env.HOME, folder);
    const workspace = sessionFolder(program, scratch, project);
    assert.notEqual(workspace, project);
    assert.notEqual(workspace, scratch);
    assert.deepEqual(readdirSync(workspace), []);
    const isolated = museWorkspace(scratch, 'linux');
    assert.ok(isolated.startsWith(scratch + '/workspace-'));
    assert.deepEqual(readdirSync(isolated), []);
    const { prefix } = acpLaunch(program, scratch, env);
    assert.ok(env.HOME.startsWith(scratch + '/muse-'));
    const temporary = join(env.HOME, '.config/muse');
    assert.deepEqual(readdirSync(temporary), ['auth.json']);
    assert.equal(readlinkSync(join(temporary, 'auth.json')), auth);
    assert.ok(!prefix.join(' ').includes(project));
    if (process.platform === 'darwin') {
      assert.ok(prefix.includes('MUSE_AUTH=' + auth));
      const profile = prefix[prefix.indexOf('-p') + 1];
      assert.match(profile, /allow file-read\* file-write\* \(literal \(param "MUSE_AUTH"/);
      assert.match(profile, /MUSE_AUTH_DIR/);
    } else {
      assert.deepEqual(JSON.parse(prefix[prefix.indexOf(binary) + 1]), {
        reads: [binary],
        writeFiles: [auth]
      });
    }
    assert.throws(() => acpLaunch({ ...program, args: ['acp'] }, scratch, env));
    unlinkSync(auth);
    symlinkSync(join(config, 'settings.json'), auth);
    assert.throws(() => acpLaunch(program, scratch, env));
  }
);

test(
  'Mac Kiro uses a private home and grants only the verified preset its own database path',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { acpLaunch } = await import('#lib/server/ai/acp/launch.ts');
    const { pinLaunch, detectAcp } = await import('#lib/server/ai/acp/registry.ts');
    const login = join(home, 'login');
    assert.equal(process.env.HOME, login);
    const folder = realpathSync(login);
    const data = 'Library/Application Support/kiro-cli';
    mkdirSync(join(folder, data), { recursive: true });
    const db = join(folder, data, 'data.sqlite3');
    writeFileSync(db, 'fixture', { mode: 0o600 });
    const binary = join(folder, 'kiro-cli');
    writeFileSync(binary, 'fixture', { mode: 0o700 });
    const args = (await detectAcp()).find((x) => x.preset === 'kiro-cli')!.args;
    assert.deepEqual(args, ['acp', '--agent-engine', 'v2']);
    const custom = await pinLaunch({ name: 'Kiro', binary, args });
    const preset = { ...custom, preset: 'kiro-cli' as const };
    const scratch = realpathSync(mkdtempSync(join(home, 'scratch-')));
    const env = { HOME: folder };
    assert.ok(!acpLaunch(custom, scratch, env).prefix.includes('KIRO_DB=' + db));
    assert.equal(env.HOME, folder);
    assert.ok(
      !acpLaunch({ ...preset, args: ['acp'] }, scratch, env).prefix.includes('KIRO_DB=' + db)
    );
    assert.equal(env.HOME, folder);
    const { prefix } = acpLaunch(preset, scratch, env);
    assert.ok(env.HOME.startsWith(scratch + '/kiro-'));
    assert.equal(readlinkSync(join(env.HOME, data, 'data.sqlite3')), db);
    assert.ok(prefix.includes('KIRO_DB=' + db));
    const profile = prefix[prefix.indexOf('-p') + 1];
    assert.match(profile, /allow file-read\* file-write\* \(literal \(param "KIRO_DB"/);
    assert.match(profile, /KIRO_DB_DIR/);
    unlinkSync(db);
    symlinkSync(binary, db);
    assert.throws(() => acpLaunch(preset, scratch, env));
  }
);

test(
  'ACP presets allow OAuth token refresh only on verified user-owned credential files',
  { skip: process.platform === 'win32' },
  async () => {
    const { acpLaunch } = await import('#lib/server/ai/acp/launch.ts');
    const { pinLaunch } = await import('#lib/server/ai/acp/registry.ts');
    const folder = realpathSync(join(home, 'login'));
    const scratch = realpathSync(mkdtempSync(join(home, 'scratch-')));
    const geminiDir = join(folder, '.gemini');
    const codexDir = join(folder, '.codex');
    mkdirSync(geminiDir, { recursive: true });
    mkdirSync(codexDir, { recursive: true });
    const oauth = join(geminiDir, 'oauth_creds.json');
    const accounts = join(geminiDir, 'google_accounts.json');
    const codexAuth = join(codexDir, 'auth.json');
    const codexCfg = join(codexDir, 'config.toml');
    writeFileSync(oauth, '{"access_token":"old"}', { mode: 0o600 });
    writeFileSync(accounts, '{"active":"a@example.invalid"}', { mode: 0o600 });
    writeFileSync(codexAuth, '{"tok":"old"}', { mode: 0o600 });
    writeFileSync(codexCfg, 'model="fixture"', { mode: 0o600 });
    const binary = join(folder, 'acp-refresh-bin');
    writeFileSync(binary, 'fixture', { mode: 0o700 });
    const custom = await pinLaunch({ name: 'Custom', binary, args: ['acp'] });
    const gemini = { ...custom, preset: 'gemini' as const };
    const codex = { ...custom, preset: 'codex-acp' as const };

    // Custom agents never receive credential write access.
    assert.ok(!acpLaunch(custom, scratch, { HOME: folder }).prefix.join(' ').includes(oauth));
    assert.ok(!acpLaunch(custom, scratch, { HOME: folder }).prefix.join(' ').includes(codexAuth));

    const gemLaunch = acpLaunch(gemini, scratch, { HOME: folder });
    const codexLaunch = acpLaunch(codex, scratch, { HOME: folder });
    if (process.platform === 'darwin') {
      assert.ok(gemLaunch.prefix.includes('REFRESH0=' + oauth));
      const gemProfile = gemLaunch.prefix[gemLaunch.prefix.indexOf('-p') + 1];
      assert.match(gemProfile, /allow file-read\* file-write\* \(literal \(param "REFRESH0"/);
      assert.ok(gemLaunch.prefix.includes('READ1=' + accounts));
      assert.doesNotMatch(gemProfile, /file-write.*READ1/);
      assert.ok(codexLaunch.prefix.includes('REFRESH0=' + codexAuth));
    } else {
      assert.deepEqual(JSON.parse(gemLaunch.prefix[gemLaunch.prefix.indexOf(binary) + 1]), {
        reads: [binary, accounts],
        writeFiles: [oauth]
      });
      assert.deepEqual(JSON.parse(codexLaunch.prefix[codexLaunch.prefix.indexOf(binary) + 1]), {
        reads: [binary],
        writeFiles: [codexAuth]
      });
    }

    // A symlinked credential file is ignored and never granted refresh write access.
    unlinkSync(oauth);
    symlinkSync(accounts, oauth);
    assert.ok(!acpLaunch(gemini, scratch, { HOME: folder }).prefix.join(' ').includes('REFRESH0='));
    // A group-writable credential file is also ignored.
    const { chmodSync } = await import('node:fs');
    chmodSync(codexAuth, 0o620);
    assert.ok(!acpLaunch(codex, scratch, { HOME: folder }).prefix.join(' ').includes('REFRESH0='));
  }
);

test(
  'Mac ACP sandbox persists SQLite and atomic JSON OAuth refreshes while blocking sibling files',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { spawnSync } = await import('node:child_process');
    const { DatabaseSync } = await import('node:sqlite');
    const { acpLaunch } = await import('#lib/server/ai/acp/launch.ts');
    const { pinLaunch } = await import('#lib/server/ai/acp/registry.ts');
    const folder = realpathSync(join(home, 'login'));
    const scratch = realpathSync(mkdtempSync(join(home, 'scratch-')));
    const node = realpathSync(process.execPath);

    // 1. Kiro SQLite refresh (rollback + WAL) through symlinked DB, sibling file blocked.
    const kiroData = 'Library/Application Support/kiro-cli';
    const kiroDir = join(folder, kiroData);
    mkdirSync(kiroDir, { recursive: true });
    const kiroDb = join(kiroDir, 'data.sqlite3');
    const kiroSibling = join(kiroDir, 'bunfig.toml');
    const { chmodSync, rmSync } = await import('node:fs');
    rmSync(kiroDb, { force: true });
    writeFileSync(kiroSibling, 'private', { mode: 0o600 });
    const initDb = new DatabaseSync(kiroDb);
    initDb.exec("create table tok (v text); insert into tok values ('old');");
    initDb.close();
    chmodSync(kiroDb, 0o600);
    const kiroPin = await pinLaunch({
      name: 'Kiro',
      binary: node,
      args: ['acp', '--agent-engine', 'v2']
    });
    const kiroEnv: NodeJS.ProcessEnv = { HOME: folder };
    const kiroLaunch = acpLaunch({ ...kiroPin, preset: 'kiro-cli' }, scratch, kiroEnv);
    const kiroBox = kiroLaunch.prefix.slice(0, kiroLaunch.prefix.indexOf(node));
    const linkDb = join(kiroEnv.HOME!, kiroData, 'data.sqlite3');
    const kiroRun = spawnSync(
      kiroLaunch.file,
      [
        ...kiroBox,
        node,
        '-e',
        `const { DatabaseSync } = require('node:sqlite');
         const fs = require('node:fs');
         const d = new DatabaseSync(${JSON.stringify(linkDb)});
         d.exec("update tok set v = 'refreshed-1'");
         d.exec("pragma journal_mode = WAL; update tok set v = 'refreshed-wal'");
         const v = d.prepare('select v from tok').get().v;
         d.close();
         let denied = false;
         try { fs.readFileSync(${JSON.stringify(kiroSibling)}); } catch { denied = true; }
         console.log(JSON.stringify({ v, denied }));`
      ],
      { env: kiroEnv, cwd: scratch, encoding: 'utf8' }
    );
    assert.equal(kiroRun.status, 0, kiroRun.stderr);
    assert.deepEqual(JSON.parse(kiroRun.stdout.trim()), { v: 'refreshed-wal', denied: true });

    // 2. Codex ACP atomic JSON rename refresh, sibling config.toml blocked.
    const codexDir = join(folder, '.codex');
    mkdirSync(codexDir, { recursive: true });
    const codexAuth = join(codexDir, 'auth.json');
    const codexCfg = join(codexDir, 'config.toml');
    rmSync(codexAuth, { force: true });
    writeFileSync(codexAuth, '{"tok":"old"}', { mode: 0o600 });
    writeFileSync(codexCfg, 'private', { mode: 0o600 });
    const codexPin = await pinLaunch({ name: 'Codex ACP', binary: node, args: [] });
    const codexEnv: NodeJS.ProcessEnv = { HOME: folder };
    const codexLaunch = acpLaunch({ ...codexPin, preset: 'codex-acp' }, scratch, codexEnv);
    const codexBox = codexLaunch.prefix.slice(0, codexLaunch.prefix.indexOf(node));
    const codexRun = spawnSync(
      codexLaunch.file,
      [
        ...codexBox,
        node,
        '-e',
        `const fs = require('node:fs');
         const tmp = ${JSON.stringify(join(codexDir, '.auth-fresh99'))};
         fs.writeFileSync(tmp, '{"tok":"new"}');
         fs.renameSync(tmp, ${JSON.stringify(codexAuth)});
         let denied = false;
         try { fs.writeFileSync(${JSON.stringify(codexCfg)}, 'x'); } catch { denied = true; }
         console.log(JSON.stringify({ tok: JSON.parse(fs.readFileSync(${JSON.stringify(codexAuth)}, 'utf8')).tok, denied }));`
      ],
      { env: codexEnv, cwd: scratch, encoding: 'utf8' }
    );
    assert.equal(codexRun.status, 0, codexRun.stderr);
    assert.deepEqual(JSON.parse(codexRun.stdout.trim()), { tok: 'new', denied: true });
  }
);

test('prompt-free probe and legacy catalogs accept only bounded identifiers', async () => {
  const h = mockServer(() => assert.fail());
  let version = '';
  assert.ok(await probe(home, (info) => (version = info.version))(h.host));
  assert.equal(version, '2.0.1');
  assert.deepEqual(
    h.frames.map((f) => f.method),
    ['initialize', 'session/new']
  );
  assert.deepEqual(h.frames[1].params, { cwd: home, mcpServers: [] });
  assert.deepEqual(
    capabilities(
      { version: 'private body' },
      {},
      {
        models: {
          currentModelId: 'cat',
          availableModels: [{ modelId: 'cat' }, { modelId: 'pass phrase' }]
        }
      }
    ),
    { current: 'cat', models: ['cat'], images: false, http: false, version: '' }
  );
});
test('a permission is scoped to the exact observed Uuli tool and can never allow a native command', async () => {
  for (const variant of ['matching', 'changed', 'native', 'other']) {
    const tool = {
      toolCallId: 'x',
      name: variant === 'native' ? 'run_command' : 'call_mcp_tool',
      rawInput: {
        ServerName: variant === 'other' ? 'unknown' : 'uuli-local',
        ToolName: 'read_file',
        Arguments: { path: 'fixture-private' }
      }
    };
    let id: unknown;
    const h = mockServer((frame, send) => {
      if (frame.method === 'session/prompt') {
        id = frame.id;
        send(update({ sessionUpdate: 'tool_call', ...tool }));
        send({
          method: 'session/request_permission',
          id: 'request',
          params: {
            sessionId: 's',
            toolCall: variant === 'changed' ? { ...tool, rawInput: {} } : tool,
            options: [
              { kind: 'allow_always', optionId: 'forever' },
              { kind: 'allow_once', optionId: 'once' }
            ]
          }
        });
      } else {
        assert.deepEqual(frame.result, {
          outcome:
            variant === 'matching'
              ? { outcome: 'selected', optionId: 'once' }
              : { outcome: 'cancelled' }
        });
        send(
          update({
            sessionUpdate: 'tool_call_update',
            ...tool,
            status: 'completed',
            rawOutput: 'secret receipt'
          })
        );
        success({ id, method: 'session/prompt' }, send);
      }
    });
    assert.equal(await acpDriver(turn, 'two')(h.host), true);
    assert.deepEqual(h.frames[2].params, { sessionId: 's', configId: 'which', value: 'two' });
    assert.doesNotMatch(h.summary.stdout(), /secret|fixture-private/);
    assert.match(h.summary.stdout(), /green/);
    assert.equal(h.events.filter((e) => JSON.stringify(e).includes('text_delta')).length, 2);
  }
});
test('Stop cancels the correct session, a crash discards the process, and retry has a fresh handshake', async () => {
  const stopped = mockServer((f) => {
    if (f.method === 'session/prompt') stopped.cancel.abort();
  });
  assert.equal(await acpDriver(turn)(stopped.host), false);
  assert.deepEqual(stopped.frames.at(-1)?.params, { sessionId: 's' });
  assert.equal(stopped.frames.at(-1)?.method, 'session/cancel');
  const crashed = mockServer((_, __, crash) => crash());
  assert.equal(await acpDriver(turn)(crashed.host), false);
  const retry = mockServer(success);
  assert.ok(await acpDriver(turn)(retry.host));
  assert.equal(retry.frames[0].method, 'initialize');
  const stale = mockServer(() => assert.fail());
  assert.equal(await acpDriver(turn, 'missing')(stale.host), false);
  assert.equal(stale.frames.length, 2);
});
test('review cannot come from a repo, command line text or a foreign request', async () => {
  assert.equal(
    spec.safeParse({ name: 'Agent', binary: './example', args: ['acp'] }).success,
    false
  );
  const binary = process.execPath;
  for (const args of [['--api-key=private'], ['token', 'password'], 'acp --args']) {
    assert.equal(spec.safeParse({ name: 'Agent', binary, args }).success, false);
  }
  await assert.rejects(
    POST({ request: new Request('http://localhost/api/acp', { method: 'POST', body: '{}' }) }),
    { status: 403 }
  );
  await assert.rejects(connect(crypto.randomUUID(), new AbortController().signal));
  process.env.OPENAI_API_KEY = 'fixture-private';
  try {
    assert.doesNotMatch(
      JSON.stringify(callEnv(turn.agent, '/usr/bin')),
      /fixture-private|OPENAI_API_KEY/
    );
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});
test(
  'confirmed registration, model selection, handoff, HUD and a real chat ledger with a mock ACP server',
  { skip: process.platform === 'win32' },
  async (t) => {
    const diagnostics = openHistory(join(home, 'traces'));
    t.after(() => diagnostics.close());
    const mem = await memory();
    await mem.setSetting('access', {
      aiReadsText: true,
      agent: { cli: 'claude' },
      folders: [],
      sources: {}
    });
    const path = join(home, 'fake-agent');
    writeFileSync(path, 'fixture', { mode: 0o700 });
    const review = await prepare({
      name: 'Fixture agent',
      binary: path,
      args: ['acp'],
      badge: 'FA'
    });
    assert.deepEqual(await registrations(), []);
    let starts = 0;
    useCliRunner(async (run) => {
      const [entry] = await mem.egress({ limit: 1 });
      assert.equal(entry.ok, null);
      assert.equal(entry.to, starts ? 'acp' : 'login:acp');
      starts++;
      const h = mockServer(success);
      const ok = await run.driver!(h.host);
      return { code: ok ? 0 : 1, stdout: h.summary.stdout(), stderr: '', timedOut: false };
    });
    const signal = new AbortController().signal;
    await withHistory(diagnostics, () => connect(review.token, signal));
    await assert.rejects(connect(review.token, signal));
    assert.equal(starts, 1);
    const [registered] = await registrations();
    const profile = (await catalog()).profiles.find((p) => p.cli === 'acp')!;
    assert.equal(profile.label, 'Fixture agent');
    assert.equal(profile.chatOnly, false);
    assert.deepEqual(
      profile.models.map((m) => m.id),
      ['one', 'two']
    );
    const choice = { profile: profile.id, override: { model: 'two', effort: '' } };
    assert.deepEqual(await checkedChoice(choice, 'worker'), choice);
    assert.ok(resolveWorker({ provider: 'acp', model: 'two' }, [profile], [], false).agentId);
    assert.ok(
      resolveWorker({ provider: 'acp' }, [{ ...profile, chatOnly: true }], [], false).problem
    );
    assert.equal(await saveAskSettings(profile.id, ''), true);
    const agent = asAgent(registered.id);
    assert.deepEqual((await askTarget())?.agent, agent);
    const response = await withHistory(diagnostics, async () =>
      callAi({
        ...(await sealedAsk('chat', 'Brief', 'What color?')),
        agent,
        model: 'two',
        ms: 2500
      })
    );
    assert.ok(response.ok);
    assert.equal(starts, 2);
    const [row] = await mem.egress({ limit: 1 });
    assert.equal(row.tokens, 12);
    assert.equal(row.costUsd, 0.0123);
    assert.equal(typeof row.ms, 'number');
    assert.doesNotMatch(JSON.stringify(row), /Fixture agent|What color|green|fake-agent/);
    useCliRunner(async (run) => {
      const h = mockServer(success, false, { method: 'session/new', code: -32000 });
      const ok = await run.driver!(h.host);
      return { code: ok ? 0 : 1, stdout: h.summary.stdout(), stderr: '', timedOut: false };
    });
    const again = await prepare(registered.id);
    await assert.rejects(withHistory(diagnostics, () => connect(again.token, signal)));
    const rows = diagnostics.read(0);
    assert.ok(
      rows.some(
        (r) =>
          r.event === 'acp.failure' &&
          'agent' in r.data &&
          r.data.agent === 'acp-other' &&
          'reason' in r.data &&
          r.data.reason === 'auth'
      )
    );
    assert.ok(
      rows.some(
        (r) => r.event === 'provider.action' && 'provider' in r.data && r.data.provider === 'acp'
      )
    );
    assert.ok(
      rows.some((r) => r.event === 'ai.ended' && 'provider' in r.data && r.data.provider === 'acp')
    );
    const exported = unzipSync(
      (await bundle(diagnostics, { action: 'export', range: 'day' }))!.bytes
    );
    for (const value of [
      JSON.stringify(rows),
      ...Object.values(exported).map((x) => strFromU8(x))
    ]) {
      for (const secret of [
        'Fixture agent',
        path,
        'What color?',
        'untrusted provider output',
        again.token,
        review.token,
        registered.id
      ])
        assert.ok(!value.includes(secret));
    }
    writeFileSync(path, 'changed');
    await assert.rejects(verifyLaunch(registered));
    await disconnect(registered.id);
    assert.deepEqual(await registrations(), []);
    await assert.rejects(askTarget());
  }
);

test('Windows session/new offers only the stdio helper, never a bearer, and rechecks each tool handshake', async () => {
  const { managedTools } = await import('#lib/server/ai/acp/registry.ts');
  const detected = { http: true, current: '', models: [], images: false, version: '' };
  assert.equal(managedTools(detected, 'win32'), false);
  assert.equal(managedTools({ ...detected, http: false, stdio: true }, 'win32'), true);
  assert.equal(windowsHelper('helper.exe'), undefined);
  const bridge = fixtureBridge();
  const unavailable = mockServer(() => assert.fail());
  assert.equal(
    await driver(turn, undefined, undefined, () => true, bridge)(unavailable.host),
    false
  );
  assert.equal(unavailable.frames.length, 2);
  const probeServer = mockServer(() => assert.fail());
  let stdio = false;
  const signal = new AbortController().signal;
  const request = (id: number, method: string) => ({ jsonrpc: '2.0', id, method });
  assert.deepEqual(await bridge.session.handle(request(1, 'tools/list'), signal), {
    jsonrpc: '2.0',
    id: 1,
    result: { tools: [] }
  });
  assert.ok(
    await bridge.session.handle(request(2, 'tools/call'), signal).then((m) => m && 'error' in m)
  );
  assert.ok(
    await probe(
      home,
      (info) => {
        stdio = !!info.stdio;
      },
      bridge
    )(probeServer.host)
  );
  assert.ok(stdio);
  const h = mockServer(success);
  assert.ok(await driver(turn, 'two', undefined, () => true, bridge)(h.host));
  assert.deepEqual(h.frames[1].params, { cwd: bridge.cwd, mcpServers: [bridge.server] });
  assert.doesNotMatch(
    JSON.stringify(h.frames),
    /one-turn-secret|private-bridge-token|127\.0\.0\.1|Authorization/
  );
});
test('Windows bridge forwards only tool methods in the active prompt and rejects stale, duplicate and unsupported requests', async () => {
  const lifetime = new AbortController(),
    connection = new AbortController();
  const sent: Request[] = [];
  const session = brokerSession(lifetime.signal, turn.live, async (request) => {
    sent.push(request);
    const body = await request.json();
    assert.equal(request.headers.get('authorization'), 'Bearer one-turn-secret');
    assert.deepEqual(body.params, { name: 'read_file', arguments: { path: 'some-file' } });
    return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [] } });
  });
  const request = (method: string) =>
    session.handle(
      {
        jsonrpc: '2.0',
        id: 'fixture',
        method,
        params: {
          name: 'read_file',
          arguments: { path: 'some-file' },
          _meta: { progressToken: 'secret' },
          authorization: 'not allowed'
        }
      },
      connection.signal
    );
  for (const method of ['initialize', 'ping'])
    assert.ok(await request(method).then((m) => m && 'result' in m));
  for (const method of ['resources/list', 'prompts/list', 'tools/call'])
    assert.ok(await request(method).then((m) => m && 'error' in m));
  assert.equal(sent.length, 0);
  session.prompt(true);
  const pending = request('tools/call');
  assert.ok(session.pending);
  assert.ok(await request('tools/call').then((m) => m && 'error' in m));
  assert.deepEqual(await pending, { jsonrpc: '2.0', id: 'fixture', result: { content: [] } });
  assert.ok(!session.pending);
  session.prompt(false);
  assert.ok(await request('tools/call').then((m) => m && 'error' in m));
  session.prompt(true);
  lifetime.abort();
  assert.equal(await request('tools/call'), undefined);
  assert.equal(sent.length, 1);
});
test('Windows bridge lists the open turn’s actual MCP tools and fails after revocation', async () => {
  const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
  const { handleLocalMcp } = await import('#lib/server/live/server.ts');
  const { agent } = turn;
  const access = {
    agent,
    aiReadsText: true,
    liveReads: true,
    agentOwnSetup: false,
    sources: {},
    folders: []
  };
  await (await memory()).setSetting('access', access);
  const open = openTurn({ agent, access, firstLine: 1, now: new Date() })!;
  const signal = new AbortController().signal;
  const session = brokerSession(signal, { url: turn.live!.url, token: open.token }, handleLocalMcp);
  const list = () => session.handle({ id: 1, jsonrpc: '2.0', method: 'tools/list' }, signal);
  try {
    const reply = JSON.stringify(await list());
    assert.match(reply, /"tools":\[\{/);
    assert.ok(!reply.includes(open.token));
    assert.ok(session.ready);
  } finally {
    closeTurn(open);
  }
  assert.ok(await list().then((m) => m && 'error' in m));
});

test('a Windows provider stuck starting its stdio child never receives the prompt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host, frames } = mockServer(() => assert.fail(), true);
  const bridge = fixtureBridge();
  const trial = probe(home, () => assert.fail(), bridge)(host);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(
    frames.map((x) => x.method),
    ['initialize', 'session/new']
  );
  t.mock.timers.tick(20_001);
  assert.equal(await trial, false);
  assert.equal(bridge.session.ready, false);
  assert.equal(frames.length, 2);
});

test('completed ACP and Antigravity chat replies recover Markdown and ignore pre-tool narration while rejecting fragments', async () => {
  const { agyAnswer } = await import('#lib/server/ai/antigravity.ts');
  async function run(
    text: string,
    opts: {
      cli?: 'acp' | 'agy';
      strict?: boolean;
      stop?: string;
      tool?: boolean;
      toolOnlyAfterText?: boolean;
      prior?: boolean;
      sameMessageId?: boolean;
    } = {}
  ) {
    const h = mockServer((frame, send) => {
      if (frame.method === 'session/set_mode' || frame.method === 'session/close')
        return send({ id: frame.id, result: {} });
      if (opts.prior)
        send(
          update({
            sessionUpdate: 'agent_message_chunk',
            ...(opts.sameMessageId ? {} : { messageId: 'first' }),
            content: { type: 'text', text: 'Checking files now...' }
          })
        );
      if (opts.tool) {
        send(update({ sessionUpdate: 'tool_call', toolCallId: 'tool', status: 'in_progress' }));
        send(
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed' })
        );
      }
      if (!opts.toolOnlyAfterText) {
        for (const part of [text.slice(0, 3), text.slice(3)])
          send(
            update({
              sessionUpdate: 'agent_message_chunk',
              ...(opts.sameMessageId ? {} : { messageId: 'last' }),
              content: { type: 'text', text: part }
            })
          );
      }
      send({ id: frame.id, result: { stopReason: opts.stop ?? 'end_turn' } });
    });
    const base = opts.cli === 'agy' ? { ...turn, agent: { cli: 'agy' as const } } : turn;
    await acpDriver({ ...base, schema: '{}', acpChatReply: !opts.strict })(h.host);
    return agyAnswer(h.summary.stdout(), true);
  }
  assert.deepEqual(await run('Hello there.'), {
    ok: true,
    value: { answer: 'Hello there.', sources: [] }
  });
  const value = { answer: 'Hi', sources: [1], permissions: [] };
  assert.deepEqual(await run('```json\n' + JSON.stringify(value) + '\n```'), { ok: true, value });

  // Antigravity technical review in Markdown with code fences and braces after tool calls.
  const review =
    '## Technical Review\n\nLooks solid.\n\n```json\n{"enabled": true}\n```\n\nShip it.';
  assert.deepEqual(await run(review, { cli: 'agy', tool: true, prior: true }), {
    ok: true,
    value: { answer: review, sources: [] }
  });

  // Pre-tool commentary without a messageId rotation never corrupts the final JSON reply.
  assert.deepEqual(
    await run(JSON.stringify(value), {
      cli: 'agy',
      tool: true,
      prior: true,
      sameMessageId: true
    }),
    { ok: true, value }
  );

  // Pre-tool commentary followed by a tool call and no final reply must still fail.
  assert.equal(
    (await run('', { cli: 'agy', prior: true, tool: true, toolOnlyAfterText: true })).ok,
    false
  );

  for (const opts of [{ strict: true }, { stop: 'cancelled' }, { stop: 'max_tokens' }])
    assert.equal((await run('Hello there.', opts)).ok, false);
  for (const text of [
    '',
    '{"answer":"unfinished',
    '```json\ninvalid\n```',
    '[1,',
    'Progress {"answer":'
  ])
    assert.equal((await run(text)).ok, false);
});

test(
  'Antigravity Auto binds the sandbox to one checkout and recovers after reject_once',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { activateWorkerPermissions, envelopePermissions } =
      await import('#lib/server/live/worker-grants.ts');
    const { acpArgs } = await import('#lib/server/ai/agy-acp.ts');
    const folder = realpathSync(mkdtempSync(join(home, 'worker-')));
    const source = realpathSync(home);
    const workerSession = {
      id: crypto.randomUUID(),
      chat: 'worker',
      folder,
      worktree: { folder, source, branch: 'uuli/team/worker' }
    } as import('#lib/server/live/session.ts').Session;
    const grant = envelopePermissions('parent', [], {
      version: 1,
      posture: 'auto_worktree',
      approvedProviders: [],
      maxConcurrency: 1,
      allowLocalPreviews: false,
      project: { path: source, baseBranch: 'main' }
    });
    const release = activateWorkerPermissions(
      workerSession,
      grant,
      new AbortController().signal,
      'auto'
    );
    assert.ok(release);
    t.after(release);
    const file = join(folder, 'existing');
    writeFileSync(file, 'text');
    mkdirSync(join(folder, 'sub'));
    symlinkSync(source, join(folder, 'out'));
    symlinkSync(join(source, 'missing'), join(folder, 'broken'));
    const calls = [
      ['read_file', { Path: file }, true],
      ['write_file', { Path: join(folder, 'new', 'deep', 'x') }, true],
      ['edit_file', { Path: file }, true],
      ['read_file', { Path: source }, false],
      ['write_file', { Path: join(folder, 'out', 'child') }, false],
      ['edit_file', { Path: join(folder, 'broken', 'child') }, false],
      ['run_command', { CommandLine: 'git push' }, false],
      ['run_command', { CommandLine: 'node -v', Cwd: join(folder, 'sub') }, true],
      ['run_command', { CommandLine: 'npm test' }, true]
    ] as const;
    let prompt: unknown;
    let index = 0;
    function next(send: (r: Frame) => void) {
      if (index === calls.length) return success({ method: 'session/prompt', id: prompt }, send);
      const [name, rawInput] = calls[index];
      const toolCall = { name, rawInput, toolCallId: 'call' + index };
      send(update({ sessionUpdate: 'tool_call', ...toolCall }));
      send({
        method: 'session/request_permission',
        id: 'permit' + index,
        params: {
          sessionId: 's',
          toolCall,
          options: [
            { kind: 'reject_once', optionId: 'no' },
            { kind: 'allow_once', optionId: 'yes' }
          ]
        }
      });
    }
    const h = mockServer((frame, send) => {
      if (frame.method === 'session/set_mode' || frame.method === 'session/close')
        return send({ id: frame.id, result: {} });
      if (frame.method === 'session/prompt') {
        prompt = frame.id;
        return next(send);
      }
      const ok = calls[index][2];
      assert.deepEqual(
        frame.result,
        { outcome: { outcome: 'selected', optionId: ok ? 'yes' : 'no' } },
        String(index)
      );
      send(
        update({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call' + index,
          status: ok ? 'completed' : 'failed'
        })
      );
      index++;
      next(send);
    });
    const agy: AgyTurn = { ...turn, agent: { cli: 'agy' }, workerSession };
    assert.ok(acpArgs(agy).includes('--sandbox'));
    assert.ok(await driver(agy)(h.host));
    assert.equal(index, calls.length);
    assert.equal((h.frames.find((f) => f.method === 'session/new')!.params as Frame).cwd, folder);
    assert.match(h.summary.stdout(), /green/);
  }
);

test('ACP protocol tolerates CRLF, blank lines and bounded startup banners before the first frame', async () => {
  const { isAuthError } = await import('#lib/server/ai/acp/acp-protocol.ts');
  assert.equal(isAuthError({ code: -32000, message: 'err' }), true);
  assert.equal(
    isAuthError({ code: -32603, message: 'Authentication required: not logged in' }),
    true
  );
  assert.equal(isAuthError({ code: -32603, message: 'Invalid API key provided' }), true);
  assert.equal(isAuthError({ code: -32603, message: 'Internal server error' }), false);

  const summary = new DriverSummary();
  const host: DriverHost = {
    executable: 'noisy',
    env: {},
    signal: new AbortController().signal,
    emit: (e) => summary.add(e),
    start() {
      const stdout = new PassThrough();
      let sentBanner = false;
      const send = (d: Frame) => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...d }) + '\r\n');
      const stdin = new Writable({
        write(chunk, _, done) {
          const frame = JSON.parse(String(chunk));
          queueMicrotask(() => {
            if (!sentBanner) {
              sentBanner = true;
              stdout.write('dotenv: loaded local config\r\n\nExperimentalWarning: test\n');
            }
            if (frame.method === 'initialize')
              send({
                id: frame.id,
                result: {
                  protocolVersion: 1,
                  agentCapabilities: { mcpCapabilities: { http: true } }
                }
              });
            else if (frame.method === 'session/new')
              send({ id: frame.id, result: { sessionId: 's' } });
            else {
              stdout.write('\r\n');
              success(frame, send);
            }
          });
          done();
        }
      });
      return Object.assign(new EventEmitter(), { stdout, stdin }) as unknown as ReturnType<
        DriverHost['start']
      >;
    }
  };
  assert.equal(await acpDriver(turn)(host), true);
  assert.match(summary.stdout(), /green/);
});

test('ACP MCP permissions accept alternate uuli-local tool naming and permission-first calls while denying non-Uuli tools', async () => {
  const { uuliMcpToolName } = await import('#lib/server/ai/acp/acp-driver.ts');
  for (const name of [
    'mcp__uuli-local__read_file',
    'mcp__uuli_local__read_file',
    'uuli-local/read_file',
    'uuli-local:read_file',
    'uuli-local__read_file'
  ]) {
    assert.equal(uuliMcpToolName({ name, rawInput: { path: 'a' } }, 'acp'), 'read_file');
  }
  for (const bad of ['uuli-local/not_a_live_tool', 'other/read_file', 'run_command']) {
    assert.equal(uuliMcpToolName({ name: bad, rawInput: {} }, 'acp'), null);
  }

  for (const [name, optionKind, expectApproved] of [
    ['uuli-local/read_file', 'allow_once', true],
    ['uuli-local:read_file', 'allow_once', true],
    ['uuli-local:read_file', 'allow_always', false],
    ['mcp__uuli_local__read_file', 'allow_once', true],
    ['other-server/read_file', 'allow_once', false],
    ['run_command', 'allow_always', false]
  ] as const) {
    let promptId: unknown;
    const h = mockServer((frame, send) => {
      if (frame.method === 'session/prompt') {
        promptId = frame.id;
        // Send session/request_permission without a preceding tool_call notification.
        send({
          method: 'session/request_permission',
          id: 'req-1',
          params: {
            sessionId: 's',
            toolCall: { toolCallId: 'tc-1', name, rawInput: { path: 'notes.md' } },
            options: [{ kind: optionKind, optionId: 'yes-1' }]
          }
        });
      } else {
        assert.deepEqual(frame.result, {
          outcome: expectApproved
            ? { outcome: 'selected', optionId: 'yes-1' }
            : { outcome: 'cancelled' }
        });
        send(
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' })
        );
        success({ id: promptId, method: 'session/prompt' }, send);
      }
    });
    assert.equal(await acpDriver(turn)(h.host), true);
  }
});

test(
  'POSIX stdio MCP bridge forwards gated tools over a private Unix socket and isolates sandbox rules',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { spawn } = await import('node:child_process');
    const { existsSync } = await import('node:fs');
    const { posixStdioBridge, httpProbeServer } =
      await import('#lib/server/ai/acp/stdio-bridge.ts');
    const { managedTools, pinLaunch } = await import('#lib/server/ai/acp/registry.ts');
    const { acpLaunch } = await import('#lib/server/ai/acp/launch.ts');

    assert.equal(
      managedTools(
        { http: false, stdio: true, current: '', models: [], images: false, version: '' },
        'darwin'
      ),
      true
    );
    assert.equal(
      managedTools(
        { http: false, stdio: true, current: '', models: [], images: false, version: '' },
        'linux'
      ),
      true
    );

    // providerTemp uses a PID prefix outside the Node test sandbox on Mac.
    const scratch = realpathSync(mkdtempSync(join(home, 'uuli-ai-v1_' + process.pid + '_')));
    const ac = new AbortController();
    const sent: string[] = [];
    const bridge = await posixStdioBridge(scratch, ac.signal, turn.live, async (request) => {
      const body = (await request.json()) as { id: number; method: string; params: Frame };
      sent.push(body.method);
      assert.equal(request.headers.get('authorization'), 'Bearer one-turn-secret');
      if (body.method === 'tools/list')
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: { tools: [{ name: 'read_file' }] }
        });
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [] } });
    });
    t.after(() => {
      bridge.close();
      ac.abort();
    });

    // Sandbox allows the helper only when the POSIX bridge is attached.
    const bin = join(home, 'stdio-agent');
    writeFileSync(bin, 'fixture', { mode: 0o700 });
    const prog = await pinLaunch({ name: 'Stdio Agent', binary: bin, args: ['acp'] });
    const withoutBridge = acpLaunch(prog, scratch, { HOME: home });
    assert.ok(!withoutBridge.prefix.join(' ').includes('stdio-helper.mjs'));
    const withBridge = acpLaunch(prog, scratch, { HOME: home }, bridge);
    assert.ok(withBridge.prefix.join(' ').includes('stdio-helper.mjs'));

    // Exercise the actual stdio-helper.mjs over the Unix socket (under real sandbox-exec on macOS).
    const helper =
      process.platform === 'darwin'
        ? spawn(
            withBridge.file,
            [
              ...withBridge.prefix.slice(0, withBridge.prefix.indexOf(prog.binary)),
              bridge.server.command,
              ...bridge.server.args
            ],
            { stdio: ['pipe', 'pipe', 'pipe'] }
          )
        : spawn(bridge.server.command, bridge.server.args, {
            stdio: ['pipe', 'pipe', 'pipe']
          });
    t.after(() => helper.kill());
    const readReply = () =>
      new Promise<Frame>((resolve, reject) => {
        let buf = '';
        const onData = (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          const idx = buf.indexOf('\n');
          if (idx >= 0) {
            helper.stdout.off('data', onData);
            resolve(JSON.parse(buf.slice(0, idx)));
          }
        };
        helper.stdout.on('data', onData);
        helper.once('exit', () => reject(new Error('helper exited early')));
      });

    helper.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' }
      }) + '\n'
    );
    const initReply = await readReply();
    assert.equal(initReply.id, 1);
    assert.equal(existsSync(join(bridge.socketDir ?? scratch, 'm.tok')), false);

    helper.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n'
    );
    const listReply = await readReply();
    assert.deepEqual((listReply.result as Frame).tools, [{ name: 'read_file' }]);
    assert.equal(bridge.session.ready, true);

    bridge.session.prompt(true);
    helper.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'read_file', arguments: { path: 'x' } }
      }) + '\n'
    );
    const callReply = await readReply();
    assert.equal(callReply.id, 3);
    assert.deepEqual(sent, ['tools/list', 'tools/call']);

    // Verify ephemeral HTTP probe server confirms tools/list and rejects missing auth.
    const httpProbe = await httpProbeServer(ac.signal);
    t.after(() => httpProbe.close());
    const unauth = await fetch(httpProbe.server.url, { method: 'POST', body: '{}' });
    assert.equal(unauth.status, 401);
    const okList = await fetch(httpProbe.server.url, {
      method: 'POST',
      headers: {
        authorization: httpProbe.server.headers[0].value,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    });
    assert.equal(okList.status, 200);
    assert.equal(httpProbe.ready, true);
  }
);

test(
  'updated ACP binary can be re-verified in place without deleting the registration',
  { skip: process.platform === 'win32' },
  async () => {
    const { programChanged } = await import('#lib/server/ai/acp/registry.ts');
    const path = join(home, 'updatable-agent');
    writeFileSync(path, 'version-1', { mode: 0o700 });
    useCliRunner(async (run) => {
      const h = mockServer(success);
      const ok = await run.driver!(h.host);
      return { code: ok ? 0 : 1, stdout: h.summary.stdout(), stderr: '', timedOut: false };
    });
    const signal = new AbortController().signal;
    const first = await prepare({ name: 'Updatable', binary: path, args: ['acp'] });
    assert.equal(first.changed, false);
    await connect(first.token, signal);
    const [saved] = (await registrations()).filter((r) => r.name === 'Updatable');
    assert.ok(saved);
    assert.equal(programChanged(saved), false);

    // Simulate Homebrew/npm updating the binary on disk.
    writeFileSync(path, 'version-2-longer', { mode: 0o700 });
    assert.equal(programChanged(saved), true);
    const { AcpBinaryChangedError } = await import('#lib/server/ai/acp/registry.ts');
    await assert.rejects(verifyLaunch(saved), AcpBinaryChangedError);

    // Calling the updated ACP agent records binary_changed without leaking the binary path and tells the user to Re-verify.
    const { openHistory } = await import('#lib/server/diagnostic-store.ts');
    const { withHistory } = await import('#lib/server/diagnostics.ts');
    const { bundle } = await import('#lib/server/diagnostic-export.ts');
    const { unzipSync, strFromU8 } = await import('fflate');
    const { callAi } = await import('#lib/server/ai/call.ts');
    const { openGate } = await import('#lib/server/gate/index.ts');
    const { providerMessage } = await import('#lib/server/ai/health.ts');
    const diagDir = mkdtempSync(join(home, 'diag-bin-'));
    const diagDb = openHistory(diagDir);
    const agent = asAgent(saved.id);
    const prevAccess = await (await memory()).getSetting('access');
    await (
      await memory()
    ).setSetting('access', { agent, aiReadsText: true, sources: {}, folders: [] });
    try {
      const res = await withHistory(diagDb, async () => {
        const gate = await openGate('chat');
        const sealed = await gate.seal({ system: ['s'], prompt: ['p'] });
        return callAi({ ...sealed, agent, ms: 5000 });
      });
      assert.ok(!res.ok);
      assert.equal(res.why, 'binary_changed');
      assert.match(providerMessage(agent, res.why), /Re-verify/);
      const rows = diagDb.read(0);
      assert.ok(
        rows.some(
          (r) =>
            r.event === 'acp.failure' &&
            'reason' in r.data &&
            String(r.data.reason) === 'binary_changed'
        )
      );
      assert.ok(
        rows.some(
          (r) =>
            r.event === 'ai.ended' &&
            'reason' in r.data &&
            String(r.data.reason) === 'binary_changed'
        )
      );
      const report = await bundle(diagDb, { action: 'export', range: 'day' });
      assert.ok(report);
      for (const bytes of Object.values(unzipSync(report.bytes)))
        assert.ok(!strFromU8(bytes).includes('updatable-agent'));
    } finally {
      diagDb.close();
      await (await memory()).setSetting('access', prevAccess);
    }

    // Re-prepare in place succeeds with changed=true and preserves the profile UUID.
    const second = await prepare(saved.id);
    assert.equal(second.changed, true);
    await connect(second.token, signal);
    const [refreshed] = (await registrations()).filter((r) => r.id === saved.id);
    assert.ok(refreshed);
    assert.equal(programChanged(refreshed), false);
    await verifyLaunch(refreshed);
    await disconnect(saved.id);
  }
);
