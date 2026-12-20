import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('voice-pack', { scan: true });
test('a voice command never runs later just because its download finished', async (t) => {
  const homes = await import('../src/lib/server/homes.ts');
  t.mock.module('../src/lib/server/homes.ts', { exports: { ...homes, voiceControl: () => true } });
  const loaded = Promise.withResolvers<void>();
  let busy = false,
    ready = false,
    requests = 0,
    classifications = 0;
  const store = {
    ensure: async (key: string) => {
      assert.equal(key, 'decima');
      requests++;
      busy = true;
      await loaded.promise;
      ready = true;
      busy = false;
    },
    status: () => ({ ready, busy, bytes: 12, total: 20 })
  };
  t.mock.module('../src/lib/server/model-packs.ts', {
    exports: { ...(await import('../src/lib/server/model-packs.ts')), modelStore: () => store }
  });
  t.mock.module('@uuli/models', {
    exports: {
      ...(await import('@uuli/models')),
      prepareDecision: () => true,
      decideLaunch: async (words: string) => {
        assert.equal(words, 'Open the app');
        classifications++;
        return 0.98;
      }
    }
  });
  const { POST } = await import('../src/routes/api/pill/+server.ts');
  const request = async (action: string) =>
    (
      await POST({
        request: new Request('http://localhost/api/pill', {
          method: 'POST',
          body: JSON.stringify({ action, instruction: 'Open Safari' })
        })
      } as never)
    ).json();
  assert.deepEqual(await request('prepare-decision'), { ready: false });
  assert.equal(requests, 1);
  assert.deepEqual(await request('launch'), { decision: 'downloading', bytes: 12, total: 20 });
  loaded.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(classifications, 0);
  assert.deepEqual(await request('launch'), { decision: 'open' });
  assert.equal(classifications, 1);
});
