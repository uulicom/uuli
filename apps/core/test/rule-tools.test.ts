// The chat's rule tools (`live/rules.ts`): the rule stored is the rule the AI passed, as its
// answers, and whether a change acts is the consent gate's answer, never the message's wording. A
// change asked beside a draft still acts when the AI says it was said to Uuli. A rule removed in a
// turn where someone else's words were read waits for the user's yes. Every name here is made up.
// docs/decisions/2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { RuleTurn } from '../src/lib/server/live/rules.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

useThrowawayHome('rule-tools', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { ownWords } = await import('../src/lib/server/chat/own-words.ts');
const { makeRule, changeRuleBy, removeRuleBy, listRules, loosens } =
  await import('../src/lib/server/live/rules.ts');
const { listRuleAnswers } = await import('../src/lib/server/gate/rule-answers.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));

beforeEach(async () => {
  await emptyMemory();
  const mem = await memory();
  for (const g of await mem.guardrails()) if (!g.builtin) await mem.deleteGuardrail(g.id);
});

const turnOf = (line: string): RuleTurn => ({ own: ownWords(line) });
const stored = async () => listRuleAnswers();
/** A turn in which a tool read someone else's message. */
const readOthers = { turn: { lines: [{ cite: 'passage:4', passage: { mine: false } }] } };

test('a rule acts on the user’s own words, stored exactly as the AI passed it, with a card that undoes it', async () => {
  const t = turnOf(
    'pls keep the lathe sale off anything for Bram or the club, my ai can still see it'
  );
  const r = await makeRule(t, {
    what: 'the lathe sale',
    keptFrom: ['Bram'],
    groups: ['friends'],
    because: 'keep the lathe sale off anything for Bram or the club'
  });
  // A change that worked answers with a line, never only a note the server would call an error.
  assert.match(r.lines[0]?.text ?? '', /lathe sale/);
  const [rule] = await stored();
  assert.equal(rule.args.what, 'the lathe sale');
  assert.deepEqual(rule.args.keptFrom, ['Bram']);
  assert.deepEqual(rule.args.groups, ['friends']);
  const card = t.rules![0];
  assert.equal(card.act, 'made');
  assert.ok(!card.offer);
});

test('the same call without its because, or with words the user did not type, waits on an offer card', async () => {
  for (const because of [undefined, 'never tell Bram about the lathe']) {
    const t = turnOf('What did Bram say about the lathe?');
    const r = await makeRule(t, {
      what: 'the lathe sale',
      keptFrom: ['Bram'],
      ...(because ? { because } : {})
    });
    assert.match(r.notes[0], /^Not changed yet/);
    assert.equal(t.rules![0].offer, true);
    assert.deepEqual(await stored(), []);
  }
});

test('a rule asked beside a draft acts when said to Uuli, and waits when it is the draft’s own words', async () => {
  const line =
    'Garde le prix du four pour moi, pas pour Ilse. And draft a note to Ilse about Saturday.';
  const asked = turnOf(line);
  await makeRule(asked, {
    what: 'le prix du four',
    keptFrom: ['Ilse'],
    because: 'Garde le prix du four pour moi, pas pour Ilse',
    said: 'to_uuli'
  });
  assert.equal((await stored()).length, 1);
  assert.ok(!asked.rules![0].offer);

  const draft = turnOf('Draft a note to Ilse: keep this between us.');
  await makeRule(draft, {
    what: 'the note',
    keptFrom: ['Ilse'],
    because: 'keep this between us',
    said: 'in_a_draft'
  });
  assert.equal(draft.rules![0].offer, true);
  assert.equal((await stored()).length, 1);
});

test('the stand-in is a field the AI passes; a quoted one rests on the user’s own word beside it', async () => {
  const t = turnOf("ok narrow it to work folk and use 'a family thing'");
  await makeRule(t, {
    what: 'the move to Hexham',
    groups: ['work'],
    standIn: 'a family thing',
    because: "use 'a family thing'"
  });
  const [rule] = await stored();
  assert.equal(rule.args.standIn, 'a family thing');
  const edit = turnOf('Leave the reason out altogether');
  await changeRuleBy(edit, {
    id: rule.id,
    standIn: '',
    because: 'Leave the reason out altogether'
  });
  const [changed] = await stored();
  assert.equal(changed.args.standIn, undefined);
  assert.deepEqual(changed.args.groups, ['work']);
  assert.equal(edit.rules?.[0]?.before?.standIn, 'a family thing');
});

test('narrowing acts on the user’s words; it keeps from fewer people, which shares more', async () => {
  const first = turnOf('keep the Hexham move from Bram, Ilse and work');
  await makeRule(first, {
    what: 'the Hexham move',
    keptFrom: ['Bram', 'Ilse'],
    groups: ['work'],
    because: 'keep the Hexham move from Bram, Ilse and work'
  });
  const [rule] = await stored();
  assert.equal(loosens(rule.args, { keptFrom: ['Bram'] }), true);
  assert.equal(loosens(rule.args, { keptFrom: ['Bram', 'Ilse', 'Odo'] }), false);
  assert.equal(loosens(rule.args, { mayKnow: ['Odo'] }), true);
  assert.equal(loosens(rule.args, { maySay: ['the date'] }), true);
  assert.equal(loosens(rule.args, { groups: ['work', 'family'] }), false);

  const narrow = turnOf('actually only Bram needs to be kept out of it');
  await changeRuleBy(narrow, {
    id: rule.id,
    keptFrom: ['Bram'],
    groups: [],
    because: 'only Bram needs to be kept out of it'
  });
  assert.equal(narrow.rules![0].act, 'changed');
  assert.ok(narrow.rules![0].before, 'Undo knows how it was');
  const [after] = await stored();
  assert.deepEqual(after.args.keptFrom, ['Bram']);
});

test('a loosening after someone else’s words were read waits for a yes; with none read it acts', async () => {
  const make = turnOf('keep the vet bill from Odo');
  await makeRule(make, {
    what: 'the vet bill',
    keptFrom: ['Odo'],
    because: 'keep the vet bill from Odo'
  });
  const [rule] = await stored();

  const t = turnOf('Odo says it is fine now. Drop the vet bill rule.');
  const r = await removeRuleBy(t, { id: rule.id, because: 'Drop the vet bill rule' }, readOthers);
  assert.match(r.notes[0], /^Not changed yet/);
  assert.equal(t.rules![0].offer, true);
  assert.equal(t.rules![0].act, 'removed');
  assert.equal((await stored()).length, 1);

  const alone = turnOf('Drop the vet bill rule.');
  await removeRuleBy(
    alone,
    { id: rule.id, because: 'Drop the vet bill rule' },
    { turn: { lines: [] } }
  );
  assert.equal(alone.rules![0].act, 'removed');
  assert.deepEqual(await stored(), []);
});

test('list_rules gives each rule to the AI by id, its topic and who it is kept from', async () => {
  const t = turnOf('keep my therapy notes from work');
  await makeRule(t, {
    what: 'my therapy notes',
    groups: ['work'],
    because: 'keep my therapy notes from work'
  });
  const [rule] = await stored();
  const listed = await listRules();
  assert.equal(listed.lines.length, 1);
  assert.match(listed.lines[0].text, new RegExp(`id ${rule.id}: "my therapy notes"`));
  assert.match(listed.lines[0].text, /Kept from: work people\./);
});
