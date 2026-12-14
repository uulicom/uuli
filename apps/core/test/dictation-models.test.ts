import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { useThrowawayHome } from './home.ts';

const home = useThrowawayHome('dictation-models', { closeMemory: true });
const { uuliHome } = await import('@uuli/memory');
const models = await import('@uuli/models');
const file = ['weights', 5, createHash('sha256').update('hello').digest('hex')] as [
  string,
  number,
  string
];
const tiny = 'whisper-tiny';
const dir = join(uuliHome(), 'dictation-models', tiny);
const assets = join(home, 'bundle');

test('model controls, persistence, offline fallback and profile boundaries', async (t) => {
  let fail = false;
  const calls: string[] = [];
  t.mock.module('@uuli/models', {
    exports: {
      ...models,
      assetsDir: () => assets,
      bundledAssets: () => assets,
      dictationFiles: {
        ...models.dictationFiles,
        [tiny]: { files: [file] },
        'parakeet-v2': { files: [file] }
      },
      transcribe: async (
        _samples: Float32Array,
        options?: { model?: { path: string; language?: string } }
      ) => {
        const model = options?.model;
        calls.push(model?.path ?? 'base');
        if (!model) return 'Fallback';
        if (fail) throw new Error('unavailable');
        return model.language === 'es' ? 'Hola' : 'Hello';
      }
    }
  });
  const { modelStatus, changeModel, dictate } =
    await import('../src/lib/server/ai/dictation-models.ts');
  const samples = new Float32Array(16000);
  const bundle = join(assets, 'dictation', 'parakeet-v2');
  await mkdir(join(assets, models.WHISPER_MODEL, 'onnx'), { recursive: true });
  await mkdir(bundle, { recursive: true });
  await writeFile(join(bundle, 'weights'), 'hello');
  assert.equal((await modelStatus()).selected, 'parakeet-v2');
  assert.equal(await dictate(samples), 'Hello');
  assert.equal(calls.at(-1), bundle);
  assert.ok(await changeModel('download', '../file'));
  assert.ok(await changeModel('download', tiny));
  assert.ok(await changeModel('select', tiny));
  assert.ok(await changeModel('remove', 'parakeet-v2'));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'weights'), 'hello');
  assert.ok(await changeModel('select', tiny, 'not-a-language'));
  assert.equal(await changeModel('select', tiny, 'es'), undefined);
  assert.ok(await changeModel('remove', tiny));
  const state = await modelStatus();
  assert.equal(state.selected, tiny);
  assert.equal(state.language, 'es');
  assert.equal(await changeModel('select', 'base-en'), undefined);
  assert.equal(await changeModel('select', tiny), undefined);
  assert.equal((await modelStatus()).language, 'es');
  assert.equal(await dictate(samples), 'Hola');
  assert.equal(calls.at(-1), dir);
  fail = true;
  assert.equal(await dictate(samples), 'Fallback');
  fail = false;
  await writeFile(join(dir, 'weights'), 'wrong');
  assert.equal(await dictate(samples), 'Fallback');
  assert.equal(await changeModel('select', 'base-en'), undefined);
  assert.equal(await changeModel('remove', tiny), undefined);
  assert.equal((await modelStatus()).models.find((m) => m.id === tiny)?.installed, false);
});
