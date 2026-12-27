import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  symlinkSync,
  linkSync,
  unlinkSync,
  statSync,
  renameSync
} from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('repo-config', { scan: true }), 'home'));
const mac = await import('#lib/server/live/mac-command.ts');
mock.module('#lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
const { parseRepoConfig, repoDevelopment, repoDiff } = await import('#lib/chats/repo-config.ts');
const { readRepoConfig, reviewRepository, approvedRepoConfig, approvedCopies, repositoryDefaults } =
  await import('#lib/server/repo-config.ts');
const { changeProject } = await import('#lib/server/projects.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { memory } = await import('@uuli/memory');
const { validDevelopment, developmentFor } = await import('#lib/server/live/development.ts');
const { beginWork } = await import('#lib/server/live/worktree.ts');
const { linkPreviewFiles } = await import('#lib/server/live/preview-files.ts');
const { stopSession } = await import('#lib/server/live/session.ts');
const { projectKey } = await import('#lib/server/folder-defaults.ts');
const access = {
  agent: { cli: 'claude' },
  sources: {},
  folders: [],
  liveReads: true,
  liveWrites: true
};
const service = {
  name: 'Web app',
  command: 'npm run dev',
  port: 5173,
  readinessPath: '/',
  files: ['.env.local']
};
const config = {
  name: 'Winter',
  icon: 'trees',
  setup: 'npm install',
  services: [service],
  checks: [
    { name: 'Types', command: 'npm run check-types' },
    { name: 'Tests', command: 'npm test' }
  ],
  worktree: { baseBranch: 'main', copyFiles: ['.env.local'] }
};
const write = (dir: string, value: unknown, name = 'uuli.json') =>
  writeFileSync(join(dir, name), JSON.stringify(value));
const repo = (name: string) => {
  const dir = join(home, name);
  mkdirSync(join(dir, '.git'), { recursive: true });
  return dir;
};

test('settings from both formats retain exact commands without granting access', () => {
  const parsed = parseRepoConfig('uuli.json', config)!;
  assert.deepEqual(parsed, config);
  const launch = repoDevelopment(parsed)!;
  assert.equal(validDevelopment(launch), true);
  assert.equal(launch.launches[0].access, 'ask');
  assert.equal(launch.launches[0].trusted, undefined);
  assert.equal(launch.launches[0].services[0].internet, undefined);
  assert.deepEqual(launch.launches[0].services[0].credentials, []);
  const t3 = parseRepoConfig('t3.json', {
    setup: 'npm ci',
    dev: 'npm run dev',
    scripts: { Tests: 'npm test' },
    worktree: { baseBranch: 'main' }
  });
  assert.equal(t3?.services[0].command, 'npm run dev');
  assert.equal(t3?.checks[0].command, 'npm test');
  assert.equal(t3?.worktree?.baseBranch, 'main');
  assert.equal(
    parseRepoConfig('t3.json', { dev: { command: 'npm run dev', trusted: true } }),
    undefined
  );
  const next = parseRepoConfig('uuli.json', {
    ...config,
    services: [{ ...service, port: 5174, command: 'npm run dev:local' }]
  });
  assert.deepEqual(
    repoDiff(next, parsed).map((d) => [d.before, d.value]),
    [
      ['npm run dev', 'npm run dev:local'],
      ['5173', '5174']
    ]
  );
});
test('unsupported capabilities, credentials, ambiguous paths and command text fail closed', () => {
  for (const extra of [
    { trusted: true },
    { internet: true },
    { secret: 'private' },
    { env: { SECRET: 'value' } },
    { icon: 'https://example.invalid/pic' },
    { setup: 'npm install && echo extra' },
    { setup: 'npm ci --token=private' },
    { checks: [{ name: 'Tests', command: 'npm test --token=private' }] },
    { worktree: { copyFiles: ['../.env.local'] } },
    { worktree: { baseBranch: '../outside' } },
    ...[
      { trusted: true },
      { internet: true },
      { credentials: ['abc'] },
      { port: 10 },
      { acceptedStatuses: [200, 200] },
      { launchUrl: 'http://demo:example@127.0.0.1:5173/' },
      { launchUrl: '/?token=secret' },
      { command: 'npm run dev && echo extra' },
      { files: ['.git/config'] }
    ].map((v) => ({ services: [{ ...service, ...v }] }))
  ])
    assert.equal(
      parseRepoConfig('uuli.json', { ...config, ...extra }),
      undefined,
      JSON.stringify(extra)
    );
});
test('action errors identify the field and offer a supported example without quoting invalid input', () => {
  const dir = repo('Invalid action');
  const action = { id: 'version', name: 'Version', runIn: 'terminal', command: 'node --version' };
  assert.ok(parseRepoConfig('uuli.json', { actions: [action] }));
  for (const source of ['uuli.json', 't3.json'] as const) {
    for (const command of [
      'echo my-private-value',
      'my-private-value run',
      'node --token my-private-value'
    ]) {
      write(dir, { actions: [action, { ...action, id: 'other', name: 'Other', command }] }, source);
      const result = readRepoConfig(dir);
      assert.ok(result && 'problem' in result);
      assert.match(result.problem, /actions\[1\]\.command/);
      assert.match(result.problem, /"command": "node --version"/);
      assert.match(
        result.problem,
        command.startsWith('node ') ? /simple arguments/ : /support this program/
      );
      assert.doesNotMatch(JSON.stringify(result), /my-private-value/);
    }
    unlinkSync(join(dir, source));
  }
});
test('T3 is read only and used only when both native locations are absent', () => {
  const dir = repo('Sources');
  write(dir, { dev: 'npm run dev' }, 't3.json');
  assert.equal(readRepoConfig(dir)?.source, 't3.json');
  mkdirSync(join(dir, '.uuli'));
  write(dir, config, '.uuli/config.json');
  assert.equal(readRepoConfig(dir)?.source, '.uuli/config.json');
  write(dir, { password: 'hidden' });
  const blocked = readRepoConfig(dir);
  assert.equal(blocked?.source, 'uuli.json');
  assert.ok(blocked && 'problem' in blocked);
  assert.ok(!JSON.stringify(blocked).includes('hidden'));
  write(dir, config);
  const result = readRepoConfig(dir);
  assert.ok(result && 'revision' in result);
  writeFileSync(join(dir, 'uuli.json'), JSON.stringify(config, null, 2));
  assert.deepEqual(readRepoConfig(dir), result);
  writeFileSync(join(dir, 'uuli.json'), ' '.repeat(65537));
  assert.ok('problem' in readRepoConfig(dir)!);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 't3.json'), 'utf8')), { dev: 'npm run dev' });
});
test(
  'refuses linked files and linked .uuli folders',
  { skip: process.platform === 'win32' },
  () => {
    const dir = repo('Links');
    write(home, config);
    symlinkSync(join(home, 'uuli.json'), join(dir, 'uuli.json'));
    assert.ok('problem' in readRepoConfig(dir)!);
    unlinkSync(join(dir, 'uuli.json'));
    linkSync(join(home, 'uuli.json'), join(dir, 'uuli.json'));
    assert.ok('problem' in readRepoConfig(dir)!);
    unlinkSync(join(dir, 'uuli.json'));
    symlinkSync(home, join(dir, '.uuli'));
    assert.ok('problem' in readRepoConfig(dir)!);
  }
);
test('apply verifies the current file, preserves approved settings on a pull and never runs setup', async () => {
  const mem = await memory();
  await mem.setSetting('access', access);
  const dir = repo('Lake'),
    path = '~/Lake';
  write(dir, config);
  await changeProject({ action: 'import', paths: [path] });
  const first = await reviewRepository(path, 'inspect');
  assert.equal(first.state, 'pending');
  assert.equal(await approvedRepoConfig(path), undefined);
  await reviewRepository(path, 'defer', first.revision);
  assert.equal((await reviewRepository(path, 'inspect')).state, 'deferred');
  const updated = { ...config, setup: 'npm ci' };
  write(dir, updated);
  const stale = await reviewRepository(path, 'apply', first.revision);
  assert.equal(stale.state, 'pending');
  assert.equal(await approvedRepoConfig(path), undefined);
  const accepted = await reviewRepository(path, 'apply', stale.revision);
  assert.equal(accepted.state, 'applied');
  assert.deepEqual(await approvedRepoConfig(path), updated);
  const chat = (await createChat({})).id;
  assert.equal(await approvedCopies(chat, dir), undefined);
  await mem.setSetting(projectKey(chat), path);
  assert.deepEqual((await approvedCopies(chat, dir))?.files, ['.env.local']);
  assert.ok((await repositoryDefaults(path, dir))?.defaults.development);
  assert.ok(!existsSync(join(dir, 'node_modules')) && !existsSync(join(dir, '.env.local')));
  write(dir, config);
  const changed = await reviewRepository(path, 'inspect');
  assert.equal(changed.state, 'pending');
  assert.equal(changed.previous?.setup, 'npm ci');
  assert.equal(changed.previousRevision, accepted.revision);
  await reviewRepository(path, 'defer', changed.revision);
  assert.deepEqual(await approvedRepoConfig(path), updated);
  await reviewRepository(path, 'forget', changed.previousRevision);
  assert.equal(await approvedRepoConfig(path), undefined);
  await reviewRepository(path, 'apply', changed.revision);
  write(dir, updated);
  assert.equal(await approvedCopies(chat, dir), undefined);
  await mem.setSetting('access', { ...access, privateMode: true });
  assert.equal((await reviewRepository(path, 'inspect')).state, 'none');
  await mem.setSetting('access', access);
  renameSync(join(dir, '.git'), join(dir, '.original'));
  mkdirSync(join(dir, '.git'));
  assert.equal(await approvedRepoConfig(path), undefined);
});
test(
  'standalone project worktree gets an ignored private copy and can preview without replacing it',
  { skip: process.platform !== 'darwin' },
  async () => {
    const mem = await memory();
    await mem.setSetting('access', access);
    const dir = join(home, 'Hills');
    mkdirSync(dir);
    const git = (...args: string[]) =>
      execFileSync('git', [
        '-C',
        dir,
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=River',
        '-c',
        'user.email=river@example.invalid',
        ...args
      ]);
    git('init', '-b', 'main');
    writeFileSync(join(dir, '.gitignore'), '.env.local\n');
    writeFileSync(join(dir, '.env.local'), 'DEMO_VAR=sample');
    write(dir, config);
    git('add', '.gitignore', 'uuli.json');
    git('commit', '-m', 'First');
    const path = '~/Hills';
    await changeProject({ action: 'import', paths: [path] });
    await reviewRepository(path, 'apply', (await reviewRepository(path, 'inspect')).revision);
    const chat = (await createChat({})).id;
    await mem.setSetting(projectKey(chat), path);
    const started = await beginWork(chat, path, 'local');
    assert.ok(started.ok, started.ok ? '' : started.message);
    try {
      const session = started.session;
      const file = join(session.folder, '.env.local');
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.notEqual(statSync(file).ino, statSync(join(dir, '.env.local')).ino);
      const env = await developmentFor(session);
      assert.equal(env?.launch.name, 'Repository');
      const lease = linkPreviewFiles(session.worktree!, ['.env.local']);
      assert.deepEqual(lease.files, [file]);
      lease.release();
      assert.equal(readFileSync(file, 'utf8'), 'DEMO_VAR=sample');
    } finally {
      stopSession(chat);
    }
  }
);
