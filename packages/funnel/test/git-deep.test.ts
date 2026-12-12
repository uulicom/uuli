import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { findGit, gitScanner, isMergeSubject } from '../src/scanners/git.ts';
import {
  cargoDeps,
  goModDeps,
  languageCounts,
  manifestPaths,
  packageJsonDeps,
  pyprojectDeps,
  repoDependencies
} from '../src/scanners/code-facts.ts';
import { cloudCheckFails, ctxFor, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
let home: string;
let cleanup: () => void;
let git: string;

const env = (): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  delete e.GIT_CONFIG_GLOBAL;
  return e;
};

function commitFiles(
  repo: string,
  files: Record<string, string>,
  subject: string,
  daysAgo: number
) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), body);
  }
  execFileSync(git, ['add', '-A'], { cwd: repo, env: env() });
  const date = new Date(NOW.getTime() - daysAgo * DAY).toISOString();
  execFileSync(git, ['commit', '-q', '-m', subject], {
    cwd: repo,
    env: {
      ...env(),
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date
    }
  });
}

before(async () => {
  ({ home, cleanup } = tempHome());
  const found = await findGit();
  assert.ok(found, 'git must be installed to run these tests');
  git = found;
  process.env.XDG_CONFIG_HOME = join(home, '.config');
  writeFileSync(
    join(home, '.gitconfig'),
    '[user]\n\tname = Test Author\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n'
  );
  const repo = join(home, 'code', 'kiln');
  mkdirSync(repo, { recursive: true });
  execFileSync(git, ['init', '-q', '-b', 'main'], { cwd: repo, env: env() });
  // Git's own upkeep off, so no git process still writes in the home once the setup is done.
  execFileSync(git, ['config', 'maintenance.auto', 'false'], { cwd: repo, env: env() });
  execFileSync(git, ['config', 'gc.auto', '0'], { cwd: repo, env: env() });
  commitFiles(
    repo,
    {
      'package.json': JSON.stringify({
        name: 'kiln',
        dependencies: { svelte: '^5', '@kiln/shared': '*' },
        devDependencies: { vitest: '^3' }
      }),
      'packages/shared/package.json': JSON.stringify({
        name: '@kiln/shared',
        dependencies: { zod: '^4' }
      }),
      'node_modules/left/package.json': JSON.stringify({ dependencies: { ignored: '1' } }),
      'src/a.ts': 'x',
      'src/b.ts': 'x',
      'src/c.svelte': 'x',
      'tool/Cargo.toml': '[package]\nname = "kiln-tool"\n\n[dependencies]\nserde = "1"\n'
    },
    'Add the glaze calculator',
    3
  );
  commitFiles(repo, { 'src/d.ts': 'x' }, "Merge branch 'main' into feature", 2);
  commitFiles(repo, { 'src/e.ts': 'x' }, 'Fix cone temperature rounding', 1);
});

after(() => {
  delete process.env.XDG_CONFIG_HOME;
  cleanup();
});

test('git scanner adds languages, dependencies and commit subjects for your busiest repos', async () => {
  const items = await gitScanner.run(ctxFor(home, [join(home, 'code')], NOW));
  const langs = items.find((i) => i.kind === 'repo-languages');
  assert.equal(langs?.label, 'kiln');
  assert.deepEqual(langs?.facts, { TypeScript: 4, Svelte: 1 });
  const deps = items.find((i) => i.kind === 'repo-deps');
  assert.deepEqual(String(deps?.facts?.names).split(', ').sort(), [
    'serde',
    'svelte',
    'vitest',
    'zod'
  ]);
  const language = items.filter((i) => i.kind === 'language').map((i) => [i.key, i.weight]);
  assert.deepEqual(language, [
    ['TypeScript', 4],
    ['Svelte', 1]
  ]);
  const commits = items.filter((i) => i.kind === 'commit');
  assert.deepEqual(
    commits.map((c) => c.body),
    ['Fix cone temperature rounding', 'Add the glaze calculator'],
    'newest first, merges left out'
  );
  assert.deepEqual(commits[0].facts, { repo: 'kiln' });
  assert.ok(!commits[0].text.includes('cone'), 'the text never carries the subject');
});

test('isMergeSubject knows merge commits', () => {
  assert.equal(isMergeSubject('Merge pull request #12 from ana/kiln'), true);
  assert.equal(isMergeSubject('Merge the two glaze tables'), false);
});

test('manifest and language readers', () => {
  assert.deepEqual(languageCounts(['a.ts', 'b.TS', 'README', 'c.py', 'd.unknown']), {
    TypeScript: 2,
    Python: 1
  });
  assert.deepEqual(
    manifestPaths(['x/package.json', 'package.json', 'node_modules/y/package.json', 'go.mod']),
    ['go.mod', 'package.json', 'x/package.json']
  );
  assert.deepEqual(packageJsonDeps('{"name":"a","peerDependencies":{"react":"*"}}'), {
    name: 'a',
    deps: ['react']
  });
  assert.deepEqual(
    cargoDeps(
      '[package]\nname = "t"\n[dev-dependencies]\ntokio = "1"\n[dependencies.clap]\nversion = "4"\n'
    ),
    { name: 't', deps: ['tokio', 'clap'] }
  );
  assert.deepEqual(
    pyprojectDeps(
      '[project]\nname = "p"\ndependencies = [\n  "requests>=2",\n  "numpy",\n]\n[tool.poetry.dependencies]\npython = "^3.12"\nrich = "*"\n'
    ),
    { name: 'p', deps: ['requests', 'numpy', 'rich'] }
  );
  assert.deepEqual(
    goModDeps(
      'module example.com/kiln\n\nrequire (\n\tgithub.com/spf13/cobra v1.8.0\n\tgolang.org/x/sync/v2 v2.0.0 // indirect\n)\nrequire github.com/a/b v1\n'
    ),
    { name: 'kiln', deps: ['cobra', 'sync', 'b'] }
  );
});

test('a manifest kept only in the cloud is never opened and is counted', async () => {
  const repo = join(home, 'cloud-repo');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, 'package.json'), '{"dependencies":{"here-lib":"1"}}');
  mkdirSync(join(repo, 'web'));
  writeFileSync(join(repo, 'web', 'package.json'), '{"dependencies":{"cloud-lib":"1"}}');
  const online = join(repo, 'web', 'package.json');
  const found = await repoDependencies(
    repo,
    ['package.json', 'web/package.json'],
    async (paths) => {
      assert.ok(paths.includes(online), 'every manifest is asked about before any is opened');
      return new Set([online]);
    }
  );
  assert.deepEqual(found, { deps: ['here-lib'], skipped: 1, checkFailed: false });
});

test('when the cloud check fails, no manifest is opened, each is counted, and the failure is said', async () => {
  const repo = join(home, 'unchecked-repo');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, 'package.json'), '{"dependencies":{"here-lib":"1"}}');
  const found = await repoDependencies(repo, ['package.json'], cloudCheckFails);
  assert.deepEqual(found, { deps: [], skipped: 1, checkFailed: true });
});
