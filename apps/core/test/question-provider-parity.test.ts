import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('question-provider', { scan: true, closeMemory: true });
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { localCatalog } = await import('#lib/server/ai/local-catalog.ts');
for (const cli of ['agy', 'grok', 'acp', 'ollama', 'lmstudio'] as const)
  test(
    cli + ' offers described question batches through the live and compact catalogs',
    async () => {
      const agent = { cli };
      const access = { aiReadsText: true, sources: {}, folders: [], agent, liveReads: true };
      await (await (await import('@uuli/memory')).memory()).setSetting('access', access);
      const turn = openTurn({
        agent,
        access,
        chat: crypto.randomUUID(),
        firstLine: 1,
        now: new Date()
      })!;
      try {
        const question = {
          question: 'Which trees?',
          detail: 'Pick varieties',
          multiple: true,
          options: [{ label: 'Pear', description: 'Green' }, 'Apple']
        };
        turn.ask = async (qs) => {
          assert.equal(qs[0].multiple, true);
          assert.equal(qs[0].detail, question.detail);
          assert.equal(qs[0].choices[0].description, 'Green');
          assert.equal(qs.length, 4);
          return qs.map(() => ['Pear', 'Apple']);
        };
        for (const compact of [false, true]) {
          const catalog = await localCatalog(turn, compact);
          assert.ok(
            catalog && catalog.spec.tools.some((t) => t.name === 'ask_question' && !t.deferLoading)
          );
          const batch = Array.from({ length: 4 }, (_, i) => ({
            ...question,
            question: question.question + i
          }));
          const reply = await catalog.call('ask_question', { questions: batch }, turn.signal);
          assert.match(reply.content![0].text!, /Pear/);
          assert.ok(
            (await catalog.call('ask_question', { questions: [...batch, question] }, turn.signal))
              .isError
          );
        }
      } finally {
        closeTurn(turn);
      }
    }
  );

test('both sealed and regular prompts use the correct transport', async () => {
  const { questionInstruction } = await import('#lib/server/ai/questions.ts');
  for (const cli of ['claude', 'codex', 'acp', 'agy', 'grok', 'ollama', 'lmstudio'] as const) {
    assert.ok(
      questionInstruction(cli, true).includes(
        cli === 'claude'
          ? 'AskUserQuestion'
          : cli === 'codex'
            ? 'request_user_input'
            : 'uuli-local ask_question'
      )
    );
  }
  assert.equal(questionInstruction('acp', false), '');
});
