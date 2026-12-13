// What the user's AI is told before it writes for someone, and who a card is for. Properties,
// each over invented rules and people:
// 1. Every rule that is on reaches what the AI is told, its topic and its id, wherever it sits in
//    the list; a rule switched off never does.
// 2. A chat's whole request tells the AI every rule.
// 3. A card's reader is found by name or by a role only one person has, with the group their
//    relation slot keeps; a role Uuli cannot tie to one person is someone it cannot tell apart.
// Every name, place and thing here is made up.
// docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md,
// docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Guardrail } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
import { forAll, rng, type Rng } from './property/gen.ts';

useThrowawayHome('card-reader', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { toldFor } = await import('../src/lib/server/gate/going-out.ts');
const { openReaders } = await import('../src/lib/server/gate/reader.ts');
const { setRelation } = await import('../src/lib/server/truth/slots.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { answerQuestion } = await import('../src/lib/server/ask.ts');

before(() => useEmbedder(ownAxes()));
after(() => {
  useEmbedder(null);
  useCliRunner(null);
});

beforeEach(async () => {
  await emptyMemory();
  const mem = await memory();
  for (const g of await mem.guardrails()) if (!g.builtin) await mem.deleteGuardrail(g.id);
});

/** Invented words, none a date, a number or a common word. */
const THINGS = ['kiln', 'lathe', 'pawn', 'mortgage', 'tribunal', 'biopsy', 'audition', 'sublet'];
const KINDS = ['repair', 'ticket', 'hearing', 'results', 'offer', 'quote', 'deposit', 'visit'];
const PLACES = ['Varrow', 'Kestlebury', 'Oddmere', 'Plinth Street', 'Hollin Yard'];
const PEOPLE = ['Odile', 'Bram', 'Teodor', 'Ilse', 'Femi', 'Sabine', 'Quill'];
const NEUTRAL = ['a family thing', 'a long lunch', 'an errand', 'a day off', 'something at home'];

const pick = <T>(r: Rng, xs: readonly T[]): T => xs[r.int(0, xs.length - 1)];
const phraseOf = (r: Rng) => `the ${pick(r, THINGS)} ${pick(r, KINDS)} at ${pick(r, PLACES)}`;

/** A rule of the user's own, as stored. */
function ruleOf(r: Rng, i: number, over: Partial<Guardrail> = {}): Guardrail {
  return {
    id: `mine:${i}`,
    kind: 'never_say',
    phrase: phraseOf(r),
    builtin: false,
    enabled: true,
    people: [pick(r, PEOPLE)],
    groups: [],
    ...(r.int(0, 1) ? { standIn: pick(r, NEUTRAL) } : {}),
    ...over
  };
}

test('every rule that is on reaches what the AI is told; one switched off never does', async () => {
  await forAll(
    20261209,
    300,
    (r) => {
      const rules = Array.from({ length: r.int(1, 4) }, (_, i) => ruleOf(r, i));
      const off = ruleOf(r, 99, {
        phrase: `the ${pick(r, THINGS)} secret ${r.int(100, 999)}x`,
        enabled: false
      });
      return { rules, off, at: r.int(0, rules.length) };
    },
    ({ rules, off, at }) => {
      const told = toldFor([...rules.slice(0, at), off, ...rules.slice(at)]) ?? '';
      for (const rule of rules) {
        if (!told.includes(rule.phrase)) return `"${rule.phrase}" was not told`;
        if (!told.includes(rule.id)) return `${rule.id} was not told`;
      }
      if (told.includes(off.phrase) || told.includes(off.id)) return 'a rule switched off was told';
      return true;
    }
  );
});

test('a chat’s whole request tells the AI every rule', async () => {
  const mem = await memory();
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    deep: {},
    folders: [],
    agent: { cli: 'claude' }
  });
  await mem.saveGuardrail({ ...ruleOf(rng(1), 1), phrase: 'the Oddmere kiln repair' });
  await mem.saveGuardrail({ ...ruleOf(rng(2), 2), phrase: 'the Hollin Yard sublet hearing' });
  const fake = fakeCli(async () => ({ text: 'To Bram:\n> Hi Bram, Friday works.' }));
  useCliRunner(fake.runner);
  await answerQuestion({ question: 'Write a note to Bram saying Friday works.' });
  const sent = fake.runs.map((run) => `${run.input}\n${run.args.join('\n')}`).join('\n');
  assert.ok(fake.runs.length > 0);
  assert.match(sent, /the Oddmere kiln repair/);
  assert.match(sent, /the Hollin Yard sublet hearing/);
});

test('a card’s reader is found by name or by a role one person has, with their group', async () => {
  await setRelation({ who: 'Ilse Varga', relation: 'partner', from: 'told', group: 'family' });
  await setRelation({ who: 'Femi Adeyemi', relation: 'friend', from: 'told', group: 'friends' });
  await setRelation({ who: 'Quill Moss', relation: 'friend', from: 'told', group: 'friends' });
  const readers = await openReaders();
  const partner = readers('your partner');
  assert.equal(partner.to, 'someone');
  assert.ok(partner.to === 'someone' && partner.id?.startsWith('e:'), JSON.stringify(partner));
  assert.equal(partner.to === 'someone' && partner.group, 'family');
  const byName = readers('Ilse Varga');
  assert.equal(byName.to === 'someone' && byName.id, partner.to === 'someone' && partner.id);
  // Two friends: "your friend" is no one Uuli can tell apart, so every rule naming people holds.
  const friend = readers('your friend');
  assert.deepEqual(friend, { to: 'someone', who: null, said: 'your friend' });
  // No word is read as the user themself: a piece of their own leaves `to` out (the draft tool),
  // and "you" is a reader no one is, so every rule naming people holds.
  assert.deepEqual(readers('you'), { to: 'someone', who: null, said: 'you' });
  assert.deepEqual(readers('Hal Brennan'), {
    to: 'someone',
    who: 'Hal Brennan',
    said: 'Hal Brennan',
    id: null,
    group: null
  });
});

test('only a writing surface with rule tools tells its model to call them', () => {
  const rules: Guardrail[] = [
    {
      id: 't',
      builtin: false,
      kind: 'never_say',
      phrase: 'surprise party',
      people: ['Mina'],
      enabled: true
    }
  ];
  for (const told of [
    toldFor(rules),
    toldFor(rules, { to: 'someone', who: 'Mina', said: 'Mina' })
  ]) {
    assert.match(told ?? '', /surprise party/);
    assert.doesNotMatch(told ?? '', /list_rules|change_rule/);
  }
  assert.match(toldFor(rules, undefined, true) ?? '', /list_rules/);
});
