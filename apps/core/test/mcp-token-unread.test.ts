import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('mcp-token-unread');
process.env.SHELL = '/usr/bin/true';

const { memorySecrets, secretStore, useSecretStore } = await import('@uuli/platform');
const { provision, authenticate } = await import('../src/lib/server/mcp-grants.ts');
test('a locked keychain never replaces a profile token or authenticates from cache', async () => {
  const agent = { cli: 'claude' as const, profileDir: '/fixture/work' };
  const boundary = secretStore();
  const store = memorySecrets();

  let failing = true;
  let saves = 0;
  useSecretStore({
    read: async (id) => {
      if (failing) throw new Error('locked');
      return store.read(id);
    },
    save: async (id, value) => {
      saves += 1;
      return store.save(id, value);
    },
    delete: (id) => store.delete(id)
  });
  const quiet = mock.method(console, 'error', () => {});
  try {
    await assert.rejects(provision(agent), /locked/);
    assert.equal(saves, 0);
    failing = false;
    const token = await provision(agent);
    assert.ok(await authenticate(token));
    failing = true;
    assert.equal(await authenticate(token), null);
    assert.equal(saves, 1);
  } finally {
    mock.timers.reset();
    quiet.mock.restore();
    useSecretStore(boundary);
  }
});
