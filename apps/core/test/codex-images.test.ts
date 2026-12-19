import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { codexImages } from '../src/lib/server/ai/codex-images.ts';
import { cleanProviderTemps } from '../src/lib/server/ai/provider-temp.ts';

function fixture(t: TestContext, fail = false) {
  const root = mkdtempSync(join(tmpdir(), 'images-'));
  const source = join(root, 'codex');
  const helper = join(root, 'codex-code-mode-host');
  for (const file of [source, helper]) writeFileSync(file, 'fixture');
  const checks: string[] = [];
  const images = codexImages(() => {
    if (fail) throw Error('No cache');
    return mkdtempSync(join(root, 'pair-'));
  });
  t.after(() => {
    images.close();
    rmSync(root, { recursive: true, force: true });
  });
  const acquire = () =>
    images.acquire(source, mkdtempSync(join(root, 'turn-')), async (id, file) => {
      checks.push(id);
      assert.equal(readFileSync(file, 'utf8'), readFileSync(join(root, id), 'utf8'));
    });
  return { images, root, source, helper, checks, acquire };
}

test('concurrent turns share only images and check both signatures each time', async (t) => {
  const { acquire, checks, helper } = fixture(t);
  const [a, b] = await Promise.all([acquire(), acquire()]);
  assert.equal(a.file, b.file);
  assert.deepEqual([a.mode, b.mode].sort(), ['fresh', 'reuse']);
  assert.deepEqual(checks.sort(), [
    'codex',
    'codex',
    'codex-code-mode-host',
    'codex-code-mode-host'
  ]);
  a.release();
  writeFileSync(helper, 'replacement');
  const c = await acquire();
  assert.notEqual(c.file, b.file);
  assert.ok(existsSync(b.file));
  b.release();
  assert.ok(!existsSync(b.file));
  c.release();
});

test('a substituted cached file cannot be launched and fallback stays in a single turn', async (t) => {
  const { acquire, source } = fixture(t);
  const a = await acquire();
  a.release();
  unlinkSync(a.file);
  symlinkSync(source, a.file);
  const b = await acquire();
  assert.equal(b.mode, 'fallback');
  assert.notEqual(b.file, a.file);
  assert.equal(dirname(b.file).endsWith('/signed'), true);
  assert.equal(readFileSync(source, 'utf8'), 'fixture');
  b.release();
  const c = await acquire();
  assert.equal(c.mode, 'fresh');
  c.release();
});

test('a signature rejection retires the pair and never retries the command', async (t) => {
  const { images, acquire, source, root } = fixture(t);
  const a = await acquire();
  a.release();
  await assert.rejects(
    images.acquire(source, root, async (id) => {
      if (id === 'codex-code-mode-host') throw Error('invalid helper');
    }),
    /invalid helper/
  );
  assert.ok(!existsSync(a.file));
  const b = await acquire();
  assert.equal(b.mode, 'fresh');
  b.release();
});

test('replacement during signature checks fails closed', async (t) => {
  const { images, source, root } = fixture(t);
  await assert.rejects(
    images.acquire(source, root, async (id) => {
      if (id === 'codex') writeFileSync(source, 'replacement');
    }),
    /changed during verification/
  );
});

test('a cache creation error still checks a disposable pair', async (t) => {
  const { acquire, checks } = fixture(t, true);
  const a = await acquire();
  assert.equal(a.mode, 'fallback');
  assert.deepEqual(checks, ['codex', 'codex-code-mode-host']);
  a.release();
});

test(
  'only old private folders of exited owners are swept, without following links',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { root, source } = fixture(t);
    const old = (name: string) => {
      const dir = join(root, name);
      mkdirSync(dir, { mode: 0o700 });
      utimesSync(dir, 1, 1);
      return dir;
    };
    const orphan = old('uuli-ai-v1_99999999_abcdef');
    symlinkSync(source, join(orphan, 'auth.json'));
    utimesSync(orphan, 1, 1);
    const active = old('uuli-ai-v1_' + process.pid + '_abcdef');
    const legacy = old('uuli-ai-abcdef');
    const shared = old('uuli-ai-v1_99999999_abcxyz');
    chmodSync(shared, 0o755);
    const recent = mkdtempSync(join(root, 'uuli-ai-v1_99999999_'));
    symlinkSync(legacy, join(root, 'uuli-ai-v1_99999999_abc123'));
    await cleanProviderTemps(root);
    assert.ok(!existsSync(orphan));
    for (const file of [source, active, legacy, shared, recent]) assert.ok(existsSync(file));
  }
);
