import assert from 'node:assert/strict';
import { mock, test, after } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
useThrowawayHome('acp-chatonly', { scan: true, closeMemory: true });
const registry = await import('#lib/server/ai/acp/registry.ts');
let connected = false;
mock.module('#lib/server/ai/acp/registry.ts', {
  exports: {
    ...registry,
    registration: async () => ({ connection: { http: connected, stdio: connected } })
  }
});
const { gather, chatPrompt } = await import('#lib/server/ask.ts');
const { memory } = await import('@uuli/memory');
const models = await import('@uuli/models');
models.useEmbedder(ownAxes());
models.useReactor(async () => null);
after(() => {
  models.useEmbedder(null);
  models.useReactor(null);
});
test('ACP chats only use lean recall and card tools when the agent can attach them', async () => {
  const agent = { cli: 'acp', profileDir: crypto.randomUUID() };
  await (
    await memory()
  ).setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent,
    liveReads: true,
    liveWrites: true
  });
  const input = { question: 'Where is the orchard?', chat: crypto.randomUUID() };
  for (connected of [false, true]) {
    const g = await gather(input, { trace: false });
    assert.equal(g?.lean, connected);
    assert.equal(g?.list, connected);
    if (connected) assert.ok(g?.live);
    else {
      assert.equal(g?.live, null);
      const prompt = await chatPrompt(input);
      assert.doesNotMatch(
        prompt.system + prompt.text,
        /uuli-local|ask_question|search_memory|list_items|request_permission/
      );
    }
  }
});
