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

test('model controls, persistence, shared speech recognition and profile boundaries', async (t) => {
  let fail = false;
  let offline = false;
  let onDemand = false;
  let heard = 'Hello';
  const packs: string[] = [];
  t.mock.module('../src/lib/server/model-packs.ts', {
    exports: {
      ensureModel: async () => {},
      modelStore: () =>
        onDemand
          ? {
              status: () => ({ ready: !offline, bytes: 10, total: 100 }),
              ensure: async (key: string) => {
                packs.push(key);
                if (offline) throw Error('offline');
              }
            }
          : undefined
    }
  });
  const calls: string[] = [];
  t.mock.module('@uuli/models', {
    exports: {
      ...models,
      prepareSpeech: async (model: { path: string; language: string }) => {
        calls.push('warm:' + model.path + ':' + model.language);
      },
      usesPacks: () => onDemand,
      assetsDir: () => assets,
      bundledAssets: () => assets,
      dictationFiles: {
        ...models.dictationFiles,
        [tiny]: { files: [file] },
        'parakeet-v2': { files: [file] }
      },
      transcribe: async (
        _samples: Float32Array,
        { model, hintUuli }: { model: { path: string; language?: string }; hintUuli?: boolean }
      ) => {
        calls.push(model.path + (hintUuli ? ':hint' : ''));
        if (fail) throw new Error('unavailable');
        return model.language === 'es' ? 'Hola' : heard;
      }
    }
  });
  const { modelStatus, changeModel } = await import('../src/lib/server/ai/dictation-models.ts');
  const { POST } = await import('../src/routes/api/listen/+server.ts');
  const { POST: pill } = await import('../src/routes/api/pill/+server.ts');
  async function press() {
    const request = new Request('http://localhost/api/pill', {
      method: 'POST',
      body: JSON.stringify({ action: 'prepare-speech' })
    });
    return (await (await pill({ request } as Parameters<typeof pill>[0])).json()).ready;
  }
  async function listen(mode: 'dictation' | 'ask', status = 200) {
    const url = new URL(
      'http://localhost/api/listen' + (mode === 'dictation' ? '?mode=dictation' : '')
    );
    const request = new Request(url, { method: 'POST', body: new Float32Array(16000).buffer });
    const response = await POST({ request, url } as Parameters<typeof POST>[0]);
    assert.equal(response.status, status);
    return (await response.json()).text;
  }
  const bundle = join(assets, 'dictation', 'parakeet-v2');
  await mkdir(join(assets, models.WHISPER_MODEL, 'onnx'), { recursive: true });
  await mkdir(bundle, { recursive: true });
  await writeFile(join(bundle, 'weights'), 'hello');
  assert.equal((await modelStatus()).selected, 'parakeet-v2');
  assert.equal(await listen('ask'), 'Hello');
  heard = 'Open Hulu.';
  assert.equal(await listen('dictation'), heard);
  heard = '';
  assert.equal(await listen('dictation'), '');
  assert.deepEqual(calls.splice(0), [bundle, bundle, bundle]);
  assert.deepEqual(packs, []);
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
  assert.equal(await press(), true);
  assert.deepEqual(calls.splice(0), ['warm:' + dir + ':es']);
  assert.equal(await listen('dictation'), 'Hola');
  assert.equal(await listen('ask'), 'Hola');
  assert.deepEqual(calls.splice(0), [dir, dir]);
  fail = true;
  await listen('dictation', 503);
  await listen('ask', 503);
  assert.deepEqual(calls.splice(0), [dir, dir]);
  fail = false;
  await writeFile(join(dir, 'weights'), 'wrong');
  assert.equal(await press(), false);
  await listen('dictation', 503);
  assert.equal((await modelStatus()).selected, tiny);
  assert.match((await modelStatus()).issue, /unavailable/);
  assert.equal(await changeModel('remove', tiny), undefined);
  assert.equal((await modelStatus()).selected, tiny);
  await listen('ask', 503);
  assert.deepEqual(calls, []);
  assert.deepEqual(packs, []);
  assert.equal(await changeModel('select', 'base-en'), undefined);
  assert.equal((await modelStatus()).models.find((m) => m.id === 'base-en')?.onDemand, false);
  onDemand = true;
  assert.equal((await modelStatus()).models.find((m) => m.id === 'base-en')?.onDemand, true);
  offline = true;
  await listen('ask', 202);
  assert.deepEqual(calls, []);
  assert.deepEqual(packs.splice(0), ['dictation']);
  assert.ok(await changeModel('select', 'parakeet-v2'), 'pack installs ignore stale bundle files');
  onDemand = false;
  assert.equal(await changeModel('select', 'parakeet-v2'), undefined);
  heard = 'Hello';
  assert.equal(await listen('ask'), heard);
  assert.deepEqual(calls.splice(0), [bundle]);
  assert.deepEqual(packs, []);
  offline = false;
  onDemand = true;
  assert.equal(await changeModel('select', 'base-en'), undefined);
  heard = 'Open Hulu.';
  assert.equal(await listen('ask'), heard);
  assert.equal(await listen('dictation'), heard);
  const base = join(assets, models.WHISPER_MODEL);
  assert.deepEqual(calls, [base, base, base + ':hint']);
  assert.deepEqual(packs, []);
  assert.equal((await modelStatus()).models.find((m) => m.id === tiny)?.installed, false);
});
