// A rule is a topic and who it is kept from (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md):
// an old `audience` list is read into groups, a never-store rule of the user's own becomes a topic
// kept from anyone they write to, and a save keeps what it leaves out. Invented rules only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RuleAudience } from '@uuli/contract';
import { Memory, answersFromAudience } from '../src/index.ts';
import { ONCE } from '../src/once.ts';

const ALL: RuleAudience[] = [
  'people',
  'work',
  'family',
  'clients',
  'friends',
  'others',
  'tools',
  'everyone'
];

/** Every subset of the eight audiences, the empty one standing for "none saved". */
const subsets = (): RuleAudience[][] =>
  Array.from({ length: 1 << ALL.length }, (_, mask) => ALL.filter((_, i) => mask & (1 << i)));

test('every old audience reads as its groups, and one with no group keeps it from anyone written to', () => {
  for (const a of subsets()) {
    const { groups } = answersFromAudience('never_say', a);
    assert.ok(groups.length > 0, `${a}: a rule always keeps it from someone`);
    for (const g of ['work', 'family', 'clients', 'friends'] as const)
      assert.equal(groups.includes(g), a.includes(g), `${a} ${g}`);
    const others = a.length === 0 || a.includes('others') || a.includes('everyone');
    const named = groups.some((g) => g !== 'anyone I write to');
    assert.equal(groups.includes('anyone I write to'), others || !named, `${a}`);
  }
});

test('a rule saved with only an old audience reads as its groups', async () => {
  const m = await Memory.temporary();
  await m.db.query(
    `insert into guardrails (id, kind, phrase, builtin, enabled, audience, people)
     values ('w', 'never_say', 'the allotment shed', false, true, '{work,tools}', null),
            ('t', 'never_say', 'the boat loan', false, true, '{tools}', null),
            ('p', 'never_say', 'the kiln repair', false, true, '{people}', '{"Odile Vane"}')`
  );
  const rules = new Map((await m.guardrails()).map((g) => [g.id, g]));
  assert.deepEqual(rules.get('w')!.groups, ['work']);
  assert.deepEqual(rules.get('t')!.groups, ['anyone I write to'], 'kept only from the AI before');
  assert.deepEqual(rules.get('p')!.groups, [], 'a rule naming people needs no group');
  assert.deepEqual(rules.get('p')!.people, ['Odile Vane']);
});

test('the once step makes a never-store rule of the user a topic kept from anyone they write to', async () => {
  const m = await Memory.temporary();
  const ran = await m.db.query<{ ran: boolean }>(
    `select value ? 'rules-are-topics' as ran from settings where key = 'once'`
  );
  assert.equal(ran.rows[0].ran, true);
  await m.db.query(
    `insert into guardrails (id, kind, phrase, builtin, enabled)
     values ('s', 'never_store', 'the vet bill', false, true)`
  );
  await m.db.exec(ONCE.find((o) => o.name === 'rules-are-topics')!.sql);
  const g = (await m.guardrails()).find((x) => x.id === 's')!;
  assert.equal(g.kind, 'never_say');
  assert.deepEqual(g.groups, ['anyone I write to']);
});

test('a save keeps the answers it is given and keeps what it leaves out', async () => {
  const m = await Memory.temporary();
  const base = {
    kind: 'never_say' as const,
    phrase: 'the kiln repair',
    builtin: false,
    enabled: true
  };
  await m.saveGuardrail({ ...base, id: 'a', groups: ['work'], people: ['Odile Vane'] });
  let g = (await m.guardrails()).find((x) => x.id === 'a')!;
  assert.deepEqual([g.groups, g.people], [['work'], ['Odile Vane']]);
  await m.saveGuardrail({ ...base, id: 'a', standIn: 'a repair', maySay: ['Friday'] });
  g = (await m.guardrails()).find((x) => x.id === 'a')!;
  assert.deepEqual(g.groups, ['work'], 'left out, the groups stay');
  assert.deepEqual(g.people, ['Odile Vane'], 'left out, the people stay');
  assert.deepEqual([g.standIn, g.maySay], ['a repair', ['Friday']]);
  await m.saveGuardrail({ ...base, id: 'a', maySay: [] });
  g = (await m.guardrails()).find((x) => x.id === 'a')!;
  assert.equal(g.maySay, undefined, 'an empty list clears it');
});
