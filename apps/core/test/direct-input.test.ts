import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('direct-input', { closeMemory: true });
const { memory } = await import('@uuli/memory');
const { answerQuestion } = await import('../src/lib/server/ask.ts');
const { overlayAsk } = await import('../src/lib/server/overlay.ts');
const { sensitiveInput } = await import('../src/lib/server/direct-input.ts');
const { INPUT_WARNING } = await import('../src/lib/input-warning.ts');
const { POST } = await import('../src/routes/api/chats/[id]/+server.ts');

test('no provider call for sensitive questions, drafts, selections or instructions in either AI mode', async () => {
  const mem = await memory();
  for (const aiReadsText of [true, false]) {
    await mem.setSetting('access', {
      sources: {},
      folders: [],
      aiReadsText,
      agent: { cli: 'claude' }
    });
    for (const question of [
      'My door code is 1234',
      'Sign-in code 582304',
      'API key:\nfictional-test-value',
      'a '.repeat(2500) + 'AKIA' + 'IOSFODNN7EXAMPLE'
    ]) {
      assert.equal((await answerQuestion({ question })).answer, INPUT_WARNING);
      assert.deepEqual(await overlayAsk('ask', {}, question), { error: INPUT_WARNING });
      assert.deepEqual(await overlayAsk('explain', { selection: question }), {
        error: INPUT_WARNING
      });
      assert.deepEqual(await overlayAsk('draft', { selection: 'Reply', field: question }), {
        error: INPUT_WARNING
      });
    }
  }
  assert.equal((await mem.egress({ limit: 10 })).length, 0);
  assert.equal(sensitiveInput('How can I reset a password?'), false);
});
test('the chat endpoint warns before storing the line', async () => {
  await assert.rejects(
    POST({
      params: { id: 'new' },
      request: new Request('http://localhost/api/chats/new', {
        method: 'POST',
        body: JSON.stringify({ text: 'verification code 123456' })
      })
    } as never),
    { status: 422 }
  );
});
