import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  readFileSync,
  readlinkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import {
  defaultClaudeChat,
  type CliRun,
  providerBox,
  versionBox,
  turnHome,
  runCli
} from '../src/lib/server/ai/run.ts';
import { callEnv } from '../src/lib/server/agent-env.ts';

const root = realpathSync(useThrowawayHome('provider-box'));
test('native toolchain receives login exports without passing loader variables or tokens', async () => {
  const { developerEnvironment } = await import('../src/lib/server/developer-env.ts');
  const { nativeCodexArgs } = await import('../src/lib/server/ai/codex-app.ts');
  const shell = {
    CARGO_HOME: '/custom',
    SSH_AUTH_SOCK: '/private/tmp/key agent',
    UULI_DEV_SIGNING_IDENTITY: 'Local test',
    NODE_EXTRA_CA_CERTS: '/test.pem'
  };
  const env = developerEnvironment(
    { CARGO_HOME: '/default', NODE_PATH: 'unsafe' },
    JSON.stringify({
      ...shell,
      DYLD_INSERT_LIBRARIES: 'unsafe',
      NODE_OPTIONS: 'unsafe',
      GH_TOKEN: 'private',
      SDKROOT: 'bad\nline'
    })
  );
  assert.deepEqual(env, shell);
  assert.deepEqual(developerEnvironment({ RUSTUP_HOME: '/rust' }, '{'), { RUSTUP_HOME: '/rust' });
  const args = nativeCodexArgs().join(' ');
  for (const key of Object.keys(shell)) assert.ok(args.includes(key));
  assert.doesNotMatch(args, /NODE_OPTIONS|DYLD_|GH_TOKEN|NODE_PATH/);
});

test('trusted developer profiles keep local settings and MCP selection in Auto', async () => {
  const { trustedCodexArgs } = await import('../src/lib/server/ai/codex-app.ts');
  const { claudeProfileOptions } = await import('../src/lib/server/ai/claude-sdk.ts');
  const env: NodeJS.ProcessEnv = {};
  turnHome('codex', '/home', '/home/profile', '/scratch', env, false, true, true);
  assert.deepEqual(env, { HOME: '/home', CODEX_HOME: '/home/profile' });
  assert.doesNotMatch(
    trustedCodexArgs().join(' '),
    /sandbox|approval|inherit|include_only|memories|mcp_servers/
  );
  assert.deepEqual(claudeProfileOptions(true, true), {
    permissionMode: 'auto',
    askWhenAutoModeCannotCheck: true,
    persistSession: true,
    settingSources: ['user', 'project', 'local'],
    strictMcpConfig: false
  });
  assert.equal(claudeProfileOptions(true, false).strictMcpConfig, true);
  assert.equal(claudeProfileOptions(false, true).permissionMode, 'auto');
  assert.equal(claudeProfileOptions(false, true).strictMcpConfig, true);
});

test('a provider does not inherit unrelated credentials or process overrides', () => {
  const key = 'UULI_TEST_UNRELATED';
  process.env[key] = 'invented';
  try {
    for (const cli of ['claude', 'codex', 'grok'] as const)
      assert.equal(callEnv({ cli }, '/usr/bin')[key], undefined);
  } finally {
    delete process.env[key];
  }
});

test(
  'Codex can stat the Users directory for Node startup without listing it or inspecting other homes',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'login');
    const box = providerBox('codex', home, join(home, '.codex'), join(root, 'uuli-ai-startup'));
    const run = (...args: string[]) =>
      spawnSync('/usr/bin/sandbox-exec', [...box, ...args], {
        stdio: ['ignore', 'ignore', 'pipe'],
        encoding: 'utf8'
      });
    const parent = run('/usr/bin/stat', '-f', '%HT', '/Users');
    assert.equal(parent.status, 0, parent.stderr);
    assert.notEqual(run('/bin/ls', '-A', '/Users').status, 0);
    assert.notEqual(run('/usr/bin/stat', '-f', '%HT', '/Users/Shared').status, 0);
  }
);

test(
  'the Mac provider box reads the call but leaves other home files private',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'login');
    const folder = join(root, 'uuli-ai-fixture');
    const profile = join(home, '.codex');
    mkdirSync(folder);
    mkdirSync(profile);
    const read = (file: string) =>
      spawnSync(
        '/usr/bin/sandbox-exec',
        [...providerBox('codex', home, profile, folder), '/bin/cat', file],
        {
          encoding: 'utf8'
        }
      );
    const visible = join(folder, 'in');
    const privateFile = join(home, 'note');
    writeFileSync(visible, 'sample');
    writeFileSync(privateFile, 'personal');
    const result = read(visible);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'sample');
    const refused = read(privateFile);
    assert.notEqual(refused.status, 0);
    assert.equal(refused.stdout, '');
  }
);

test(
  'prompt subprocesses cannot read session history or rewrite provider startup settings',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'login');
    for (const [name, config] of [
      ['claude', 'settings.json'],
      ['codex', 'config.toml']
    ] as const) {
      const folder = join(root, 'uuli-ai-' + name);
      const profile = join(home, '.' + name);
      mkdirSync(folder, { recursive: true });
      mkdirSync(profile, { recursive: true });
      const history = join(profile, 'history.jsonl');
      const settings = join(profile, config);
      writeFileSync(history, 'synthetic chat');
      writeFileSync(settings, 'fixture');
      const run = (...cmd: string[]) =>
        spawnSync('/usr/bin/sandbox-exec', [...providerBox(name, home, profile, folder), ...cmd], {
          encoding: 'utf8'
        });
      assert.equal(run('/bin/cat', settings).stdout, '');
      const personal = join(profile, 'arbitrary.txt');
      writeFileSync(personal, 'private');
      assert.notEqual(run('/bin/cat', personal).status, 0);
      assert.notEqual(run('/usr/bin/touch', join(profile, 'new.txt')).status, 0);
      assert.notEqual(run('/bin/cat', join(home, 'note')).status, 0);
      assert.notEqual(run('/bin/cat', history).status, 0);
      assert.notEqual(run('/usr/bin/touch', settings).status, 0);
      assert.equal(run('/usr/bin/touch', join(folder, 'output')).status, 0);
    }
  }
);

test(
  'Codex can start with its own setup without writing to the selected profile',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = mkdtempSync(join(root, 'setup-'));
    const profile = join(home, '.codex');
    mkdirSync(profile);
    const folder = mkdtempSync(join(root, 'uuli-ai-'));
    const env: NodeJS.ProcessEnv = {};
    const config = 'model_reasoning_effort="persistent"';
    writeFileSync(join(profile, 'config.toml'), config);
    writeFileSync(join(profile, 'history.jsonl'), 'private');
    writeFileSync(join(profile, 'auth.json'), 'fixture');
    for (const dir of ['hooks', 'skills', 'plugins']) mkdirSync(join(profile, dir));
    assert.equal(turnHome('codex', home, profile, folder, env, true), 'low');
    const work = env.CODEX_HOME!;
    assert.equal(work, join(folder, '.codex'));
    for (const name of ['config.toml', 'auth.json', 'hooks', 'skills', 'plugins'])
      assert.equal(readlinkSync(join(work, name)), join(profile, name));
    assert.equal(existsSync(join(work, 'history.jsonl')), false);
    const run = (...cmd: string[]) =>
      spawnSync(
        '/usr/bin/sandbox-exec',
        [...providerBox('codex', home, profile, folder, { setup: true }), ...cmd],
        { encoding: 'utf8' }
      );
    assert.equal(run('/bin/cat', join(work, 'config.toml')).stdout, config);
    assert.equal(run('/bin/mkdir', join(work, 'tmp')).status, 0);
    assert.equal(existsSync(join(profile, 'tmp')), false);
    assert.notEqual(run('/usr/bin/touch', join(work, 'config.toml')).status, 0);
    assert.notEqual(run('/bin/cat', join(profile, 'history.jsonl')).status, 0);
    turnHome('codex', home, profile, folder, env, true, true);
    assert.equal(env.CODEX_HOME, profile);
    writeFileSync(join(profile, 'config.toml'), 'cli_auth_credentials_store="keyring"');
    turnHome('codex', home, profile, folder, env, true);
    assert.equal(env.CODEX_HOME, profile);
  }
);

test('a prompt has disposable settings while the selected sign-in stays in place', () => {
  const home = join(root, 'login');
  for (const cli of ['codex', 'claude'] as const) {
    const profile = join(home, '.' + cli);
    mkdirSync(profile, { recursive: true });
    const folder = mkdtempSync(join(root, 'uuli-ai-'));
    const env: NodeJS.ProcessEnv = { HOME: home };
    if (cli === 'codex') {
      writeFileSync(
        join(profile, 'config.toml'),
        'model="fixture"\ndeveloper_instructions="personal"\n[mcp_servers.work]\ncommand="not-run"\n[apps.sample]\ndefault_tools_approval_mode="auto"'
      );
      writeFileSync(join(profile, 'auth.json'), 'fixture');
    }
    if (cli === 'claude')
      writeFileSync(
        join(home, '.claude.json'),
        JSON.stringify({ oauthAccount: { accountUuid: 'fixture' }, projects: { private: true } })
      );
    turnHome(cli, home, profile, folder, env);
    assert.equal(env.HOME, cli === 'claude' ? home : folder);
    assert.equal(env.TMPDIR, cli === 'codex' ? join(folder, 'tmp') : folder);
    if (cli === 'claude') {
      assert.equal(env.CLAUDE_CONFIG_DIR, undefined);
      assert.equal(env.CLAUDE_CODE_TMPDIR, folder);
      assert.equal(existsSync(join(folder, '.claude.json')), false);
      assert.equal(env.XDG_CACHE_HOME, join(folder, '.cache'));
      const work = {
        HOME: folder,
        CLAUDE_CONFIG_DIR: join(home, '.claude-work'),
        CLAUDE_CODE_TMPDIR: home
      };
      turnHome(cli, home, work.CLAUDE_CONFIG_DIR, folder, work);
      assert.equal(work.HOME, home);
      assert.equal(work.CLAUDE_CONFIG_DIR, join(home, '.claude-work'));
      assert.equal(work.CLAUDE_CODE_TMPDIR, folder);
      turnHome(cli, home, profile, folder, env, true);
      assert.equal(env.HOME, home);
      assert.equal(env.CLAUDE_CODE_TMPDIR, folder);
    }
    if (cli === 'codex') {
      assert.equal(readlinkSync(join(env.CODEX_HOME!, 'auth.json')), join(profile, 'auth.json'));
      const config = readFileSync(join(env.CODEX_HOME!, 'config.toml'), 'utf8');
      assert.match(config, /fixture/);
      assert.doesNotMatch(config, /personal|not-run|apps|approval_mode/);
      writeFileSync(join(profile, 'config.toml'), 'cli_auth_credentials_store="keyring"');
      turnHome(cli, home, profile, folder, env);
      assert.equal(env.CODEX_HOME, profile);
      assert.equal(env.CODEX_SQLITE_HOME, folder);
    }
  }
});

test('Managed Grok requires its own strict sandbox and a disposable profile before startup', async () => {
  const run = {
    cli: 'grok' as const,
    agent: { cli: 'grok' as const },
    args: ['--prompt-file', 'fixture'],
    input: '',
    cwd: root,
    ms: 1
  };
  await assert.rejects(runCli(run), /isolated prompt/);
  const env = { HOME: root, GROK_HOME: join(root, '.grok') };
  for (const flags of [
    ['--permission-mode', 'auto', '--tools', 'todo_write'],
    ['--permission-mode', 'dontAsk', '--tools', 'bash'],
    ['--permission-mode', 'dontAsk', '--tools', 'todo_write', '--always-approve']
  ])
    await assert.rejects(
      runCli({ ...run, env, args: [...run.args, '--sandbox', 'uuli', ...flags] }),
      /isolated prompt/
    );
  await assert.rejects(
    runCli({ ...run, args: [...run.args, '--sandbox', 'uuli'] }),
    /isolated prompt/
  );
});

test(
  'Claude status can read only the selected account config and leaves it unchanged',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'status-home');
    const folder = join(root, 'uuli-ai-status');
    const profile = join(home, '.claude');
    const named = join(home, '.claude-work');
    for (const dir of [profile, named, folder]) mkdirSync(dir, { recursive: true });
    const config = join(home, '.claude.json');
    const other = join(named, '.claude.json');
    const settings = join(profile, 'settings.json');
    const history = join(profile, 'history.jsonl');
    for (const path of [config, other, settings, history]) writeFileSync(path, 'fixture');
    const status = ['auth', 'status', '--json'];
    const check = (command: string[], bound = false) => {
      const box = providerBox('claude', home, bound ? named : profile, folder, { command, bound });
      return (path: string, tool = '/bin/cat') =>
        spawnSync('/usr/bin/sandbox-exec', [...box, tool, path], { encoding: 'utf8' }).status;
    };
    const masked = (command: string[], bound = false, setup = false) =>
      providerBox('claude', home, bound ? named : profile, folder, {
        command,
        bound,
        setup,
        hideClaudeConfig: true
      });
    for (const box of [masked(status), masked(['-p'], true), masked(['-p'], false, true)])
      assert.ok(!box.join(' ').includes('PRIVATE_CONFIG'));
    const isolated = masked(['-p']);
    const access = (path: string, cmd = '/bin/cat') =>
      spawnSync('/usr/bin/sandbox-exec', [...isolated, cmd, path], { encoding: 'utf8' });
    assert.match(access(config).stderr, /No such file/);
    assert.notEqual(access(config, '/usr/bin/touch').status, 0);
    assert.equal(readFileSync(config, 'utf8'), 'fixture');
    assert.notEqual(access(other).status, 0);
    assert.notEqual(access(history).status, 0);
    assert.equal(access(join(folder, 'temporary'), '/usr/bin/touch').status, 0);
    const read = check(status);
    assert.equal(read(config), 0);
    assert.notEqual(read(config, '/usr/bin/touch'), 0);
    for (const file of [other, settings, history]) assert.notEqual(read(file), 0);
    assert.equal(check(status, true)(other), 0);
    assert.notEqual(check(status, true)(config), 0);
    assert.notEqual(check(['-p'])(config), 0);
    assert.notEqual(check([...status, '-p'])(config), 0);
  }
);

test(
  'only Apple security gets the read exception for the exact login database',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'dummy-login');
    const profile = join(home, '.claude');
    const folder = join(root, 'uuli-ai-check');
    const directory = join(home, 'Library/Keychains');
    mkdirSync(directory, { recursive: true });
    mkdirSync(folder);
    const file = join(directory, 'login.keychain-db');
    const other = join(directory, 'unrelated');
    const config = join(home, '.claude.json');
    for (const name of [file, other, config]) writeFileSync(name, 'dummy text');
    const box = providerBox('claude', home, profile, folder);
    const run = (...args: string[]) =>
      spawnSync('/usr/bin/sandbox-exec', [...box, ...args], {
        env: { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: folder },
        cwd: folder,
        encoding: 'utf8'
      });
    for (const name of [file, other, config]) {
      assert.notEqual(run('/bin/cat', name).status, 0);
      assert.notEqual(run('/usr/bin/touch', name).status, 0);
    }
    // The parser can distinguish invalid input it could open from an inaccessible path.
    const parse = (name: string) => run('/usr/bin/security', 'verify-cert', '-L', '-c', name);
    const readable = join(folder, 'sample');
    writeFileSync(readable, 'dummy text');
    const marker = parse(readable);
    assert.ok(marker.stderr.includes('SecCertificateCreateFromData'));
    assert.equal(parse(file).stderr, marker.stderr);
    assert.notEqual(parse(other).stderr, marker.stderr);
    assert.notEqual(parse(config).stderr, marker.stderr);
    assert.ok(!providerBox('codex', home, profile, folder).join(' ').includes('LOGIN_DB'));
  }
);

test(
  'Claude prompt sandbox lets Apple security persist OAuth token refreshes while keeping status read-only',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'claude-refresh');
    const profile = join(home, '.claude');
    const folder = join(root, 'uuli-ai-refresh');
    const directory = join(home, 'Library/Keychains');
    mkdirSync(directory, { recursive: true });
    mkdirSync(folder, { recursive: true });
    const db = join(directory, 'login.keychain-db');
    const unrelated = join(directory, 'unrelated');
    writeFileSync(unrelated, 'dummy text');
    const sec = (args: string[]) =>
      spawnSync('/usr/bin/security', args, {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    assert.equal(sec(['create-keychain', '-p', 'fixture-pass', db]).status, 0);
    assert.equal(
      sec([
        'add-generic-password',
        '-a',
        'fixture-user',
        '-s',
        'Claude Code-credentials',
        '-w',
        'tok-before',
        '-A',
        db
      ]).status,
      0
    );
    const runIn = (command: string[], tool: string, args: string[]) =>
      spawnSync(
        '/usr/bin/sandbox-exec',
        [...providerBox('claude', home, profile, folder, { command }), tool, ...args],
        {
          env: { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: folder },
          cwd: folder,
          encoding: 'utf8',
          timeout: 5000,
          stdio: ['ignore', 'pipe', 'pipe']
        }
      );
    const updateArgs = [
      'add-generic-password',
      '-U',
      '-a',
      'fixture-user',
      '-s',
      'Claude Code-credentials',
      '-w',
      'tok-after',
      db
    ];
    const readArgs = [
      'find-generic-password',
      '-a',
      'fixture-user',
      '-s',
      'Claude Code-credentials',
      '-w',
      db
    ];
    // Status checks stay strictly read-only.
    assert.notEqual(runIn(['auth', 'status', '--json'], '/usr/bin/security', updateArgs).status, 0);
    assert.equal(
      runIn(['auth', 'status', '--json'], '/usr/bin/security', readArgs).stdout.trim(),
      'tok-before'
    );
    // Prompt calls allow Apple security to persist a refreshed token to login.keychain-db.
    assert.equal(runIn(['-p'], '/usr/bin/security', updateArgs).status, 0);
    assert.equal(runIn(['-p'], '/usr/bin/security', readArgs).stdout.trim(), 'tok-after');
    // Other binaries still cannot read or write the Keychain database or lock files.
    assert.notEqual(runIn(['-p'], '/bin/cat', [db]).status, 0);
    assert.notEqual(runIn(['-p'], '/usr/bin/touch', [join(directory, '.fl12345678')]).status, 0);
    assert.notEqual(
      runIn(['-p'], '/usr/bin/security', ['verify-cert', '-L', '-c', unrelated]).status,
      0
    );
  }
);

test(
  'a version check may read its own executable but cannot read a profile or write a file',
  { skip: process.platform !== 'darwin' },
  () => {
    const binary = join(root, 'version-probe');
    const note = join(root, 'profile-note');
    writeFileSync(note, 'private');
    writeFileSync(
      binary,
      [
        '#!/bin/sh',
        'if /bin/cat "${0%/*}/profile-note"; then exit 1; fi',
        'if /usr/bin/touch "$0.changed"; then exit 2; fi',
        'echo 1.2.3'
      ].join('\n'),
      { mode: 0o700 }
    );
    const checked = spawnSync(
      '/usr/bin/sandbox-exec',
      [...versionBox(binary, root), binary, '--version'],
      { cwd: '/', env: { HOME: '/var/empty' }, encoding: 'utf8' }
    );
    assert.equal(checked.status, 0, checked.stderr);
    assert.equal(checked.stdout.trim(), '1.2.3');
    assert.ok(!existsSync(binary + '.changed'));
  }
);

test(
  'only the selected executable in a connected App Server turn can read the dummy login file',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'dummy-codex');
    const profile = join(home, '.codex');
    const folder = join(root, 'uuli-ai-login');
    mkdirSync(folder, { recursive: true });
    const signed = join(root, 'uuli-ai-separate-signed');
    const bin = join(signed, 'codex');
    const host = join(signed, 'codex-code-mode-host');
    const keychains = join(home, 'Library/Keychains');
    const file = join(keychains, 'login.keychain-db');
    const other = join(keychains, 'other');
    mkdirSync(signed, { recursive: true });
    mkdirSync(keychains, { recursive: true });
    for (const executable of [bin, host]) copyFileSync(process.execPath, executable);
    for (const target of [file, other]) writeFileSync(target, 'fixture');
    const read = (program: string, target: string, options: Parameters<typeof providerBox>[4]) =>
      spawnSync(
        '/usr/bin/sandbox-exec',
        [
          ...providerBox('codex', home, profile, folder, options),
          program,
          '-e',
          "process.stdout.write(require('node:fs').readFileSync(process.argv[1]))",
          target
        ],
        { cwd: folder, encoding: 'utf8' }
      );
    const opt = { command: ['app-server'], verifiedCodex: bin };
    const ok = read(bin, file, opt);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, 'fixture');
    const refused = read(host, file, opt);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /EPERM|EACCES/);
    assert.notEqual(read(bin, other, opt).status, 0);
    for (const options of [
      { command: ['app-server'] },
      { ...opt, command: ['exec'] },
      { ...opt, bound: true },
      { ...opt, setup: true }
    ])
      assert.notEqual(read(bin, file, options).status, 0);
  }
);

test('Codex background work never inherits Persistent and leaves the original profile alone', () => {
  const profile = mkdtempSync(join(root, 'codex-profile-'));
  const file = join(profile, 'config.toml');
  for (const bound of [false, true]) {
    for (const effort of ['persistent', 'high']) {
      const config =
        'model="fixture"\nmodel_reasoning_effort="' +
        effort +
        '"\n' +
        (bound ? 'cli_auth_credentials_store="keyring"' : '');
      writeFileSync(file, config);
      const env: NodeJS.ProcessEnv = {};
      const folder = mkdtempSync(join(root, 'uuli-ai-'));
      const fallback = turnHome('codex', root, profile, folder, env);
      assert.equal(readFileSync(file, 'utf8'), config);
      if (bound) {
        assert.equal(env.CODEX_HOME, profile);
        assert.equal(fallback, effort === 'persistent' ? 'low' : undefined);
      } else {
        const copied = readFileSync(join(env.CODEX_HOME!, 'config.toml'), 'utf8');
        assert.doesNotMatch(copied, /persistent/);
        assert.match(copied, effort === 'persistent' ? /"low"/ : /"high"/);
      }
    }
  }
});

test('only the default sandboxed Claude chat can hide the global configuration', () => {
  const run: CliRun = {
    cli: 'claude',
    agent: { cli: 'claude' },
    ms: 500,
    cwd: root,
    args: ['-p'],
    input: '',
    driver: async () => true
  };
  assert.ok(defaultClaudeChat(run, {}));
  for (const env of [
    { CLAUDE_CONFIG_DIR: '/other' },
    { CLAUDE_CODE_OAUTH_TOKEN: 'fixture' },
    { ANTHROPIC_API_KEY: 'fixture' },
    { CLAUDE_CODE_USE_BEDROCK: '1' }
  ])
    assert.ok(!defaultClaudeChat(run, env));
  for (const change of [
    { native: {} as CliRun['native'] },
    { ownSetup: true },
    { driver: undefined },
    { args: ['auth', 'status', '--json'] },
    { cli: 'codex' as const }
  ])
    assert.ok(!defaultClaudeChat({ ...run, ...change }, {}));
});

test(
  'Claude prompts contend for one profile refresh lock and can replace only its owner record',
  { skip: process.platform !== 'darwin' },
  () => {
    const home = join(root, 'lock home');
    const folder = join(root, 'uuli-ai-lock');
    const profile = join(home, '.claude');
    const nested = join(profile, 'nested');
    const other = join(home, 'other');
    for (const path of [folder, nested, other]) mkdirSync(path, { recursive: true });
    const lock = join(profile, '.oauth_refresh.lock');
    const run = (command: string[], tool: string, ...args: string[]) =>
      spawnSync(
        '/usr/bin/sandbox-exec',
        [...providerBox('claude', home, profile, folder, { command }), tool, ...args],
        { encoding: 'utf8', timeout: 5000 }
      );
    const prompt = ['-p'];
    const result = run(
      prompt,
      '/bin/sh',
      '-c',
      `
 /bin/mkdir "$1" & a=$!
 /bin/mkdir "$1" & b=$!
 wait "$a"; x=$?
 wait "$b"; y=$?
 [ "$((x+y))" = 1 ] || exit 2
 set -e
 echo first > "$1.owner.tmp.0123abcd"
 /bin/mv "$1.owner.tmp.0123abcd" "$1.owner"
 echo second > "$1.owner.tmp.0123abcd"
 /bin/mv "$1.owner.tmp.0123abcd" "$1.owner"
 /bin/rm "$1.owner"
 /bin/rmdir "$1"
 `,
      'sh',
      lock
    );
    assert.equal(result.status, 0, result.stderr);
    for (const path of [
      lock + '.owner.tmp.0123abc',
      lock + '.owner.tmp.0123abcde',
      lock + '.other',
      join(profile, 'settings.json'),
      join(nested, '.oauth_refresh.lock'),
      join(other, '.oauth_refresh.lock')
    ]) {
      assert.equal(run(prompt, '/usr/bin/touch', path).status, 1, path);
      assert.equal(existsSync(path), false);
    }
    assert.equal(run(['auth', 'status', '--json'], '/bin/mkdir', lock).status, 1);
  }
);
