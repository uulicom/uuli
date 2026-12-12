import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

// A keychain that could not answer is not an empty one: a slow or locked read never makes a new
// token over the one a connected AI holds. A file of its own, since `mcpToken` keeps the token it
// read in module state.
useThrowawayHome('mcp-token-unread');
process.env.SHELL = '/usr/bin/true';

const { memorySecrets, secretStore, useSecretStore } = await import('@uuli/platform');
const { mcpToken, TOKEN_SERVICE, TOKEN_ACCOUNT } = await import('../src/lib/server/mcp.ts');
const TOKEN = { service: TOKEN_SERVICE, account: TOKEN_ACCOUNT, label: 'Uuli: MCP token' };

test('a keychain read that fails never makes a new token; the last one read stays in use', async () => {
  const boundary = secretStore();
  const store = memorySecrets();
  await store.save(TOKEN, 'held-t0k');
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
    await assert.rejects(mcpToken(), /could not read its MCP token/);
    assert.equal(saves, 0, 'no new token was saved');
    assert.equal(await store.read(TOKEN), 'held-t0k', 'the token an AI holds is still there');

    failing = false;
    assert.equal(await mcpToken(), 'held-t0k', 'the next read finds it');

    // Once read, a later failed read answers the token already read, past the minute it is kept.
    failing = true;
    mock.timers.enable({ apis: ['Date'], now: Date.now() + 120_000 });
    assert.equal(await mcpToken(), 'held-t0k');
    assert.equal(saves, 0);
  } finally {
    mock.timers.reset();
    quiet.mock.restore();
    useSecretStore(boundary);
  }
});
