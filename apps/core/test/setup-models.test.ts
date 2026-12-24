import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('setup-models', { scan: true });

test(
  'Setup waits for search, recovers offline and only queues voice controls on Mac',
  { timeout: 10000 },
  async (t) => {
    const search = Promise.withResolvers<void>();
    const voice = Promise.withResolvers<void>();
    const calls: string[] = [];
    let installed = true;
    let offline = false;
    let english = true;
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
        ...(await import('@uuli/models')),
        usesPacks: () => true,
        activeStore: () => store,
        embedderName: () => (english ? 'bge-small-en' : 'multilingual-e5-small')
      }
    });
    const { POST } = await import('../src/routes/api/models/+server.ts');
    const setup = POST();
    assert.deepEqual(calls, ['english']);
    search.resolve();
    assert.equal((await setup).status, 200);
    assert.deepEqual(calls.splice(0), ['english', 'decima']);
    voice.reject(Error('Connection lost'));
    await new Promise((resolve) => setImmediate(resolve));

    // A failed background transfer can be retried without holding up setup.
    assert.equal((await POST()).status, 200);
    assert.deepEqual(calls.splice(0), ['english', 'decima']);
    offline = true;
    assert.equal((await POST()).status, 503);
    assert.deepEqual(calls.splice(0), ['english']);
    installed = false;
    english = false;
    assert.equal((await POST()).status, 503);
    assert.deepEqual(calls.splice(0), ['search']);
    offline = false;
    assert.equal((await POST()).status, 200);
    assert.deepEqual(calls, ['search']);
  }
);
