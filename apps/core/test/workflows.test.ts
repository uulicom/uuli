import { test } from 'node:test';
import assert from 'node:assert/strict';
import { receipt, reconcile } from '../src/lib/server/workflows/receipt.ts';
import { starterAgents } from '../src/lib/server/workflows/builtins.ts';

const specialists = starterAgents(
  [
    { cli: 'claude', mode: 'plan' },
    { cli: 'codex', mode: 'plan' }
  ],
  '2026-01-01'
);
const finding = { id: 'a', summary: 'Missing check', severity: 'blocking' as const, raisedBy: [] };
const review = receipt('Check the boundary', { outcome: 'findings', findings: [finding] });
test('a passage ID resolves locally to the entire approved paragraph unchanged', async () => {
  const { passageChoice } = await import('../src/lib/server/workflows/triage.ts');
  const paragraph = '  The trail color is teal.\r\nKeep the border white.  ';
  const choice = passageChoice('What is the trail color?', ['Title\r\n\r\n' + paragraph]);
  assert.ok(choice);
  assert.equal(choice.inputs[2], 'Approved passage P1.2:\n' + paragraph);
  assert.equal(choice.resolve('P1.2'), paragraph);
  for (const invalid of ['P1.3', ' P1.2', '[1] P1.2', paragraph, 'teal', 2, ['P1.2'], null])
    assert.equal(choice.resolve(invalid), undefined);
});

test('ambiguous selections, oversized passages and permission requests defer', async () => {
  const { passageChoice } = await import('../src/lib/server/workflows/triage.ts');
  const question = 'What is the trail color?';
  const sources = ['The trail color is teal.', 'The trail color is red.'];
  const choice = passageChoice(question, sources);
  assert.ok(choice);
  assert.equal(choice.inputs.length, 3);
  assert.equal(choice.resolve(''), undefined);
  assert.equal(choice.resolve('P1.1, P2.1'), undefined);
  assert.equal(passageChoice('May I publish?', sources), undefined);
  assert.equal(passageChoice(question, ['x'.repeat(2001)]), undefined);
  const limit = 'x'.repeat(2000);
  assert.equal(passageChoice(question, [limit])?.resolve('P1.1'), limit);
});

test('semantic pairs preserve both reports and cannot erase a blocker', () => {
  const other = { ...finding, id: 'b', summary: 'Guard is absent' };
  const reviews = [
    { reviewer: 'one', receipt: review },
    {
      reviewer: 'two',
      receipt: receipt('second', {
        findings: [other, { ...other, id: 'c', severity: 'suggestion', summary: 'Optional change' }]
      })
    }
  ];
  const merged = reconcile(reviews, [[0, 2], [0, 1], [0, 1], null, [9, 9]]);
  assert.equal(merged.agreed.length, 1);
  assert.deepEqual(merged.agreed[0].raisedBy, ['one', 'two']);
  assert.match(merged.agreed[0].summary, /Missing check/);
  assert.match(merged.agreed[0].summary, /Guard is absent/);
  assert.equal(merged.suggestions.length, 1);
  assert.equal(merged.signature, reconcile(reviews).signature);
});

test('closed findings never count toward rework, pairing or repeat signatures', () => {
  const fixed = Array.from({ length: 14 }, (_, i) => ({
    ...finding,
    id: 'old-' + i,
    summary: 'Resolved ' + i,
    resolution: { status: 'fixed' as const }
  }));
  const report = { reviewer: 'one', receipt: receipt('Prior work', { findings: fixed }) };
  const active = { reviewer: 'two', receipt: review };
  const mixed = reconcile([report, active], [[0, 1]]);
  assert.equal(mixed.single.length, 1);
  assert.deepEqual(mixed.single[0].raisedBy, ['two']);
  assert.equal(mixed.agreed.length, 0);
  assert.equal(mixed.signature, reconcile([active]).signature);
  const done = reconcile([report, { ...report, reviewer: 'two' }]);
  assert.deepEqual([done.single, done.agreed, done.signature], [[], [], '[]']);
  const closed = {
    ...report,
    receipt: receipt('Done', { findings: [{ ...finding, resolution: { status: 'fixed' } }] })
  };
  assert.deepEqual(reconcile([closed, active]), reconcile([active]));
  assert.deepEqual(reconcile([active, closed]), reconcile([active]));
});

test('portable targets and reviewer attribution', () => {
  assert.equal(specialists[3].target.cli, 'codex');
  const result = reconcile([
    { reviewer: 'one', receipt: review },
    { reviewer: 'two', receipt: review }
  ]);
  assert.deepEqual(result.agreed[0].raisedBy, ['one', 'two']);
  assert.equal(result.single.length, 0);
  assert.deepEqual(finding.raisedBy, []);
});
