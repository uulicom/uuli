import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, linkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
const root = realpathSync(useThrowawayHome('development', { scan: true }));
const { projectScripts, discover, loadVariables, validDevelopment, needsReview } =
  await import('../src/lib/server/live/development.ts');
const { privateVariable } = await import('../src/lib/chats/development.ts');
test('discover names only and refuse linked, nested and invalid source files', () => {
  const dir = join(root, 'apps/site');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'other/.git'), { recursive: true });
  writeFileSync(join(root, 'other/.env'), 'PRIVATE_NAME=unknown');
  writeFileSync(join(dir, '.env'), 'PUBLIC_TITLE="Demo site"');
  writeFileSync(join(dir, '.dev.vars.example'), 'SERVICE_URL=https://example.test');
  symlinkSync(join(dir, '.env'), join(root, '.env'));
  symlinkSync(dir, join(root, 'link'));
  linkSync(join(root, 'other/.env'), join(root, '.env.dev'));
  assert.deepEqual(discover(root).files, ['apps/site/.dev.vars.example', 'apps/site/.env']);
  for (const name of [
    'other/.env',
    '.env',
    '.env.dev',
    'link/.env',
    '../.env',
    'apps/../.env',
    'apps/site/package.json'
  ])
    assert.throws(() => loadVariables(root, [name]));
  assert.equal(loadVariables(root, ['apps/site/.env']).PUBLIC_TITLE, 'Demo site');
  writeFileSync(join(dir, '.dev.vars'), 'PUBLIC_TITLE=Another');
  assert.throws(() => loadVariables(root, ['apps/site/.env', 'apps/site/.dev.vars']));
  for (const key of [
    'HOME',
    'TMPDIR',
    'DYLD_INSERT_LIBRARIES',
    'NODE_OPTIONS',
    'BASH_ENV',
    'HTTPS_PROXY',
    'NPM_CONFIG_PREFIX',
    'GIT_SSH_COMMAND'
  ]) {
    writeFileSync(join(dir, '.env'), key + '=demo');
    assert.throws(() => loadVariables(root, ['apps/site/.env']), key);
  }
});
test('only supported startup commands, browsers and environment references survive validation', () => {
  const good = {
    install: 'npm ci',
    command: 'npm run dev --workspace=site',
    port: 4245,
    browser: 'Microsoft Edge',
    files: ['apps/site/.env.example'],
    credentials: []
  } as const;
  const cfg = { ...good, files: [...good.files], credentials: [] };
  assert.ok(validDevelopment(cfg));
  assert.equal(needsReview(cfg), false);
  assert.equal(needsReview({ ...cfg, files: ['apps/site/.env.local'] }), true);
  for (const change of [
    { port: 80 },
    { browser: 'Other' },
    { install: 'rm -rf .' },
    { command: 'npm run dev && whoami' },
    { token: 'invented' },
    { files: ['.env', '.env'] },
    { files: ['../.dev.vars'] },
    { credentials: ['demo'] }
  ])
    assert.ok(!validDevelopment({ ...cfg, ...change } as typeof cfg));
  const site = { name: 'Site', command: cfg.command, port: 4245, files: [], credentials: [] };
  const api = { ...site, name: 'API', port: 4242 };
  const launch = {
    name: 'Full stack',
    install: cfg.install,
    browser: cfg.browser,
    target: 4245,
    services: [site, api]
  };
  assert.ok(validDevelopment({ launches: [launch] }));
  const app = {
    ...site,
    readinessPath: '/health',
    acceptedStatuses: [200, 303, 401],
    launchUrl: 'http://127.0.0.1:4245/app'
  };
  const valid = (change: object) =>
    validDevelopment({ launches: [{ ...launch, services: [{ ...app, ...change }] }] });
  assert.ok(valid({}));
  assert.ok(valid({ port: undefined, launchUrl: '/app' }));
  for (const change of [
    { readinessPath: '//example.test' },
    { readinessPath: '/../private' },
    { readinessPath: '/sign-in?key=demo' },
    { readinessPath: 123 },
    { acceptedStatuses: [] },
    { acceptedStatuses: [200, 200] },
    { acceptedStatuses: [500] },
    { acceptedStatuses: ['401'] },
    { launchUrl: 'http://127.0.0.1:4246/' },
    { launchUrl: 'https://example.test' },
    { launchUrl: '//example.test' },
    { launchUrl: '/sign-in?key=demo' },
    { launchUrl: '/app#token' },
    { launchUrl: '/login%2fexample' },
    { launchUrl: null }
  ])
    assert.equal(valid(change), false, JSON.stringify(change));
  for (const internet of [false, true])
    assert.ok(validDevelopment({ launches: [{ ...launch, services: [{ ...site, internet }] }] }));
  for (const internet of [1, 'true', null])
    assert.ok(
      !validDevelopment({
        launches: [{ ...launch, services: [{ ...site, internet: internet as unknown as boolean }] }]
      })
    );
  assert.ok(
    validDevelopment({ launches: [{ ...launch, services: [{ ...site, port: undefined }] }] })
  );
  for (const launches of [
    [],
    [launch, { ...launch, name: 'full stack' }],
    [{ ...launch, target: 4246 }],
    [{ ...launch, services: [] }],
    [{ ...launch, services: [site, { ...api, name: 'site' }] }],
    [{ ...launch, services: [site, { ...api, port: 4245 }] }]
  ])
    assert.ok(!validDevelopment({ launches }));
  assert.equal(privateVariable('VITE_TOKEN'), false);
  assert.equal(privateVariable('INVENTORY_TOKEN'), true);
});

test('remembered private access requires a verified revision, repository and contributor', async () => {
  const { trustedPull } = await import('../src/lib/server/live/github.ts');
  const repo = 'orchard/maps',
    sha = 'c'.repeat(40);
  const head = { repo: { full_name: repo }, sha };
  const pr = { head, author_association: 'MEMBER' };
  assert.ok(trustedPull(pr, repo, sha));
  assert.ok(!trustedPull(pr, 'other/maps', sha));
  assert.ok(!trustedPull(pr, repo, 'a'.repeat(40)));
  assert.ok(!trustedPull({ ...pr, author_association: 'CONTRIBUTOR' }, repo, sha));
  assert.ok(!trustedPull({}, repo, sha));
});

test('script suggestions never evaluate package code or include command bodies', () => {
  const dir = join(root, 'scripts');
  mkdirSync(dir);
  const file = join(dir, 'package.json');
  writeFileSync(
    file,
    JSON.stringify({
      packageManager: 'pnpm@10',
      scripts: {
        'dev:apps': 'private command',
        dev: 'private command',
        deploy: 'do not run',
        'dev:bad && env': 'no'
      }
    })
  );
  assert.deepEqual(projectScripts(dir), ['pnpm run dev', 'pnpm run dev:apps']);
  symlinkSync(file, join(root, 'package.json'));
  assert.deepEqual(projectScripts(root), []);
  writeFileSync(file, 'malformed');
  assert.deepEqual(projectScripts(dir), []);
});

test('preview file groups follow the service directory without guessing for complex shell commands', async () => {
  const { environmentGroups } = await import('../src/lib/chats/development.ts');
  const files = ['apps/admin/.env', '.env', 'apps/home/.env', 'apps/home2/.dev.vars'];
  assert.deepEqual(environmentGroups("cd './apps/home/' && npm run dev", files), [
    { label: 'apps/home/', files: [files[2]] },
    { label: 'Project root', files: ['.env'] },
    { label: 'Other folders', files: [files[0], files[3]] }
  ]);
  assert.deepEqual(environmentGroups('npm run dev', files), [{ label: '', files }]);
});
