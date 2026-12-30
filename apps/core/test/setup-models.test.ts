import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('setup-models', { scan: true });

test(
  'Setup waits for search, recovers offline and only queues voice controls on Mac',
  { timeout: 10000 },
  async (t) => {
    const search = Promise.withResolvers<void>();
    const speech = Promise.withResolvers<void>();
    const voice = Promise.withResolvers<void>();
    const calls: string[] = [];
    let installed = true;
    let offline = false;
    const models = await import('@uuli/models');
    models.setEmbedder('bge-small-en');
    const store = {
      ensure: async (key: string) => {
        calls.push(key);
        if (key === 'decima') return voice.promise;
        if (offline) throw Error('Search unavailable');
        await search.promise;
      },
      status: () => ({ ready: !offline })
    };
    t.mock.module('../src/lib/server/homes.ts', {
      exports: { ...(await import('../src/lib/server/homes.ts')), installedMac: () => installed }
    });
    t.mock.module('@uuli/models', {
      exports: {
        ...models,
        usesPacks: () => true,
        activeStore: () => store
      }
    });
    t.mock.module('../src/lib/server/ai/dictation-models.ts', {
      exports: {
        prepareDefaultDictation: () => {
          calls.push('parakeet-v2');
          return speech.promise;
        }
      }
    });
    const { POST } = await import('../src/routes/api/models/+server.ts');
    const setup = POST();
    assert.deepEqual(calls, ['english']);
    search.resolve();
    assert.equal((await setup).status, 200);
    assert.deepEqual(calls.splice(0), ['english', 'parakeet-v2', 'decima']);
    voice.reject(Error('Connection lost'));
    await new Promise((resolve) => setImmediate(resolve));

    // A failed background transfer can be retried without holding up setup.
    assert.equal((await POST()).status, 200);
    assert.deepEqual(calls.splice(0), ['english', 'parakeet-v2', 'decima']);
    offline = true;
    assert.equal((await POST()).status, 503);
    assert.deepEqual(calls.splice(0), ['english']);
    installed = false;
    models.setEmbedder('multilingual-e5-small');
    assert.equal((await POST()).status, 503);
    assert.deepEqual(calls.splice(0), ['search']);
    offline = false;
    assert.equal((await POST()).status, 200);
    assert.deepEqual(calls, ['search', 'parakeet-v2']);
    speech.resolve();
    calls.length = 0;
    // An existing Linux profile can have an empty cache after its first pack update.
    const mem = await (await import('@uuli/memory')).memory();
    const { restoreLocalModels } = await import('../src/lib/server/model-packs.ts');
    await restoreLocalModels('bge-small-en');
    assert.deepEqual(calls, []);
    await mem.setSetting('access', { sources: {} });
    for (const [name, pack] of [
      ['bge-small-en', 'english'],
      ['multilingual-e5-small', 'search']
    ] as const) {
      await mem.setSetting('embedder', name);
      const { useSavedEmbedder } = await import('../src/lib/server/embedder.ts');
      await restoreLocalModels(await useSavedEmbedder());
      assert.deepEqual(calls.splice(0), [pack, 'parakeet-v2']);
      assert.equal(await mem.getSetting('embedder'), name);
    }
  }
);
