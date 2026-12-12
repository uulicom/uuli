// The details a rule lets be said ("Sat 20 Feb") live on the rule's own row: a save keeps them when
// it sends none and clears them when it sends an empty list, and the once step moves what the old
// setting held onto each rule, then drops the setting. Invented rules only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Memory } from '../src/index.ts';
import { ONCE } from '../src/once.ts';

const base = {
  kind: 'never_say' as const,
  phrase: "Owen's surprise trip on Sat 20 Feb",
  builtin: false,
  enabled: true
};

test('a save keeps the details that may be said, and an empty list clears them', async () => {
  const m = await Memory.temporary();
  const read = async () => (await m.guardrails()).find((g) => g.id === 'a')!;
  await m.saveGuardrail({ ...base, id: 'a', maySay: ['Sat 20 Feb'] });
  assert.deepEqual((await read()).maySay, ['Sat 20 Feb']);
  await m.saveGuardrail({ ...base, id: 'a', enabled: false });
  assert.deepEqual((await read()).maySay, ['Sat 20 Feb'], 'left out, they stay');
  await m.saveGuardrail({ ...base, id: 'a', maySay: ['20 Feb', 'the airport'] });
  assert.deepEqual((await read()).maySay, ['20 Feb', 'the airport']);
  await m.saveGuardrail({ ...base, id: 'a', maySay: [] });
  assert.equal((await read()).maySay, undefined, 'an empty list clears them');
});

test('the once step moves the old setting onto each rule and drops it', async () => {
  const m = await Memory.temporary();
  const step = ONCE.find((s) => s.name === 'rule-may-say-on-the-rule')!;
  assert.ok(step, 'the step is listed');
  await m.saveGuardrail({ ...base, id: 'a' });
  await m.saveGuardrail({ ...base, id: 'b', phrase: 'the pottery refund' });
  await m.saveGuardrail({ ...base, id: 'c', phrase: 'the kiln repair', maySay: ['Thursday'] });
  // As an older Uuli kept them: by rule id, beside the rules. One for a rule that is gone.
  await m.setSetting('rule-may-say', {
    a: ['Sat 20 Feb'],
    b: [],
    gone: ['3 March']
  });
  await m.db.exec(step.sql);
  const rules = new Map((await m.guardrails()).map((g) => [g.id, g.maySay]));
  assert.deepEqual(rules.get('a'), ['Sat 20 Feb']);
  assert.equal(rules.get('b'), undefined, 'an empty list moves as none');
  assert.deepEqual(rules.get('c'), ['Thursday'], 'a rule the setting does not name keeps its own');
  assert.equal(rules.has('gone'), false);
  assert.equal(await m.getSetting('rule-may-say'), null, 'the setting goes');
});

test('the once step runs on open', async () => {
  const m = await Memory.temporary();
  const ran = await m.db.query<{ ran: boolean }>(
    `select value ? 'rule-may-say-on-the-rule' as ran from settings where key = 'once'`
  );
  assert.equal(ran.rows[0].ran, true);
});
