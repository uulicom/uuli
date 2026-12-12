// What a rule left out of a reply is kept on its row (`ready.left_out`) for "This message only".
// The once step fills it for replies written before the column, from Uuli's own "Left out" check
// line, by each own never-say rule's stored phrase quoted exactly. Invented rules and replies only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Memory } from '../src/index.ts';
import { ONCE } from '../src/once.ts';

const rule = { kind: 'never_say' as const, builtin: false, enabled: true };

test('the once step records the rules a waiting reply left out, for its reader', async () => {
  const m = await Memory.temporary();
  const step = ONCE.find((s) => s.name === 'ready-left-out')!;
  assert.ok(step, 'the step is listed');
  await m.saveGuardrail({ ...rule, id: 'r1', phrase: 'the kiln repair' });
  await m.saveGuardrail({ ...rule, id: 'r2', phrase: 'the pottery refund' });
  const add = (id: string, status: string, to: string | null, checks: string[]) =>
    m.db.query(
      `insert into ready (id, item_id, channel, to_name, text, draft, checks, status)
       values ($1, 'k1', 'copy', $2, 'See you Thursday.', 'See you Thursday.', $3::jsonb, $4)`,
      [id, to, JSON.stringify(checks), status]
    );
  const line = 'Left out "the kiln repair": your rule keeps it from Tamsin.';
  await add('a', 'ready', 'Tamsin', [line]);
  await add('b', 'sent', 'Tamsin', [line]);
  await add('c', 'ready', 'Tamsin', ['Has an amount: check it.']);
  await m.db.exec(step.sql);
  const left = new Map(
    (
      await m.db.query<{ id: string; left_out: unknown }>(`select id, left_out from ready`)
    ).rows.map((r) => [r.id, r.left_out])
  );
  assert.deepEqual(left.get('a'), [
    { rule: 'r1', phrase: 'the kiln repair', who: 'Tamsin', to: 'Tamsin' }
  ]);
  assert.deepEqual(left.get('b'), [], 'a reply already sent is left as it is');
  assert.deepEqual(left.get('c'), [], 'no Left out line, nothing recorded');
});
