// What the AI is told before it writes depends on the reader its `draft` call names: a rule's
// topic is told for someone it is kept from, never for someone who may know. No code reads a
// piece for a rule's words, and a card is only a draft call. How a rule is made is tested by its
// effect, in rule-effect.property.test.ts.
// Every name, place and time here is made up.
// docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md,
// docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Guardrail } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { axis, DIM } from './fake-embed.ts';

useThrowawayHome('rules-from-words', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { openOutCheck } = await import('../src/lib/server/gate/going-out.ts');
const { draftsOf, takeDraft } = await import('../src/lib/server/live/draft-tool.ts');
const { draftsIn, withDrafts } = await import('../src/lib/draft-cards.ts');

/** Every text its own meaning: nothing is near anything by meaning alone. */
function apart() {
  const seen = new Map<string, number>();
  return async (texts: string[]) =>
    texts.map((t) => {
      if (!seen.has(t)) seen.set(t, 1 + (seen.size % (DIM - 1)));
      return axis(seen.get(t)!);
    });
}

before(() => useEmbedder(apart()));
after(() => useEmbedder(null));

const NOW = new Date();

beforeEach(async () => {
  await emptyMemory();
  const mem = await memory();
  for (const g of await mem.guardrails()) if (!g.builtin) await mem.deleteGuardrail(g.id);
});

async function rule(phrase: string, more: Partial<Guardrail> = {}): Promise<Guardrail> {
  const g: Guardrail = {
    id: `mine:${phrase}`,
    kind: 'never_say',
    phrase,
    builtin: false,
    enabled: true,
    ...more
  };
  const [vector] = await apart()([phrase]);
  await (await memory()).saveGuardrail(g, vector);
  return g;
}

const someone = (who: string) => ({
  to: 'someone' as const,
  who,
  said: who,
  id: null,
  group: null
});

test('each reader is told the rules kept from them, so one allowed to know is told none', async () => {
  await rule('my knee and the clinic appointment', {
    people: ['Dov'],
    except: ['Juno'],
    standIn: 'a long lunch'
  });
  const dov = await openOutCheck(someone('Dov'));
  assert.equal(dov.rules.length, 1);
  assert.match(dov.told ?? '', /This piece is for Dov/);
  assert.match(dov.told ?? '', /"my knee and the clinic appointment"/);
  assert.match(dov.told ?? '', /In its place: "a long lunch"\./);
  const juno = await openOutCheck(someone('Juno'));
  assert.equal(juno.rules.length, 0, 'Juno may know');
  assert.equal(juno.told, null);
  // A draft for Dov keeps its words as the AI wrote them.
  const text = "Hi Dov. I've got a long lunch on Friday, so could I start at 11?";
  const turn = { now: NOW };
  const card = await takeDraft(turn, {
    to: 'Dov',
    as: 'text',
    text,
    around: ['mine:my knee and the clinic appointment']
  });
  assert.equal(card.card?.text, text);
  assert.deepEqual(
    draftsOf(turn).map((d) => [d.n, d.text]),
    [[1, text]]
  );
});

test('a quote in an answer is only a quote: a card is only a draft call', () => {
  const text = 'Her message said:\n\n> See you at 9\n\nHere is a reply to Ines:\n\n> Thanks!';
  assert.deepEqual(draftsIn({ steps: [] }), []);
  assert.equal(withDrafts(text, { steps: [] }), text);
});
