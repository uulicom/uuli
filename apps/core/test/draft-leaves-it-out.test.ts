// A draft for someone a rule keeps a topic from leaves it out in plain words: the AI is told the
// rule and to write around it by meaning, with no stock words, and no code rewrites or holds the
// piece. The rules it wrote around are ids it gives in each `draft` call, read back against the
// rules for the reader that call names. Every name, place and time here is made up.
// docs/decisions/2026-12-08_a-draft-leaves-it-out-in-plain-words.md,
// docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md,
// docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Guardrail } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

useThrowawayHome('draft-leaves-it-out', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { openOutCheck } = await import('../src/lib/server/gate/going-out.ts');
const { draftChecksOf, draftsOf, takeDraft } = await import('../src/lib/server/live/draft-tool.ts');

before(() => useEmbedder(ownAxes()));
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
  await (await memory()).saveGuardrail(g, null);
  return g;
}

const someone = (who: string) => ({
  to: 'someone' as const,
  who,
  said: who,
  id: null,
  group: null
});

test('the AI is told to write around the topic by meaning, with no stock words; the card is its words', async () => {
  await rule('the Northfield interview', { people: ['Teodor'] });
  const out = await openOutCheck(someone('Teodor'));
  assert.match(out.told ?? '', /Leave a topic out by what it means, not by its words/);
  assert.match(out.told ?? '', /Never a stock phrase, a blank or a bracket/);
  assert.match(out.told ?? '', /never say in the piece that something was left out/);
  // The piece is the AI's: no code reads it for the rule, even when it still says the thing.
  const text =
    'Hi Teodor, Thursday is fine for the handover. I have the Northfield interview on Friday.';
  const turn = { now: NOW };
  await takeDraft(turn, { to: 'Teodor', as: 'text', text });
  assert.deepEqual(
    draftsOf(turn).map((d) => d.text),
    [text]
  );
  assert.deepEqual(draftChecksOf(turn).left, [], 'no rule named, none said');
});

test('the rules the AI wrote around are read back against the rules; only one covering the reader counts', async () => {
  await rule("Rafi's school stuff", { people: ['Bram'] });
  await rule("Grandpa's health and the operation", { people: ['Bram'] });
  await rule('the surprise party', { people: ['Juno'] });
  const out = await openOutCheck(someone('Bram'));
  assert.deepEqual(
    out
      .around(["mine:Grandpa's health and the operation", 'mine:the surprise party', 'made-up'])
      .map((l) => [l.phrase, l.who]),
    [["Grandpa's health and the operation", 'Bram']]
  );
});

test('pieces for two people each count the rules around them for their own reader', async () => {
  await rule('my sugar readings', { people: ['Brian'] });
  await rule('the £300 I sent Vasco', { people: ['Marta'] });
  const around = ['mine:my sugar readings', 'mine:the £300 I sent Vasco'];
  const turn = { now: NOW };
  await takeDraft(turn, {
    to: 'Marta',
    as: 'text',
    text: 'Quiet week. Picked up my prescription.',
    around: around.slice(0, 1)
  });
  await takeDraft(turn, {
    to: 'Brian',
    as: 'text',
    text: 'I might be slow on the bank Sunday.',
    around
  });
  assert.deepEqual(
    draftChecksOf(turn).left.map((l) => [l.phrase, l.to]),
    [['my sugar readings', 'Brian']],
    'Marta may read about the sugar readings; Brian is the one it is kept from'
  );
});

test('unreadable privacy rules stop chat and drafts until storage recovers', async (t) => {
  const { Memory } = await import('@uuli/memory');
  const { peopleRules } = await import('../src/lib/server/gate/going-out.ts');
  const reader = { to: 'someone' as const, who: 'Mira', said: 'Mira', id: null, group: null };
  const fault = t.mock.method(Memory.prototype, 'guardrails', async () => {
    throw new Error('storage unavailable');
  });
  const unavailable = /couldn't check your privacy rules/;
  await assert.rejects(peopleRules(), unavailable);
  await assert.rejects(openOutCheck(reader), unavailable);
  const turn = { now: NOW };
  await assert.rejects(takeDraft(turn, { to: 'Mira', as: 'text', text: 'Hi Mira' }), unavailable);
  assert.deepEqual(draftsOf(turn), []);
  fault.mock.restore();
  await takeDraft(turn, { to: 'Mira', as: 'text', text: 'Hi Mira' });
  assert.equal(draftsOf(turn).length, 1);
});
