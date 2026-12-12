// A rule is a topic and who it is kept from. Nothing is kept from the user's own AI: no rule holds
// a line from their chat or from the AI they connected. Before a piece for someone the rule covers,
// the AI is told the rule; it names the rules it wrote around, and the card says what was left out.
// A rule lists its readers (names as said, groups, anything written for others) and who may still
// know. Every name, place and time here is made up.
// docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Guardrail, RelationGroup } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

useThrowawayHome('kept-from-people', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { openGate, EXITS } = await import('../src/lib/server/gate/index.ts');
const { openOutCheck, leftLine } = await import('../src/lib/server/gate/going-out.ts');
const { keptFrom, unsureGroups, namedStandIn } = await import('../src/lib/server/gate/audience.ts');
const { purposeLabel } = await import('../src/lib/server/ai/purposes.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));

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

const someone = (who: string, group: RelationGroup | null = null) => ({
  to: 'someone' as const,
  who,
  said: who,
  id: null,
  group
});

test("no rule of the user's own holds a line from their chat or the AI they connected", async () => {
  await rule('selling the shed', { people: ['Wendell'] });
  await rule('the pawn ticket');
  const lines = [{ text: 'Selling the shed on Sunday' }, { text: 'The pawn ticket is due' }];
  for (const exit of ['chat', 'mcp:search_thoughts'] as const) {
    const kept = (await (await openGate(exit)).keep(lines)).map((l) => l.text);
    assert.deepEqual(kept, ['Selling the shed on Sunday', 'The pawn ticket is due'], exit);
  }
  assert.equal(keptFrom({ kind: 'never_say' }, { to: 'tools' }), false);
  assert.equal(keptFrom({ kind: 'never_say' }, { to: 'own' }), false);
});

test('the AI is told the rule before a piece for a covered reader, and the card says what it left out', async () => {
  await rule('selling the shed', { people: ['Wendell'], standIn: 'a weekend job' });
  const out = await openOutCheck(someone('Wendell'));
  assert.match(out.told ?? '', /This piece is for Wendell\./);
  assert.match(
    out.told ?? '',
    /"selling the shed" \(id mine:selling the shed\): Kept from: Wendell\. In its place: "a weekend job"\./
  );
  assert.match(out.told ?? '', /Never a stock phrase, a blank or a bracket/);
  // Only an id it was given counts.
  const left = out.around(['mine:selling the shed', 'mine:something else']);
  assert.deepEqual(
    left.map((l) => [l.phrase, l.to]),
    [['selling the shed', 'Wendell']]
  );
  assert.equal(leftLine(left), 'Left out: "selling the shed" (kept from Wendell).');
  assert.equal(leftLine([]), null);
  // The words the user wrote stand in; none written, none is made up.
  assert.equal(namedStandIn({ phrase: 'selling the shed' }), null);
  assert.equal(namedStandIn({ phrase: 'my knee', standIn: 'a long lunch' }), 'a long lunch');
});

test('who may still know, someone not named, and a group Uuli cannot tell', async () => {
  await rule('selling the shed', {
    groups: ['clients'],
    people: ['Wendell'],
    except: ['Lorna']
  });
  assert.equal((await openOutCheck(someone('Lorna'))).told, null, 'Lorna may know');
  assert.equal((await openOutCheck({ to: 'own' })).told, null, 'their own screen');
  // Pip is family: a rule kept from clients keeps nothing from him.
  assert.equal((await openOutCheck(someone('Pip', 'family'))).told, null);
  // Unknown: kept, and the AI is told Uuli cannot tell.
  const r = { kind: 'never_say' as const, groups: ['clients' as const], people: [] };
  assert.equal(keptFrom(r, someone('Dot')), true);
  assert.deepEqual(unsureGroups(r, someone('Dot')), ['clients']);
  assert.match(
    (await openOutCheck(someone('Dot'))).told ?? '',
    /Uuli does not know whether Dot is among clients\./
  );
});

test('each rule tool is its own way out, with its own words in What left this Mac', () => {
  const said: Record<string, string> = {
    'live:list_rules': 'Your chat read your rules',
    'live:make_rule': 'Your chat added to your rules',
    'live:change_rule': 'Your chat changed one of your rules',
    'live:remove_rule': 'Your chat removed one of your rules'
  };
  for (const [exit, label] of Object.entries(said)) {
    assert.equal(purposeLabel(exit), label);
    assert.ok(exit in EXITS, `${exit} has a gate policy`);
  }
});
