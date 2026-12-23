import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { prepareCache } from '../scripts/fetch-ci.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'public-models-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, assets: join(root, 'assets') };
}

test('CI prefers the public source and publishes only after loading the models', async (t) => {
  const { root, assets } = fixture(t);
  await prepareCache(
    assets,
    (dir, offline) => {
      assert.equal(offline, false);
      mkdirSync(dir);
      writeFileSync(join(dir, 'model'), 'ok');
    },
    async () => assert.fail('unexpected fallback')
  );
  assert.deepEqual(readdirSync(root), ['assets']);
  assert.deepEqual(readdirSync(assets), ['model']);
});

test('CI discards partial downloads and checks the verified fallback offline', async (t) => {
  const { root, assets } = fixture(t);
  const modes: boolean[] = [];
  await prepareCache(
    assets,
    (dir, offline) => {
      modes.push(offline);
      if (offline) {
        assert.deepEqual(readdirSync(dir), ['verified']);
        return;
      }
      mkdirSync(dir);
      writeFileSync(join(dir, 'partial'), 'incomplete');
      throw Error('Gateway timeout');
    },
    async (stage, out) => {
      mkdirSync(out);
      writeFileSync(join(stage, 'other-pack-files'), 'excluded');
      writeFileSync(join(out, 'verified'), 'public');
    }
  );
  assert.deepEqual(modes, [false, true]);
  assert.deepEqual(readdirSync(root), ['assets']);
  assert.deepEqual(readdirSync(assets), ['verified']);
});

test('CI cannot publish an invalid pack or a failed offline smoke check', async (t) => {
  const { root, assets } = fixture(t);
  for (const invalid of [true, false]) {
    await assert.rejects(
      prepareCache(
        assets,
        (_, offline) => {
          throw Error(offline ? 'inference' : 'timeout');
        },
        async (_, dir) => {
          mkdirSync(dir);
          if (invalid) throw Error('digest');
        }
      ),
      invalid ? /digest/ : /inference/
    );
    assert.deepEqual(readdirSync(root), []);
  }
});
