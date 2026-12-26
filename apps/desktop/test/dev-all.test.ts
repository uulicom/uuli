import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  readdirSync,
  realpathSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  symlinkSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, classify, digest, operate, prepareSearch } from '../scripts/dev-all/state.mjs';
import { repeatable, prepareMacSearch } from '../scripts/dev-all/guest.mjs';
import { eligible, restore, sources } from '../scripts/dev-all/snapshot.mjs';

test('only workspace source and build manifests can be included', () => {
  for (const path of [
    'package-lock.json',
    'apps/core/src/routes/+layout.svelte',
    'packages/memory/src/schema.ts'
  ])
    assert.ok(eligible(path), path);
  for (const path of [
    '.env',
    'apps/core/.env.local',
    'packages/.npmrc',
    'apps/core/../../.ssh/config',
    'apps/desktop/src-tauri/target/debug/uuli',
    'apps/core/.svelte-kit/output/server.js',
    'apps/desktop/stage/node',
    'apps/core/node_modules/test.js',
    'apps/core/db.sqlite',
    'packages/models/dev-assets/file',
    'packages/models/assets/file',
    'profiles/session.json',
    'apps/a.pem',
    'apps/core/keys.p12',
    'apps/core/..\\secret'
  ])
    assert.equal(eligible(path), false, path);
});
test('choose updates by content and restart for deletions, not just extensions', () => {
  const make = (path: string, hash = 'a') => ({ files: { [path]: hash }, source: '/src' });
  for (const [path, expected] of [
    ['apps/core/src/app.css', 'hot'],
    ['apps/core/src/routes/+page.svelte', 'hot'],
    ['apps/core/src/hooks.server.ts', 'core'],
    ['apps/core/vite.config.ts', 'core'],
    ['apps/desktop/src-tauri/src/main.rs', 'native'],
    ['apps/desktop/gnome/uuli-window-ink@uuli.com/extension.js', 'native'],
    ['apps/desktop/helpers/screen.swift', 'native']
  ]) {
    const prev = make(path);
    assert.equal(classify(prev, make(path, 'b')), expected);
    assert.equal(classify(null, prev), 'native');
    assert.equal(classify(prev, { ...prev, source: '/other' }), 'native');
    assert.equal(classify(prev, prev), 'hot');
    assert.notEqual(classify(prev, { ...prev, files: {} }), 'hot');
  }
});
test('reject malformed snapshot identifiers before accessing state', async () => {
  for (const id of ['../../outside', '01234567-abcde', 'aabbccdd-0011223344/extra']) {
    assert.throws(() => restore(id), /Invalid snapshot/);
    await assert.rejects(operate('plan', id, 'Mac'), /Invalid build/);
  }
});
test('verify the exact staged bytes, including missing and replaced files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dev-files-'));
  try {
    const file = join(dir, 'file');
    const manifest = { files: { file: digest('before') } };
    assert.throws(() => check(dir, manifest));
    writeFileSync(file, 'before');
    check(dir, manifest);
    writeFileSync(file, 'after');
    assert.throws(() => check(dir, manifest), /mismatch/);
    if (process.platform !== 'win32') {
      writeFileSync(join(dir, 'other'), 'before');
      rmSync(file);
      symlinkSync('other', file);
      assert.throws(() => check(dir, manifest), /mismatch/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a new feature commit keeps Linux changes and rejects overlapping edits', () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dev-overlay-')));
  const root = join(temp, 'feature');
  const linux = join(temp, 'linux');
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.org',
        '-c',
        'commit.gpgsign=false',
        ...args
      ],
      { cwd: root, stdio: 'pipe' }
    );
  try {
    mkdirSync(root);
    git('init');
    const original = 'one\ntwo\nthree\nfour\nfive\n';
    const file = 'package.json';
    writeFileSync(join(root, file), original);
    git('add', file);
    git('commit', '-m', 'base');
    git('worktree', 'add', '--detach', linux);
    writeFileSync(join(linux, file), original.replace('one', 'Linux'));
    writeFileSync(join(root, file), original.replace('five', 'feature'));
    git('commit', '-am', 'feature');
    const sets = sources(root, [], linux, [], temp);
    assert.equal(sets.common.get(file).toString(), 'one\ntwo\nthree\nfour\nfeature\n');
    assert.equal(sets.linux.get(file).toString(), 'Linux\ntwo\nthree\nfour\nfeature\n');
    writeFileSync(join(root, file), original.replace('one', 'other'));
    assert.throws(() => sources(root, [], linux, [], temp), /overlay conflict/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('retry transport errors once and leave acknowledged jobs alone', async () => {
  let attempts = 0;
  const lost = async () => {
    attempts++;
    throw Error('PrlJob_GetResult: Invalid argument');
  };
  await assert.rejects(repeatable(lost), /PrlJob/);
  assert.equal(attempts, 2);
  await assert.rejects(
    repeatable(lost, () => false),
    /PrlJob/
  );
  assert.equal(attempts, 3);
  await assert.rejects(
    repeatable(async () => {
      attempts++;
      throw Error('Build failed');
    }),
    /Build failed/
  );
  assert.equal(attempts, 4);
});

test('guest staging publishes both search models together and retries safely', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-search-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'packages/models');
  mkdirSync(root, { recursive: true });
  const cache = join(dir, 'cache');
  const fake = (fail: boolean) => (folder: string, view: string) => ({
    async ensure(key: string) {
      assert.equal(folder, cache);
      if (fail && key === 'english') throw Error('invalid pack');
      writeFileSync(join(view, key), 'verified');
    }
  });
  await assert.rejects(prepareSearch(dir, cache, fake(true)), /invalid pack/);
  assert.deepEqual(readdirSync(root), []);
  await prepareSearch(dir, cache, fake(false));
  await prepareSearch(dir, cache, fake(false));
  await assert.rejects(prepareSearch(dir, cache, fake(true)), /invalid pack/);
  assert.deepEqual(readdirSync(root), ['assets']);
  assert.deepEqual(readdirSync(join(root, 'assets')).sort(), ['english', 'search']);
});

test('Mac preflight links shared weights for new worktrees and rejects missing or unusable models', async (t) => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dev-search-')));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'feature');
  const assets = join(root, 'packages/models/assets');
  const shared = join(temp, 'main/packages/models/assets');
  mkdirSync(join(root, 'packages/models'), { recursive: true });
  const probe = async (file: string) => {
    if (file === 'git') return join(temp, 'main/.git');
    assert.equal(realpathSync(assets), shared);
    return '';
  };
  await assert.rejects(prepareMacSearch(root, probe), /Missing Mac Dev models/);
  mkdirSync(shared, { recursive: true });
  await prepareMacSearch(root, probe);
  await prepareMacSearch(root, probe);
  rmSync(assets);
  mkdirSync(assets);
  await assert.rejects(
    prepareMacSearch(root, async () => {
      throw Error('bad weights');
    }),
    /cannot run local search/
  );
  assert.equal(realpathSync(assets), assets);
});
