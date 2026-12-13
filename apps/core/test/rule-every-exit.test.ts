// A rule of the user's own is a topic their AI applies; no exit holds a line for its words. Only
// the secrets check holds, on every way out: an MCP answer, a draft and a chat, from others and
// from the user alike. Every name, place, code and amount is made up.
// docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Guardrail, Reveal } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

useThrowawayHome('rule-every-exit', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { revealNow } = await import('../src/lib/server/reveal/now.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));

const NOW = new Date();
beforeEach(async () => {
  await emptyMemory();
  await (await memory()).mergeSetting('access', { aiReadsText: true });
  const mem = await memory();
  for (const g of await mem.guardrails()) if (!g.builtin) await mem.deleteGuardrail(g.id);
});

/** Saves a Never say rule of the user's own. */
async function rule(phrase: string): Promise<Guardrail> {
  const g: Guardrail = {
    id: `mine:${phrase}`,
    kind: 'never_say',
    phrase,
    builtin: false,
    enabled: true
  };
  await (await memory()).saveGuardrail(g, null);
  return g;
}

/** A reveal with one line the rule names, its spoken beat, and one it does not. */
const REVEAL: Reveal = {
  headline: 'You keep a lot of people afloat. Your weekends belong to the allotment.',
  observations: [
    {
      id: 'o1',
      claim: "Your mother's knee surgery at the Harbourside clinic is what your week turns on.",
      evidence: [{ source: 'messages', detail: 'Dec 2: knee surgery moved to Friday' }],
      why: 'family',
      confidence: 'high',
      bucket: 'people',
      chapterId: 'c1'
    },
    {
      id: 'o2',
      claim: 'You plant out the allotment every Saturday morning.',
      evidence: [{ source: 'calendar', detail: 'Allotment, Saturdays at 8' }],
      why: 'routine',
      confidence: 'high',
      bucket: 'people',
      chapterId: 'c1'
    }
  ],
  questions: [],
  withheld: [],
  chapters: [{ id: 'c1', title: 'Your people', observationIds: ['o1', 'o2'] }],
  script: [
    { id: 'b1', kind: 'chapter', chapterId: 'c1', text: 'Your people' },
    {
      id: 'b2',
      kind: 'observation',
      observationId: 'o1',
      text: 'Your mother’s surgery is the week.'
    },
    { id: 'b3', kind: 'observation', observationId: 'o2', text: 'Saturdays are the allotment.' }
  ],
  stats: { sources: 1, items: 1, ms: 1 },
  generatedBy: 'local',
  createdAt: NOW.toISOString()
};

test('a rule saved after the reveal leaves it as it was: its AI applies the topic, no code', async () => {
  await rule("anything about my mother's health, her surgery or the clinic");
  const now = await revealNow(REVEAL);
  assert.deepEqual(
    now.reveal.observations.map((o) => o.id),
    ['o1', 'o2']
  );
  assert.deepEqual(now.reveal.withheld, []);
});

test('an MCP answer holds every line with a secret and lets out the rest, a topic rule aside', async () => {
  await rule('Fernhill Press rates and invoice numbers');
  const gate = await openGate('mcp:my_list');
  const out = (
    await gate.sealValue({
      items: [
        'Finish the Fernhill Press rates slide by Sunday night',
        'The studio door code is 4471',
        'Book the van for Tuesday'
      ]
    })
  ).text;
  assert.match(out, /Book the van for Tuesday/);
  assert.match(out, /Fernhill Press rates slide/);
  assert.doesNotMatch(out, /4471/);
});

test('a draft is told to leave out a secret that was held, never to put a placeholder in its place', async () => {
  await rule('Fernhill Press rates and invoice numbers');
  const gate = await openGate('make');
  const sealed = await gate.seal({
    system: ['Write a short text.'],
    prompt: [
      {
        heading: 'Background',
        lines: ['Fernhill Press pays 3,400 a month', 'The alarm code is 2580', 'Lunch at noon']
      }
    ]
  });
  assert.doesNotMatch(sealed.prompt.text, /2580/);
  assert.match(sealed.prompt.text, /Lunch at noon/);
  assert.match(sealed.prompt.text, /3,400/);
  assert.match(sealed.system.text, /never put a placeholder/);
});

test('a code to get in somewhere is held by default, from others and from the user alike', async () => {
  const gate = await openGate('chat');
  const kept = await gate.keep([
    { text: 'Quill Street: side gate code 2580, dogs in the back' },
    { text: 'my own alarm code is 4417', mine: true as const },
    { text: 'Bring the clippers on Tuesday' }
  ]);
  assert.deepEqual(
    kept.map((l) => l.text),
    ['Bring the clippers on Tuesday']
  );
  assert.deepEqual(gate.withheld(), [{ category: 'credentials', count: 2 }]);
  // Someone else's words are judged the same way inside a fence.
  const sealed = await gate.seal({
    system: [],
    prompt: [{ theirs: 'The key safe is by the shed', who: 'Quill Street' }]
  });
  assert.doesNotMatch(sealed.prompt.text, /key safe/);
});
